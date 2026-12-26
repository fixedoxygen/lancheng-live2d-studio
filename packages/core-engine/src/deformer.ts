import {
  buildRigFromAnatomy,
  createRigFrame,
  evalArmPoint,
  evalBodyPoint,
  evalHeadPoint,
  evalNeckPoint,
  type RigEvaluationFrame,
} from './kinematics.ts';
import { clamp, evalBezierFFD4x4, lerp, perlin1D, smootherstep } from './math.ts';

function smoothRange(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge0 ? 1 : 0;
  return smootherstep(clamp((x - edge0) / denom, 0, 1));
}
import type { PhysicsWorld } from './physics.ts';
import type { AvatarLayerSpec, AvatarParams } from './types.ts';

export interface LayerMeshGeometry {
  cols: number;
  rows: number;
  vertices: Float32Array; // interleaved: x, y, depth, u, v, nx, ny (7 floats / vertex)
  indices: Uint16Array;
  vertexCount: number;
  indexCount: number;
}

const FFD_IDENTITY: [number, number][] = Array.from({ length: 16 }, () => [0, 0]);
const FFD_TMP: [number, number] = [0, 0];
const PT_TMP: [number, number] = [0, 0];
const PT_HEAD: [number, number] = [0, 0];
const PT_BODY: [number, number] = [0, 0];

export function createLayerMesh(cols: number, rows: number): LayerMeshGeometry {
  const vxCount = (cols + 1) * (rows + 1);
  const vertices = new Float32Array(vxCount * 7);
  const indices = new Uint16Array(cols * rows * 6);

  let ptr = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i0 = r * (cols + 1) + c;
      const i1 = i0 + 1;
      const i2 = (r + 1) * (cols + 1) + c;
      const i3 = i2 + 1;
      indices[ptr++] = i0;
      indices[ptr++] = i2;
      indices[ptr++] = i1;
      indices[ptr++] = i1;
      indices[ptr++] = i2;
      indices[ptr++] = i3;
    }
  }

  return {
    cols,
    rows,
    vertices,
    indices,
    vertexCount: vxCount,
    indexCount: indices.length,
  };
}

/**
 * Alpha-conforming adaptive mesh builder: keeps full vertex indexing intact for
 * FFD/rigging stability while culling empty transparent quads outside a padded
 * silhouette ring (typically cuts 50%–75% of wasted GPU triangles).
 */
export function createAdaptiveLayerMesh(
  cols: number,
  rows: number,
  rgba: Uint8ClampedArray | Uint8Array,
  texWidth: number,
  texHeight: number,
  padCells = 1,
  alphaThreshold = 4
): LayerMeshGeometry {
  const base = createLayerMesh(cols, rows);
  if (texWidth <= 0 || texHeight <= 0 || rgba.length < texWidth * texHeight * 4) {
    return base;
  }

  // Mark every grid cell that contains at least one non-transparent pixel
  const occ = new Uint8Array(cols * rows);
  let anyOcc = false;
  for (let y = 0; y < texHeight; y++) {
    const r = Math.min(rows - 1, Math.floor((y * rows) / texHeight));
    const rowOff = y * texWidth * 4;
    for (let x = 0; x < texWidth; x++) {
      if (rgba[rowOff + x * 4 + 3] > alphaThreshold) {
        const c = Math.min(cols - 1, Math.floor((x * cols) / texWidth));
        occ[r * cols + c] = 1;
        anyOcc = true;
      }
    }
  }
  if (!anyOcc) return base;

  // Dilate occupied cell mask by padCells ring so deformation & linear sampling stay watertight
  const keep = new Uint8Array(cols * rows);
  const keptIndices: number[] = [];
  for (let r = 0; r < rows; r++) {
    const r0 = Math.max(0, r - padCells);
    const r1 = Math.min(rows - 1, r + padCells);
    for (let c = 0; c < cols; c++) {
      const c0 = Math.max(0, c - padCells);
      const c1 = Math.min(cols - 1, c + padCells);
      let active = false;
      for (let yy = r0; yy <= r1 && !active; yy++) {
        const baseR = yy * cols;
        for (let xx = c0; xx <= c1; xx++) {
          if (occ[baseR + xx]) {
            active = true;
            break;
          }
        }
      }
      if (!active) continue;
      keep[r * cols + c] = 1;
      const i0 = r * (cols + 1) + c;
      const i1 = i0 + 1;
      const i2 = (r + 1) * (cols + 1) + c;
      const i3 = i2 + 1;
      keptIndices.push(i0, i2, i1, i1, i2, i3);
    }
  }

  if (keptIndices.length === 0) return base;
  const culledIndices = new Uint16Array(keptIndices);
  return {
    cols,
    rows,
    vertices: base.vertices,
    indices: culledIndices,
    vertexCount: base.vertexCount,
    indexCount: culledIndices.length,
  };
}

