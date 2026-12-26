import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OneEuroFilter,
  evalBezierFFD4x4,
  perlin1D,
  smootherstep,
} from '../src/math.ts';
import { PhysicsWorld as PW } from '../src/physics.ts';
import {
  buildRigFromAnatomy,
  createRigFrame,
  evalArmPoint,
  evalBodyPoint,
  evaluateLiveRigSkeleton,
} from '../src/kinematics.ts';
import { createAdaptiveLayerMesh, createLayerMesh, updateLayerMesh } from '../src/deformer.ts';
import {
  buildCubismModel3Manifest,
  buildCubismPhysics3Json,
  buildInochi2DManifest,
} from '../src/openExports.ts';
import { buildExpressionOverlayLayers } from '../src/expressions.ts';
import { computeDynamicZOrder } from '../src/renderer.ts';
import type { AvatarBundle, AvatarParams, PhysicsChainSpec } from '../src/types.ts';

function defaultParams(): AvatarParams {
  return {
    headX: 0,
    headY: 0,
    headZ: 0,
    eyeOpenL: 1,
    eyeOpenR: 1,
    eyeBallX: 0,
    eyeBallY: 0,
    mouthOpen: 0,
    mouthForm: 0,
    browY: 0,
    breath: 0.5,
    bodyX: 0,
    windStrength: 0,
    windAngleDeg: 0,
    skirtSpinSpeed: 0,
    skirtSpinDir: 1,
    lightAzimuthDeg: 0,
    lightElevationDeg: 45,
    relightPreset: 'albedo',
    artStyle: 'clear',
    scenePreset: 'atelier',
    whiteClayMode: false,
    orthoMode: false,
    explodeAmount: 0,
    layerSolo: 'all',
    showSkeleton: false,
    physicsEnabled: true,
    cameraAzimuthDeg: 0,
    cameraElevationDeg: 0,
    cameraZoom: 1,
  };
}