function isHeadGroupRole(role: AvatarLayerSpec['role']): boolean {
  return (
    role === 'head_base' ||
    role === 'face_blush' ||
    role === 'face_nose' ||
    role === 'face_forehead_shadow' ||
    role === 'mouth_cavity' ||
    role === 'mouth_tongue' ||
    role === 'mouth_teeth' ||
    role === 'mouth_lip' ||
    role.startsWith('eye_') ||
    role.startsWith('brow_') ||
    role === 'hair_crown' ||
    role === 'bangs' ||
    role === 'side_hair_l' ||
    role === 'side_hair_r' ||
    role === 'ahoge' ||
    role === 'accessory'
  );
}

function evalChainOffset(
  nodes: [number, number][],
  proj: number,
  out: [number, number]
): void {
  const fIdx = clamp(proj, 0, 1) * (nodes.length - 1);
  const i0 = Math.floor(fIdx);
  const i1 = Math.min(nodes.length - 1, i0 + 1);
  const frac = fIdx - i0;
  out[0] = lerp(nodes[i0][0], nodes[i1][0], frac);
  out[1] = lerp(nodes[i0][1], nodes[i1][1], frac);
}

/**
 * Compute dynamic vertex positions and pseudo-3D normals for a single layer
 * driven strictly by the shared hierarchical AnatomicalRig solver, coupled FFD
 * micro-expressions, hardware-stenciled eye/mouth sockets, and S-wave physics.
 */
export function updateLayerMesh(
  layer: AvatarLayerSpec,
  mesh: LayerMeshGeometry,
  params: AvatarParams,
  physics: PhysicsWorld,
  timeSec: number,
  aspect: number,
  sharedRigFrame?: RigEvaluationFrame
): void {
  const { cols, rows, vertices } = mesh;
  const frame =
    sharedRigFrame ??
    createRigFrame(
      buildRigFromAnatomy({
        crownY: layer.anatomy?.crownY ?? 0.055,
        chinY: layer.anatomy?.chinY ?? 0.352,
        waistY: layer.anatomy?.waistY ?? 0.625,
        headHalfWidth: layer.anatomy?.headHalfWidth ?? 0.105,
        cx: layer.pivot[0],
        eyeY: layer.pivot[1],
      }),
      params,
      physics,
      timeSec
    );

  const ffd = FFD_IDENTITY.map((pt) => [pt[0], pt[1]] as [number, number]);
  if (layer.role === 'head_base') {
    const jawDrop = params.mouthOpen * 0.009;
    ffd[13][1] += jawDrop;
    ffd[14][1] += jawDrop;
  } else if (layer.role === 'skirt' && !layer.anatomy) {
    const spinNorm = Math.max(physics.activeSpinFactor, Math.min(1, params.skirtSpinSpeed / 48));
    const wave = Math.sin(physics.spinAngleRad) * 0.036 * spinNorm;
    for (let j = 2; j < 4; j++) {
      const rowGain = j === 2 ? 0.55 : 1.0;
      for (let i = 0; i < 4; i++) {
        const side = (i - 1.5) / 1.5;
        ffd[j * 4 + i][0] +=
          side * (spinNorm * 0.058 + params.windStrength * 0.02) * rowGain + wave * rowGain;
        ffd[j * 4 + i][1] -= spinNorm * 0.024 * rowGain;
      }
    }
  }

  const dir = physics.director;
  const idleMicroX = perlin1D(timeSec * 0.48, 17) * 0.0006;
  const idleMicroY = perlin1D(timeSec * 0.56, 31) * 0.0006;
  const hw = frame.rig.head.headHalfWidth;
  const chinY = frame.rig.head.chin[1];
  const waistY = frame.rig.spine.waist[1];
  const skullX = frame.rig.head.skullCenter[0];
  const featX = (layer.featureCenter ?? layer.pivot)[0];
  const featY = (layer.featureCenter ?? layer.pivot)[1];

  const isHead = isHeadGroupRole(layer.role);
  // Head skull, forehead skin, eyebrows, eyes, mouth, and body_unified NEVER get double-swept by generic chain physics!
  const allowChainPhysics =
    Boolean(layer.physicsChainId) &&
    layer.role !== 'body_unified' &&
    layer.role !== 'head_base' &&
    !layer.role.startsWith('brow_') &&
    !layer.role.startsWith('eye_') &&
    !layer.role.startsWith('mouth_');

  const chainState = allowChainPhysics && layer.physicsChainId ? physics.chains.get(layer.physicsChainId) : undefined;
  const activePin = allowChainPhysics && layer.physicsChainId
    ? physics.pins.find((p) => p.chainId === layer.physicsChainId)
    : undefined;

  // Localized corneal iris + recessed pupil parallax + natural micro-saccades + eye-jelly shimmer
  let gazeX = 0;
  let gazeY = 0;
  if (layer.role === 'eye_iris_l' || layer.role === 'eye_iris_r') {
    gazeX = clamp(params.eyeBallX + dir.saccadeX, -1, 1) * 0.0068;
    gazeY = -clamp(params.eyeBallY + dir.saccadeY, -1, 1) * 0.0046;
  } else if (layer.role === 'eye_pupil_l' || layer.role === 'eye_pupil_r') {
    gazeX = clamp(params.eyeBallX + dir.saccadeX, -1, 1) * 0.0076;
    gazeY = -clamp(params.eyeBallY + dir.saccadeY, -1, 1) * 0.0052;
  } else if (layer.role === 'eye_highlight_l' || layer.role === 'eye_highlight_r') {
    gazeX = clamp(params.eyeBallX + dir.saccadeX, -1, 1) * 0.0046 + dir.eyeJellyX;
    gazeY = -clamp(params.eyeBallY + dir.saccadeY, -1, 1) * 0.0030 + dir.eyeJellyY;
  }

  const explodeX = (layer.depthBias - 0.5) * params.explodeAmount * 0.44;
  const explodeY = (0.5 - layer.depthBias) * params.explodeAmount * 0.06;

  // Cohesive synchronized eyelid blink (top lid & upper lash descend cleanly together toward lower rim)
  const isEyeBlinkLayer =
    layer.role === 'eye_sclera_l' ||
    layer.role === 'eye_sclera_r' ||
    layer.role === 'eye_lash_l' ||
    layer.role === 'eye_lash_r';
  const eyeOpenVal = layer.role.endsWith('_l') ? params.eyeOpenL : params.eyeOpenR;
  const eyeSqueeze = 1 - clamp(eyeOpenVal, 0, 1);

  const isMouthLayer =
    layer.role === 'mouth_cavity' ||
    layer.role === 'mouth_tongue' ||
    layer.role === 'mouth_teeth' ||
    layer.role === 'mouth_lip';

  const hasSkirtMultiChain =
    layer.role === 'skirt' &&
    physics.chains.has('ai_chain_skirt_l') &&
    physics.chains.has('ai_chain_skirt_c') &&
    physics.chains.has('ai_chain_skirt_r');

  const skirtPins = hasSkirtMultiChain
    ? physics.pins.filter((p) => p.chainId.startsWith('ai_chain_skirt_'))
    : activePin
      ? [activePin]
      : [];

  // Shared 3D socket z-offset per layer role (sculpted hair wraps closely around skull ellipsoid, zero flat-card float!)
  let headZBias = 0.02;
  if (layer.role === 'eye_pupil_l' || layer.role === 'eye_pupil_r') {
    headZBias = 0.028;
  } else if (layer.role === 'eye_highlight_l' || layer.role === 'eye_highlight_r') {
    headZBias = 0.044;
  } else if (layer.role.startsWith('eye_') || layer.role.startsWith('brow_') || layer.role === 'face_nose') {
    headZBias = 0.036;
  } else if (layer.role === 'face_forehead_shadow') {
    headZBias = 0.024;
  } else if (isMouthLayer) {
    headZBias = 0.040;
  } else if (layer.role === 'hair_crown') {
    headZBias = 0.048;
  } else if (layer.role === 'bangs' || layer.role === 'ahoge' || layer.role === 'accessory') {
    headZBias = 0.056;
  } else if (layer.role === 'side_hair_l' || layer.role === 'side_hair_r') {
    headZBias = 0.054;
  }

  const zoom = params.cameraZoom;
  const chainOut: [number, number] = [0, 0];
  let vIdx = 0;

  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;

      evalBezierFFD4x4(ffd, u, v, FFD_TMP);
      let x = u + FFD_TMP[0] + gazeX + idleMicroX;
      let y = v + FFD_TMP[1] + gazeY + idleMicroY;

      // Cohesive upper eyelid closing toward lower rim (featY + 0.004) + gentle smiling lower-lid lift (crescent eye warmth)
      if (isEyeBlinkLayer && (eyeSqueeze > 0.001 || params.mouthForm > 0.15 || dir.twirlHeadSmile > 0.05)) {
        const dxE = u - featX;
        const dyE = v - (featY + 0.004);
        const wE = Math.exp(-(dxE * dxE) / (hw * hw * 0.24) - (dyE * dyE) / (hw * hw * 0.14));
        const smileLift = clamp((params.mouthForm + dir.twirlHeadSmile * 0.35 - 0.15) / 0.85, 0, 1);
        if (dyE < 0) {
          y -= dyE * eyeSqueeze * 0.92 * wE;
        } else {
          y -= dyE * (eyeSqueeze * 0.28 + smileLift * 0.18 * (1 - eyeSqueeze)) * wE;
        }
      }

      // Subtle living pupil breathing dilation (clips cleanly inside eye_sclera stencil)
      if (layer.role === 'eye_pupil_l' || layer.role === 'eye_pupil_r') {
        const dxP = u - featX;
        const dyP = v - featY;
        const wP = Math.exp(-(dxP * dxP + dyP * dyP) / (hw * hw * 0.08));
        const pupilScale =
          1 +
          Math.sin(timeSec * 1.45) * 0.048 +
          clamp(params.mouthOpen, 0, 1) * 0.055 -
          clamp(params.mouthForm - 0.35, 0, 0.65) * 0.04;
        x += dxP * (pupilScale - 1) * wP;
        y += dyP * (pupilScale - 1) * wP;
      }

      if (layer.role === 'brow_l' || layer.role === 'brow_r') {
        const dxB = u - featX;
        const dyB = v - featY;
        const wB = Math.exp(-(dxB * dxB) / 0.004 - (dyB * dyB) / 0.002);
        const liveBrow = params.browY + dir.idleBrowY + dir.twirlHeadSmile * 0.28;
        y -= liveBrow * 0.0085 * wB;
      }

      // Layered AIUEO anatomical mouth morphing + gentle twirl smile
      if (isMouthLayer) {
        const dxM = u - featX;
        const dyM = v - featY;
        const mInf = Math.exp(-(dxM * dxM) / 0.0028 - (dyM * dyM) / 0.0014);
        const open = params.mouthOpen;
        const mForm = clamp(params.mouthForm + dir.twirlHeadSmile * 0.35, -1, 1);
        // Unified synchronized cavity/teeth/tongue stretch on shared [32,42] grid so tongue stays firmly inside lower mouth!
        if (layer.role === 'mouth_cavity') {
          x += dxM * mForm * 0.30 * mInf;
          y += dyM * (-0.42 + open * 1.02) * mInf + open * 0.002 * mInf;
        } else if (layer.role === 'mouth_teeth') {
          x += dxM * mForm * 0.30 * mInf;
          y += dyM * (-0.42 + open * 0.96) * mInf + open * 0.0016 * mInf;
        } else if (layer.role === 'mouth_tongue') {
          x += dxM * mForm * 0.30 * mInf;
          y += dyM * (-0.42 + open * 1.02) * mInf + open * 0.0026 * mInf;
        } else {
          // Delicate lip contour hugging oral cavity
          const upperShift = dyM < 0.001 ? -open * 0.0045 : open * 0.0105;
          y += upperShift * mInf;
          x += dxM * mForm * 0.28 * mInf;
          y -= Math.min(0.0045, Math.abs(dxM) * 0.18) * mForm * mInf;
        }
      }

      // Multi-node S-wave secondary physics + windward-hugging / leeward-billowing skirt wrap
      if (hasSkirtMultiChain) {
        const cL = physics.chains.get('ai_chain_skirt_l')!;
        const cC = physics.chains.get('ai_chain_skirt_c')!;
        const cR = physics.chains.get('ai_chain_skirt_r')!;
        const waistRef = layer.anatomy?.waistY ?? waistY;
        // Keep waistband and upper hip firmly anchored to the pelvis (ZERO sliding off the thighs!)
        const vMask = layer.anatomy ? smoothRange(waistRef + 0.042, waistRef + 0.25, v) : 1;
        if (vMask > 0.001) {
          const vProj = clamp((v - waistRef) / Math.max(0.05, cC.spec.tip[1] - waistRef), 0, 1);
          evalChainOffset(cL.nodeOffsets, vProj, chainOut);
          const lx = chainOut[0];
          const ly = chainOut[1];
          evalChainOffset(cC.nodeOffsets, vProj, chainOut);
          const cxOff = chainOut[0];
          const cyOff = chainOut[1];
          evalChainOffset(cR.nodeOffsets, vProj, chainOut);
          const rx = chainOut[0];
          const ry = chainOut[1];

          const tSide = clamp((u - 0.32) / 0.36, 0, 1);
          let dxS = tSide <= 0.5 ? lerp(lx, cxOff, tSide * 2) : lerp(cxOff, rx, (tSide - 0.5) * 2);
          let dyS = tSide <= 0.5 ? lerp(ly, cyOff, tSide * 2) : lerp(cyOff, ry, (tSide - 0.5) * 2);

          // Traveling helical pleat wave + symmetric centrifugal bell flare during 2.5D dance twirl & skirt spin
          const spinNorm = Math.max(physics.activeSpinFactor, Math.min(1, params.skirtSpinSpeed / 48));
          const colWave = Math.sin(physics.spinAngleRad + (u - skullX) * 7.2 - v * 4.2);
          const flareX = ((u - skullX) * 0.062 + colWave * 0.011) * spinNorm;
          const flareY = (-0.012 - 0.006 * Math.cos(physics.spinAngleRad + (u - skullX) * 6.0)) * spinNorm;

          // Override rigid global pull with localized Gaussian cloth fold when grabbed/pinned
          if (skirtPins.length > 0) {
            dxS *= 0.22;
            dyS *= 0.22;
            for (const p of skirtPins) {
              const st = physics.chains.get(p.chainId);
              const px0 = p.anchor?.[0] ?? st?.spec.tip[0] ?? skullX;
              const py0 = p.anchor?.[1] ?? st?.spec.tip[1] ?? (waistRef + 0.18);
              const rad = p.radius ?? 0.19;
              const dist2 = (u - px0) * (u - px0) + (v - py0) * (v - py0) * 0.72;
              const radialW = Math.exp(-dist2 / (rad * rad));
              const softDrop = radialW * vMask;
              dxS += p.dx * softDrop + (p.depthOffset * 0.00018) * (u - px0) * softDrop;
              dyS += p.dy * softDrop - Math.abs(p.depthOffset * 0.00012) * radialW * vMask;
            }
            x += (dxS + flareX) * vMask;
            y += (dyS + flareY) * vMask;
          } else {
            // Physically accurate wind drape: windward edge presses snugly against the thigh (never slides off!)
            // while only the leeward lower hem billows outward and lifts softly.
            const uRel = clamp((u - skullX) / Math.max(0.08, hw * 1.45), -1, 1);
            let drapedDx = dxS;
            if (drapedDx > 0) {
              const leewardW = 0.06 + 0.94 * smoothRange(-0.82, 0.72, uRel);
              drapedDx = clamp(drapedDx * leewardW, 0, 0.064);
              // Hard thigh-wrap guard: viewer-left edge may never slide right past the left thigh root!
              if (u < skullX - hw * 0.18) drapedDx = Math.min(drapedDx, 0.006);
            } else if (drapedDx < 0) {
              const leewardW = 0.06 + 0.94 * smoothRange(0.82, -0.72, uRel);
              drapedDx = clamp(drapedDx * leewardW, -0.064, 0);
              if (u > skullX + hw * 0.18) drapedDx = Math.max(drapedDx, -0.006);
            }
            const hemLift = -Math.abs(drapedDx) * 0.15;
            const drapedDy = clamp(dyS * 0.45, -0.022, 0.022) + hemLift;
            x += (drapedDx + flareX) * vMask;
            y += (drapedDy + flareY) * vMask;
          }
        }
      } else if (chainState) {
        const ax = chainState.spec.anchor[0];
        const ay = chainState.spec.anchor[1];
        const tx = chainState.spec.tip[0];
        const ty = chainState.spec.tip[1];
        const span = Math.max(0.04, Math.hypot(tx - ax, ty - ay));
        const proj = clamp(((u - ax) * (tx - ax) + (v - ay) * (ty - ay)) / (span * span), 0, 1);
        evalChainOffset(chainState.nodeOffsets, proj, chainOut);

        const isBangs = layer.role === 'bangs';
        const isAhoge = layer.role === 'ahoge';
        const clampedOutX = isBangs
          ? clamp(chainOut[0], -0.018, 0.018)
          : isAhoge
            ? clamp(chainOut[0], -0.028, 0.028)
            : chainOut[0];
        const clampedOutY = isBangs
          ? clamp(chainOut[1], -0.012, 0.012)
          : isAhoge
            ? clamp(chainOut[1], -0.018, 0.018)
            : chainOut[1];

        const rootLock =
          layer.role === 'side_hair_l' || layer.role === 'side_hair_r'
            ? smoothRange(chinY - 0.03, chinY + 0.08, v)
            : layer.role === 'hair_back_wing_l' || layer.role === 'hair_back_wing_r'
              ? smoothRange(frame.rig.head.skullCenter[1], waistY + 0.04, v) * smoothRange(hw * 0.56, hw * 1.15, Math.abs(u - skullX))
              : isBangs
                ? smoothRange(ay + 0.02, ay + 0.11, v) * 0.42
                : layer.role === 'face_forehead_shadow'
                  ? smoothRange(ay + 0.02, ay + 0.08, v) * 0.25
                  : isAhoge
                    ? smoothRange(ty + 0.01, ay - 0.01, v) * 0.65
                    : 1;

        if (activePin && activePin.anchor) {
          const px0 = activePin.anchor[0];
          const py0 = activePin.anchor[1];
          const rad = activePin.radius ?? 0.15;
          const dist2 = (u - px0) * (u - px0) + (v - py0) * (v - py0) * 0.8;
          const gWeight = Math.exp(-dist2 / (rad * rad)) * smoothRange(ay, ay + 0.06, v);
          x += activePin.dx * gWeight + clampedOutX * rootLock * 0.25;
          y += activePin.dy * gWeight + clampedOutY * rootLock * 0.25;
        } else {
          x += clampedOutX * rootLock;
          y += clampedOutY * rootLock;
        }
      }

      // Hierarchical skeletal bone + 3D skull spherical projection (cohesive volumetric wrap, zero flat-sheet parallax!)
      if (layer.role === 'hair_back' || layer.role === 'hair_back_wing_l' || layer.role === 'hair_back_wing_r') {
        const uNorm = clamp((u - skullX) / Math.max(0.05, hw * 1.5), -1, 1);
        const depthShape = 0.35 + 0.65 * Math.cos(Math.PI * 0.5 * uNorm);
        const backZBias = -0.42 * depthShape;
        const backZOff = -hw * 0.38 * depthShape;
        evalHeadPoint(frame, x, y, backZBias, PT_HEAD);
        evalBodyPoint(frame, x, y, PT_BODY, backZOff);
        const wBody = smoothRange(chinY - 0.02, waistY + 0.02, v);
        x = lerp(PT_HEAD[0], PT_BODY[0], wBody);
        y = lerp(PT_HEAD[1], PT_BODY[1], wBody);
      } else if (isHead) {
        // Rounded dome crown wrapping for bangs/hair_crown/side_hair so hair hugs skull naturally during head turns
        let zEffective = headZBias;
        if (layer.role === 'bangs' || layer.role === 'hair_crown' || layer.role === 'accessory') {
          const uDome = clamp((u - skullX) / Math.max(0.05, hw * 1.48), -1, 1);
          zEffective = headZBias * Math.cos(uDome * Math.PI * 0.44);
        } else if (layer.role === 'side_hair_l' || layer.role === 'side_hair_r') {
          const uDome = clamp((u - skullX) / Math.max(0.05, hw * 1.48), -1, 1);
          const chestBlend = smoothRange(chinY - 0.02, chinY + 0.14, v);
          zEffective = lerp(headZBias, 0.026, chestBlend) * Math.cos(uDome * Math.PI * 0.40);
        }
        evalHeadPoint(frame, x, y, zEffective, PT_TMP);
        x = PT_TMP[0];
        y = PT_TMP[1];
        if (layer.role === 'face_forehead_shadow') {
          // Subtle real-time cast shadow tracking from bangs onto forehead (live2d-forge / langcore style)
          x += frame.headTurnX * 0.0042;
          y += Math.max(-0.002, frame.headTurnY * 0.0024);
        }
      } else if (layer.role === 'neck') {
        evalNeckPoint(frame, x, y, PT_TMP);
        x = PT_TMP[0];
        y = PT_TMP[1];
      } else if (layer.role === 'arm_l') {
        evalArmPoint(frame, 'left', x, y, PT_TMP);
        x = PT_TMP[0];
        y = PT_TMP[1];
      } else if (layer.role === 'arm_r') {
        evalArmPoint(frame, 'right', x, y, PT_TMP);
        x = PT_TMP[0];
        y = PT_TMP[1];
      } else if (layer.role === 'legs') {
        evalBodyPoint(frame, x, y, PT_TMP);
        const legWeight = 1 - smoothRange(waistY, waistY + 0.25, v);
        // Apply body roll conservatively vertically, while tracking full 3D spin projection around spine centerline cleanly!
        const spunPt: [number, number] = [0, 0];
        evalBodyPoint(frame, u, v, spunPt);
        x = lerp(spunPt[0], PT_TMP[0], legWeight * 0.4);
        y = lerp(v, PT_TMP[1], Math.max(legWeight * 0.4, Math.abs(frame.twirlDipY) > 1e-4 ? 0.45 : 0));
      } else if (layer.role === 'body_unified') {
        // Non-destructive whole-portrait 2.5D rig: smooth head tracking, breathing, blended outer hair & wind-wrapped hem (ZERO holes or folds!)
        const wHead = 1 - smoothRange(chinY - 0.015, frame.rig.spine.collar[1] + 0.03, v);
        const wOuterHair =
          smoothRange(hw * 0.82, hw * 1.62, Math.abs(u - skullX)) *
          smoothRange(frame.rig.head.crown[1] + 0.04, chinY + 0.18, v) *
          (1 - smoothRange(waistY - 0.02, waistY + 0.10, v));
        const wSkirtSway = smoothRange(waistY + 0.04, waistY + 0.28, v);

        const cHairL = physics.chains.get('ai_chain_back_l');
        const cHairR = physics.chains.get('ai_chain_back_r');
        if (wOuterHair > 0.005 && (cHairL || cHairR)) {
          const sideT = smoothRange(skullX - hw * 0.55, skullX + hw * 0.55, u);
          let lx = 0, ly = 0, rx = 0, ry = 0;
          if (cHairL) {
            const pNorm = clamp((v - cHairL.spec.anchor[1]) / Math.max(0.08, cHairL.spec.tip[1] - cHairL.spec.anchor[1]), 0, 1);
            evalChainOffset(cHairL.nodeOffsets, pNorm, chainOut);
            lx = chainOut[0]; ly = chainOut[1];
          }
          if (cHairR) {
            const pNorm = clamp((v - cHairR.spec.anchor[1]) / Math.max(0.08, cHairR.spec.tip[1] - cHairR.spec.anchor[1]), 0, 1);
            evalChainOffset(cHairR.nodeOffsets, pNorm, chainOut);
            rx = chainOut[0]; ry = chainOut[1];
          }
          const hx = clamp(lerp(lx, rx, sideT), -0.045, 0.045);
          const hy = clamp(lerp(ly, ry, sideT), -0.025, 0.025);
          x += hx * wOuterHair * 0.65;
          y += hy * wOuterHair * 0.45;
        }
        const cSkirt = physics.chains.get('ai_chain_skirt_c');
        if (cSkirt && wSkirtSway > 0.005) {
          const pNorm = clamp((v - waistY) / Math.max(0.08, cSkirt.spec.tip[1] - waistY), 0, 1);
          evalChainOffset(cSkirt.nodeOffsets, pNorm, chainOut);
          const spinNorm = Math.max(physics.activeSpinFactor, Math.min(1, params.skirtSpinSpeed / 48));
          const flareX = (u - skullX) * 0.015 * spinNorm;
          const waveX = Math.sin(physics.spinAngleRad + (u - skullX) * 5.0 - v * 3.0) * 0.004 * spinNorm;
          const uRel = clamp((u - skullX) / Math.max(0.08, hw * 1.45), -1, 1);
          let sx = chainOut[0] * 0.36;
          if (sx > 0) sx *= 0.25 + 0.75 * smoothRange(-0.8, 0.7, uRel);
          else if (sx < 0) sx *= 0.25 + 0.75 * smoothRange(0.8, -0.7, uRel);
          sx = clamp(sx, -0.026, 0.026);
          x += (sx + flareX + waveX) * wSkirtSway;
          y += clamp(chainOut[1] * 0.16, -0.010, 0.010) * wSkirtSway;
        }
        evalHeadPoint(frame, x, y, 0.024, PT_HEAD);
        evalBodyPoint(frame, x, y, PT_BODY);
        x = lerp(PT_BODY[0], PT_HEAD[0], wHead);
        y = lerp(PT_BODY[1], PT_HEAD[1], wHead);
      } else {
        // Gentle delayed inertia sway on chest bow/brooch ribbons & subtle jacket/torso breeze flutter
        if (layer.id === 'ai_acc_bow_brooch') {
          const collarAnchorY = frame.rig.spine.collar[1] + 0.015;
          const vDrop = smoothRange(collarAnchorY, collarAnchorY + 0.10, v);
          const windRad = (params.windAngleDeg * Math.PI) / 180;
          const windRib = params.physicsEnabled ? Math.cos(windRad) * params.windStrength * 0.014 : 0;
          x += (Math.sin(timeSec * 1.85 - 0.55) * 0.0018 + frame.headTurnX * 0.002 + frame.bodyTurn * 0.003 + windRib) * vDrop;
          y += Math.cos(timeSec * 1.65 - 0.4) * 0.001 * vDrop;
        } else if (layer.role === 'torso' && params.physicsEnabled && params.windStrength > 0.02) {
          const windRad = (params.windAngleDeg * Math.PI) / 180;
          const windHem = Math.cos(windRad) * params.windStrength * (0.75 + 0.25 * Math.sin(timeSec * 2.1 - v * 4));
          const hemW = smoothRange(frame.rig.spine.chest[1], waistY + 0.05, v);
          x += clamp(windHem * 0.0075, -0.008, 0.008) * hemW;
        }
        evalBodyPoint(frame, x, y, PT_TMP);
        x = PT_TMP[0];
        y = PT_TMP[1];
      }

      x += explodeX;
      y += explodeY;

      const clipX = ((x - 0.5) * 2 * zoom) / Math.max(aspect, 0.4);
      const clipY = (0.5 - y) * 2 * zoom;

      // Soft anatomical local relief normals (never coarse cylinder wrapping across entire body)
      const nx3d = clamp((u - skullX) * 0.34, -0.45, 0.45);
      const ny3d = clamp(-(v - 0.36) * 0.28, -0.45, 0.45);
      const nz3d = Math.sqrt(Math.max(0.25, 1 - nx3d * nx3d - ny3d * ny3d));
      const len = Math.hypot(nx3d, ny3d, nz3d) || 1;
      const base = vIdx * 7;
      vertices[base] = clipX;
      vertices[base + 1] = clipY;
      vertices[base + 2] = layer.depthBias;
      vertices[base + 3] = u;
      vertices[base + 4] = v;
      vertices[base + 5] = clamp(nx3d / len + frame.headTurnX * 0.16, -0.85, 0.85);
      vertices[base + 6] = clamp(ny3d / len - frame.headTurnY * 0.16, -0.85, 0.85);
      vIdx++;
    }
  }

  // Positive-Jacobian grid anti-fold guard on flexing hair, skirt & whole-portrait layers (sign-aware for 360-deg back view)
  if (chainState || hasSkirtMultiChain || layer.role === 'body_unified') {
    const stride = cols + 1;
    const minCellStepX = (0.002 * zoom) / Math.max(aspect, 0.4);
    const checkHoriz = Math.abs(frame.spinCos) > 0.25;
    const dirSign = frame.spinCos >= 0 ? 1 : -1;
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 1; r < rows; r++) {
        for (let c = 1; c < cols; c++) {
          const idx = (r * stride + c) * 7;
          const idxL = idx - 7;
          const idxR = idx + 7;
          const idxU = idx - stride * 7;
          const idxD = idx + stride * 7;
          const midX = (vertices[idxL] + vertices[idxR]) * 0.5;
          const midY = (vertices[idxU + 1] + vertices[idxD + 1]) * 0.5;
          if (
            checkHoriz &&
            (dirSign * (vertices[idx] - vertices[idxL]) <= minCellStepX * 0.2 ||
              dirSign * (vertices[idxR] - vertices[idx]) <= minCellStepX * 0.2)
          ) {
            vertices[idx] = lerp(vertices[idx], midX, 0.55);
          }
          if (vertices[idx + 1] >= vertices[idxU + 1] - 0.0005 || vertices[idx + 1] <= vertices[idxD + 1] + 0.0005) {
            vertices[idx + 1] = lerp(vertices[idx + 1], midY, 0.55);
          }
        }
      }
    }
  }
}