describe('Core Engine Math & Physics', () => {
  it('evaluates 4x4 Cubic Bézier FFD accurately at boundaries and center', () => {
    const offsets: [number, number][] = Array.from({ length: 16 }, () => [0, 0]);
    offsets[0] = [0.2, -0.1];
    offsets[15] = [-0.4, 0.3];
    const out: [number, number] = [0, 0];

    evalBezierFFD4x4(offsets, 0, 0, out);
    assert.ok(Math.abs(out[0] - 0.2) < 1e-6);
    assert.ok(Math.abs(out[1] + 0.1) < 1e-6);

    evalBezierFFD4x4(offsets, 1, 1, out);
    assert.ok(Math.abs(out[0] + 0.4) < 1e-6);
    assert.ok(Math.abs(out[1] - 0.3) < 1e-6);
  });

  it('dampens high-frequency jitter with OneEuroFilter while tracking large steps', () => {
    const f = new OneEuroFilter(1.0, 0.2);
    const dt = 1 / 60;
    let maxJitterOut = 0;
    for (let i = 0; i < 60; i++) {
      const jitter = (i % 2 === 0 ? 1 : -1) * 0.05;
      const y = f.filter(jitter, dt);
      if (i > 10) maxJitterOut = Math.max(maxJitterOut, Math.abs(y));
    }
    assert.ok(maxJitterOut < 0.025, `Expected jitter dampened, got ${maxJitterOut}`);

    // Fast step response
    let val = 0;
    for (let i = 0; i < 15; i++) {
      val = f.filter(1.0, dt);
    }
    assert.ok(val > 0.75, `Expected fast convergence, got ${val}`);
  });

  it('bounds Perlin noise and smootherstep cleanly', () => {
    assert.equal(smootherstep(-1), 0);
    assert.equal(smootherstep(0.5), 0.5);
    assert.equal(smootherstep(2), 1);
    for (let i = 0; i < 50; i++) {
      const n = perlin1D(i * 0.37);
      assert.ok(n >= -1 && n <= 1);
    }
  });

  it('handles Grab & Pin physics deformation and pin clearing', () => {
    const pw = new PW();
    const specs: PhysicsChainSpec[] = [
      {
        id: 'skirt_c',
        label: '裙摆',
        anchor: [0.5, 0.6],
        tip: [0.5, 0.85],
        nodes: 4,
        gravityScale: 0.4,
        windScale: 1.4,
        spinScale: 1.4,
        category: 'skirt',
      },
    ];
    pw.loadSpecs(specs);
    const pin = pw.startGrab(0.5, 0.85);
    assert.ok(pin !== null);
    pw.moveGrab(0.62, 0.75);
    pw.endGrab();
    assert.equal(pw.pins.length, 1);

    const params = defaultParams();
    for (let i = 0; i < 40; i++) {
      pw.step(0.016, params);
    }
    const tipOffset = pw.chains.get('skirt_c')!.nodeOffsets[3];
    assert.ok(tipOffset[0] > 0.05 && tipOffset[1] < -0.04);

    pw.clearAllPins();
    assert.equal(pw.pins.length, 0);
  });

  it('preserves shoulder span & neck anchoring in hierarchical rig kinematics', () => {
    const pw = new PW();
    const rig = buildRigFromAnatomy();
    const params = defaultParams();
    params.headX = 0.85;
    params.headY = 0.45;
    params.headZ = 0.25;
    params.bodyX = 0.45;
    const frame = createRigFrame(rig, params, pw, 0.5);

    const shLOut: [number, number] = [0, 0];
    const shROut: [number, number] = [0, 0];
    evalBodyPoint(frame, rig.arms.left.shoulder[0], rig.arms.left.shoulder[1], shLOut);
    evalBodyPoint(frame, rig.arms.right.shoulder[0], rig.arms.right.shoulder[1], shROut);
    const restWidth = Math.hypot(
      rig.arms.right.shoulder[0] - rig.arms.left.shoulder[0],
      rig.arms.right.shoulder[1] - rig.arms.left.shoulder[1]
    );
    const liveWidth = Math.hypot(shROut[0] - shLOut[0], shROut[1] - shLOut[1]);
    assert.ok(Math.abs(liveWidth - restWidth) < 1e-4, `Expected rigid shoulder width, got ${liveWidth} vs ${restWidth}`);

    const armShOut: [number, number] = [0, 0];
    evalArmPoint(frame, 'left', rig.arms.left.shoulder[0], rig.arms.left.shoulder[1], armShOut);
    assert.ok(Math.hypot(armShOut[0] - shLOut[0], armShOut[1] - shLOut[1]) < 1e-5);

    const sk = evaluateLiveRigSkeleton(rig, params, pw, 0.5);
    assert.equal(sk.spine.length, 4);
    assert.equal(sk.armL.length, 4);
    assert.equal(sk.armR.length, 4);
  });

  it('drives volumetric 2.5D dance twirl without paper-edge collapse or neck stretch during singleTurn', () => {
    const pw = new PW();
    const rig = buildRigFromAnatomy();
    const params = defaultParams();
    const restNeckLen = Math.hypot(
      rig.head.neckTop[0] - rig.spine.collar[0],
      rig.head.neckTop[1] - rig.spine.collar[1]
    );

    pw.triggerSingleTurn();
    let minSpinCos = 1;
    let maxNeckDelta = 0;
    let maxYaw = 0;
    let maxBodyX = 0;
    for (let i = 0; i < 125; i++) {
      pw.step(0.016, params);
      const frame = createRigFrame(rig, params, pw, i * 0.016);
      minSpinCos = Math.min(minSpinCos, frame.spinCos);
      maxYaw = Math.max(maxYaw, Math.abs(pw.director.twirlYaw));
      maxBodyX = Math.max(maxBodyX, Math.abs(pw.director.twirlBodyX));
      const liveNeckLen = Math.hypot(
        frame.liveNeckTop2D[0] - frame.liveCollar2D[0],
        frame.liveNeckTop2D[1] - frame.liveCollar2D[1]
      );
      maxNeckDelta = Math.max(maxNeckDelta, Math.abs(liveNeckLen - restNeckLen));
      if (i === 19) {
        assert.ok(pw.activeSpinFactor > 0.3, `Expected active spin impulse, got ${pw.activeSpinFactor}`);
        assert.ok(pw.director.twirlArmFlare > 0.25, 'Expected symmetrical arm balance lift during twirl');
        assert.ok(Math.abs(pw.director.twirlYaw) > 0.1, 'Expected head follow-through yaw during twirl');
        assert.ok(Math.abs(pw.director.twirlBodyX) > 0.1, 'Expected pelvis/torso whip during twirl');
      }
    }
    assert.ok(minSpinCos >= 0.99, `Expected anti-paper-flat 2.5D envelope (no 90-deg edge collapse), got minSpinCos=${minSpinCos}`);
    assert.ok(maxYaw >= 0.35 && maxBodyX >= 0.35, `Expected lively 3/4 oblique sway, got maxYaw=${maxYaw}, maxBodyX=${maxBodyX}`);
    assert.ok(maxNeckDelta < 1e-5, `Expected invariant neck length (zero stretch), got maxNeckDelta=${maxNeckDelta}`);
    const endFrame = createRigFrame(rig, params, pw, 2.0);
    assert.ok(endFrame.spinCos > 0.99, `Expected settled front facing pose, got ${endFrame.spinCos}`);
  });

  it('culls empty transparent quads via createAdaptiveLayerMesh while keeping padded silhouette coverage', () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Single 8x8 opaque patch in the middle
    for (let y = 28; y < 36; y++) {
      for (let x = 28; x < 36; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 200;
        rgba[i + 1] = 220;
        rgba[i + 2] = 255;
        rgba[i + 3] = 255;
      }
    }
    const full = createLayerMesh(16, 16);
    const adaptive = createAdaptiveLayerMesh(16, 16, rgba, w, h, 1, 4);
    assert.equal(adaptive.vertexCount, full.vertexCount);
    assert.ok(adaptive.indexCount > 0 && adaptive.indexCount < full.indexCount * 0.25,
      `Expected >75% culling on sparse patch, got ${adaptive.indexCount}/${full.indexCount}`);

    // Empty alpha fallback must safely return full grid
    const empty = new Uint8ClampedArray(w * h * 4);
    const fb = createAdaptiveLayerMesh(8, 8, empty, w, h, 1, 4);
    assert.equal(fb.indexCount, 8 * 8 * 6);
  });

  it('exports valid Cubism physics3/model3 reference JSON and Inochi2D open manifest', () => {
    const bundle: AvatarBundle = {
      id: 'test_oc',
      name: '测试角色',
      origin: 'built-in-oc',
      width: 512,
      height: 512,
      layers: [
        {
          id: 'l_eye',
          name: 'EyeL',
          psdGroup: '01_Eyes',
          groupCategory: 'face',
          role: 'eye_iris_l',
          zOrder: 1,
          depthBias: 0.5,
          pivot: [0.45, 0.3],
          meshGrid: [8, 8],
          clipTo: 'l_sclera',
          blendMode: 'additive',
          rgba: new Uint8ClampedArray(4),
        },
      ],
      physicsChains: [
        {
          id: 'chain_hair',
          label: '前发',
          anchor: [0.5, 0.1],
          tip: [0.5, 0.4],
          nodes: 4,
          gravityScale: 0.5,
          windScale: 1.0,
          spinScale: 1.0,
          category: 'hair',
        },
      ],
    };
    const p3 = buildCubismPhysics3Json(bundle) as { Version: number; PhysicsSettings: unknown[] };
    assert.equal(p3.Version, 3);
    assert.equal(p3.PhysicsSettings.length, 1);

    const m3 = buildCubismModel3Manifest(bundle) as { FileReferences: { Physics: string } };
    assert.equal(m3.FileReferences.Physics, 'test_oc.physics3.json');

    const inx = buildInochi2DManifest(bundle) as { puppet: { children: Array<{ blend_mode: string; mask_mode: string }> } };
    assert.equal(inx.puppet.children[0].blend_mode, 'LinearDodge');
    assert.equal(inx.puppet.children[0].mask_mode, 'Mask');
  });

  it('builds 5 procedural Blend Shape expression overlays and flips drawOrder on head turns', () => {
    const bundle: AvatarBundle = {
      id: 'expr_oc',
      name: '表情测试',
      origin: 'built-in-oc',
      width: 256,
      height: 320,
      layers: [],
      physicsChains: [],
      rig: buildRigFromAnatomy(),
    };
    const exprs = buildExpressionOverlayLayers(bundle);
    assert.equal(exprs.length, 5);
    for (const l of exprs) {
      let opaque = 0;
      for (let i = 3; i < l.rgba.length; i += 4) if (l.rgba[i] > 20) opaque++;
      assert.ok(opaque > 50, `Expected non-empty expression pixels for ${l.id}, got ${opaque}`);
    }

    // Dynamic Z-order flip on headX turns while keeping chest shadow strictly after torso
    const sideL = { id: 'ai_side_hair_l', role: 'side_hair_l' as const, zOrder: 30 };
    const sideR = { id: 'ai_side_hair_r', role: 'side_hair_r' as const, zOrder: 30 };
    const shL = { id: 'ai_chest_shadow_l', role: 'side_hair_l' as const, zOrder: 31 };
    const torso = { id: 'ai_torso', role: 'torso' as const, zOrder: 8 };
    assert.ok(computeDynamicZOrder(sideL, 0.7, 1) > computeDynamicZOrder(sideR, 0.7, 1));
    assert.ok(computeDynamicZOrder(sideR, -0.7, 1) > computeDynamicZOrder(sideL, -0.7, 1));
    assert.ok(computeDynamicZOrder(shL, -0.7, 1) > computeDynamicZOrder(torso, -0.7, 1));
    assert.ok(computeDynamicZOrder({ id: 'hb', role: 'hair_back', zOrder: 0 }, 0, -1) > 100);
  });

  it('pins windward skirt edge against thigh, sways whole body with wind, and prevents body_unified folds', () => {
    const rig = buildRigFromAnatomy({ crownY: 0.07, chinY: 0.30, waistY: 0.56, headHalfWidth: 0.10 });
    const chains = [
      { id: 'ai_chain_skirt_l', label: 'L', anchor: [0.38, 0.56] as [number, number], tip: [0.34, 0.85] as [number, number], nodes: 4, gravityScale: 0.8, windScale: 1.0, spinScale: 1.2, category: 'skirt' as const },
      { id: 'ai_chain_skirt_c', label: 'C', anchor: [0.50, 0.56] as [number, number], tip: [0.50, 0.85] as [number, number], nodes: 4, gravityScale: 0.8, windScale: 1.0, spinScale: 1.2, category: 'skirt' as const },
      { id: 'ai_chain_skirt_r', label: 'R', anchor: [0.62, 0.56] as [number, number], tip: [0.66, 0.85] as [number, number], nodes: 4, gravityScale: 0.8, windScale: 1.0, spinScale: 1.2, category: 'skirt' as const },
      { id: 'ai_chain_back_l', label: 'BL', anchor: [0.38, 0.22] as [number, number], tip: [0.28, 0.65] as [number, number], nodes: 4, gravityScale: 0.9, windScale: 1.2, spinScale: 1.0, category: 'hair' as const },
      { id: 'ai_chain_back_r', label: 'BR', anchor: [0.62, 0.22] as [number, number], tip: [0.72, 0.65] as [number, number], nodes: 4, gravityScale: 0.9, windScale: 1.2, spinScale: 1.0, category: 'hair' as const },
    ];
    const pw = new PW();
    pw.loadSpecs(chains);

    const pCalm = { ...defaultParams(), windStrength: 0, windAngleDeg: 0 };
    const pWindOnly = { ...defaultParams(), windStrength: 1.0, windAngleDeg: 0 };
    const pWind = { ...defaultParams(), windStrength: 1.0, windAngleDeg: 0, headX: 0.4, bodyX: -0.3 };
    const fCalm = createRigFrame(rig, pCalm, pw, 1.0);
    const fWindOnly = createRigFrame(rig, pWindOnly, pw, 1.0);
    assert.ok(Math.abs(fWindOnly.bodyTurn - fCalm.bodyTurn) > 0.05, `Expected body to lean noticeably with wind (${fWindOnly.bodyTurn} vs ${fCalm.bodyTurn})`);
    assert.ok(Math.abs(fWindOnly.armThetaL - fCalm.armThetaL) > 0.04, `Expected arms to sway noticeably with wind (${fWindOnly.armThetaL} vs ${fCalm.armThetaL})`);

    for (let i = 0; i < 60; i++) pw.step(0.016, pWind);
    const skirtLayer = {
      id: 'st_bottomwear',
      name: 'skirt',
      psdGroup: '04_Skirt',
      groupCategory: 'skirt' as const,
      role: 'skirt' as const,
      zOrder: 5,
      depthBias: 0.4,
      pivot: [0.5, 0.56] as [number, number],
      meshGrid: [24, 24] as [number, number],
      anatomy: { crownY: 0.07, chinY: 0.30, waistY: 0.56, headHalfWidth: 0.10 },
      rgba: new Uint8ClampedArray(4),
    };
    const mCalm = createLayerMesh(24, 24);
    const mWind = createLayerMesh(24, 24);
    updateLayerMesh(skirtLayer, mCalm, pCalm, new PW(), 1.0, 1.0, createRigFrame(rig, pCalm, new PW(), 1.0));
    updateLayerMesh(skirtLayer, mWind, pWindOnly, pw, 1.0, 1.0, createRigFrame(rig, pWindOnly, pw, 1.0));
    // Check viewer-left mid-thigh row (r=18 -> v=0.75, c=8 -> u=0.33) stays pinned instead of flying off right!
    const idxLeft = (18 * 25 + 8) * 7;
    const dxLeftNorm = (mWind.vertices[idxLeft] - mCalm.vertices[idxLeft]) * 0.5;
    assert.ok(dxLeftNorm < 0.032, `Expected windward left skirt edge to stay wrapped near thigh (dx=${dxLeftNorm.toFixed(4)})`);

    // Ensure body_unified has zero inverted cells at max wind + head/body turn
    const wholeLayer = { ...skirtLayer, id: 'ai_portrait_whole', role: 'body_unified' as const, meshGrid: [32, 40] as [number, number] };
    const mWhole = createLayerMesh(32, 40);
    updateLayerMesh(wholeLayer, mWhole, pWind, pw, 1.0, 0.7);
    let folds = 0;
    const stride = mWhole.cols + 1;
    for (let r = 0; r < mWhole.rows; r++) {
      for (let c = 0; c < mWhole.cols; c++) {
        const i0 = (r * stride + c) * 7;
        if (mWhole.vertices[i0 + 7] - mWhole.vertices[i0] <= 0 || mWhole.vertices[i0 + stride * 7 + 1] - mWhole.vertices[i0 + 1] >= 0) {
          folds++;
        }
      }
    }
    assert.equal(folds, 0, `Expected 0 inverted cells on body_unified, got ${folds}`);
  });
});
