import {
  buildRigFromAnatomy,
  clamp,
  lerp,
  type AnatomicalRig,
  type AvatarBundle,
  type AvatarLayerSpec,
  type LayerGroupId,
  type LayerRole,
  type PhysicsChainSpec,
} from '@lumia/core-engine';
import type { PortraitLandmarks } from './types.ts';

export interface SeeThroughDecodedLayer {
  id?: string;
  name: string;
  zOrder?: number;
  depthMedian?: number | null;
  bbox?: [number, number, number, number];
  rgba: Uint8ClampedArray;
}

export interface LayerBBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/_/g, ' ');
}

function computeAlphaBBox(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  alphaMin = 12
): LayerBBox | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgba[row + x * 4 + 3] > alphaMin) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < x0 || y1 < y0) return null;
  const x0n = x0 / width;
  const y0n = y0 / height;
  const x1n = (x1 + 1) / width;
  const y1n = (y1 + 1) / height;
  return {
    x0: x0n,
    y0: y0n,
    x1: x1n,
    y1: y1n,
    cx: (x0n + x1n) * 0.5,
    cy: (y0n + y1n) * 0.5,
    w: x1n - x0n,
    h: y1n - y0n,
  };
}

function sampleDominantDarkRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  fallback: [number, number, number]
): [number, number, number] {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let count = 0;
  const step = Math.max(1, Math.floor((width * height) / 60000));
  for (let i = 0; i < width * height; i += step) {
    const off = i * 4;
    const a = rgba[off + 3];
    if (a < 180) continue;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < 95) {
      sr += r;
      sg += g;
      sb += b;
      count++;
    }
  }
  if (count < 4) return fallback;
  return [
    Math.round(clamp(sr / count, 18, 86)),
    Math.round(clamp(sg / count, 12, 68)),
    Math.round(clamp(sb / count, 16, 74)),
  ];
}

function sampleAverageRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  fallback: [number, number, number]
): [number, number, number] {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let count = 0;
  for (let i = 0; i < width * height; i += 1) {
    const off = i * 4;
    if (rgba[off + 3] < 160) continue;
    sr += rgba[off];
    sg += rgba[off + 1];
    sb += rgba[off + 2];
    count++;
  }
  if (count < 4) return fallback;
  return [Math.round(sr / count), Math.round(sg / count), Math.round(sb / count)];
}

function blendPixelOver(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  rgb: [number, number, number],
  alpha: number
): void {
  if (x < 0 || x >= width || y < 0 || y >= height || alpha <= 0.005) return;
  const i = (y * width + x) * 4;
  const a = clamp(alpha, 0, 1);
  const dstA = buf[i + 3] / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 1e-4) return;
  buf[i] = Math.round((rgb[0] * a + buf[i] * dstA * (1 - a)) / outA);
  buf[i + 1] = Math.round((rgb[1] * a + buf[i + 1] * dstA * (1 - a)) / outA);
  buf[i + 2] = Math.round((rgb[2] * a + buf[i + 2] * dstA * (1 - a)) / outA);
  buf[i + 3] = Math.round(outA * 255);
}

/** Synthesize crisp anti-aliased smiling closed eyelid arc matching character lash tone. */
function synthesizeClosedEyelid(
  width: number,
  height: number,
  eyeBox: LayerBBox,
  lashRgb: [number, number, number],
  skinRgb: [number, number, number],
  isViewerLeft: boolean
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  const cx = eyeBox.cx * width;
  const cy = (eyeBox.cy + eyeBox.h * 0.06) * height;
  const halfW = Math.max(8, eyeBox.w * width * 0.56);
  // Half-width stroke radius (total visible height ≈ 2×thickness, delicate anime lash line)
  const thickness = Math.max(1.2, Math.min(2.6, eyeBox.h * height * 0.095));
  const curveDrop = Math.max(2.6, eyeBox.h * height * 0.24);
  const tilt = isViewerLeft ? -0.05 : 0.05;

  const x0 = Math.max(0, Math.floor(cx - halfW - 6));
  const x1 = Math.min(width - 1, Math.ceil(cx + halfW + 6));
  const y0 = Math.max(0, Math.floor(cy - curveDrop - thickness - 8));
  const y1 = Math.min(height - 1, Math.ceil(cy + curveDrop + thickness + 8));

  const creaseRgb: [number, number, number] = [
    Math.round(skinRgb[0] * 0.80),
    Math.round(skinRgb[1] * 0.72),
    Math.round(skinRgb[2] * 0.72),
  ];

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const t = (x - cx) / halfW;
      if (Math.abs(t) > 1.06) continue;
      // Graceful downward calm lash arc (outer corner gently lifted with crisp taper)
      const curveY = cy + (1 - t * t) * curveDrop + t * tilt * halfW;
      const dist = Math.abs(y - curveY);
      const taper = Math.max(0.18, Math.pow(Math.cos(clamp(t, -1, 1) * Math.PI * 0.48), 0.75));
      const localThick = thickness * taper;
      if (dist <= localThick + 0.85) {
        const aa = dist <= localThick * 0.45 ? 1 : clamp((localThick + 0.85 - dist) / (localThick * 0.55 + 0.85), 0, 1);
        blendPixelOver(buf, width, height, x, y, lashRgb, aa * 0.94);
      }
      // Subtle upper eyelid crease shadow above the closed lash line
      const creaseDist = Math.abs(y - (curveY - thickness * 3.1));
      if (Math.abs(t) < 0.68 && creaseDist < 1.1) {
        blendPixelOver(buf, width, height, x, y, creaseRgb, (1 - creaseDist / 1.1) * 0.24 * (1 - Math.abs(t) / 0.68));
      }
    }
  }
  return buf;
}

/** Synthesize layered anime AIUEO mouth cavity/tongue/teeth aligned to See-through mouth bbox. */
function synthesizeMouthLayers(
  width: number,
  height: number,
  mouthBox: LayerBBox,
  lipRgb: [number, number, number]
): {
  cavity: Uint8ClampedArray;
  tongue: Uint8ClampedArray;
  teeth: Uint8ClampedArray;
} {
  const cavity = new Uint8ClampedArray(width * height * 4);
  const tongue = new Uint8ClampedArray(width * height * 4);
  const teeth = new Uint8ClampedArray(width * height * 4);

  const cx = mouthBox.cx * width;
  const cy = mouthBox.cy * height;
  const rx = Math.max(6, mouthBox.w * width * 0.48);
  const ry = Math.max(4.5, mouthBox.w * width * 0.30);

  const cavityRgb: [number, number, number] = [
    Math.round(clamp(lipRgb[0] * 0.46, 52, 118)),
    Math.round(clamp(lipRgb[1] * 0.24, 18, 52)),
    Math.round(clamp(lipRgb[2] * 0.30, 26, 62)),
  ];
  const rimRgb: [number, number, number] = [
    Math.round(clamp(lipRgb[0] * 0.85, 92, 185)),
    Math.round(clamp(lipRgb[1] * 0.56, 36, 98)),
    Math.round(clamp(lipRgb[2] * 0.58, 42, 104)),
  ];
  const tongueRgb: [number, number, number] = [232, 122, 134];
  const teethRgb: [number, number, number] = [252, 249, 246];

  const x0 = Math.max(0, Math.floor(cx - rx - 3));
  const x1 = Math.min(width - 1, Math.ceil(cx + rx + 3));
  const y0 = Math.max(0, Math.floor(cy - ry - 3));
  const y1 = Math.min(height - 1, Math.ceil(cy + ry + 3));

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const nx = (x - cx) / rx;
      // Upper lip slightly flatter, lower lip softly rounded
      const ny = (y - cy) / ry;
      const topPinch = ny < 0 ? 1.18 : 0.96;
      const d = Math.hypot(nx, ny * topPinch);
      if (d <= 1.08) {
        const aa = d <= 0.88 ? 1 : clamp((1.08 - d) / 0.2, 0, 1);
        const col = d > 0.78 ? rimRgb : cavityRgb;
        blendPixelOver(cavity, width, height, x, y, col, aa * 0.98);
      }
      // Soft tongue nestled in lower oral cavity
      const dt = Math.hypot(nx / 0.76, (ny - 0.52) / 0.62);
      if (dt <= 1.06) {
        const aa = dt <= 0.85 ? 1 : clamp((1.06 - dt) / 0.21, 0, 1);
        blendPixelOver(tongue, width, height, x, y, tongueRgb, aa * 0.94);
      }
      // Crisp upper teeth strip for open smile / AIUEO 'A'/'I'
      if (Math.abs(nx) <= 0.78 && ny >= -0.92 && ny <= -0.26) {
        const aaX = Math.abs(nx) <= 0.66 ? 1 : clamp((0.78 - Math.abs(nx)) / 0.12, 0, 1);
        const aaY = ny <= -0.36 ? 1 : clamp((-0.26 - ny) / 0.10, 0, 1);
        blendPixelOver(teeth, width, height, x, y, teethRgb, aaX * aaY * 0.94);
      }
    }
  }
  return { cavity, tongue, teeth };
}

interface RoleMapping {
  role: LayerRole;
  groupCategory: Exclude<LayerGroupId, 'all'>;
  psdGroup: string;
  baseZ: number;
  depthBias: number;
  meshGrid: [number, number];
  metalness?: number;
}

/**
 * Note on coordinate handedness:
 * See-through names layers from the CHARACTER's perspective (`-r` = viewer-left, `-l` = viewer-right).
 * Our core-engine uses VIEWER perspective (`_l` = viewer-left, `_r` = viewer-right).
 * Swapping here keeps head-turn Z-order, arm pivots, eye stencils, and gaze parallax consistent.
 */
function mapSeeThroughName(rawName: string): RoleMapping {
  const n = normalizeName(rawName);
  switch (n) {
    case 'back hair':
      return { role: 'hair_back', groupCategory: 'hair', psdGroup: '01_BackHair', baseZ: 10, depthBias: 0.04, meshGrid: [36, 40] };
    case 'tail':
      return { role: 'skirt', groupCategory: 'body', psdGroup: '02_TailWings', baseZ: 12, depthBias: 0.10, meshGrid: [24, 28] };
    case 'wings':
      return { role: 'torso', groupCategory: 'body', psdGroup: '02_TailWings', baseZ: 14, depthBias: 0.14, meshGrid: [28, 28] };
    case 'handwear-r':
      return { role: 'arm_l', groupCategory: 'body', psdGroup: '03_Body', baseZ: 18, depthBias: 0.18, meshGrid: [24, 30] };
    case 'handwear-l':
      return { role: 'arm_r', groupCategory: 'body', psdGroup: '03_Body', baseZ: 20, depthBias: 0.22, meshGrid: [24, 30] };
    case 'handwear':
      return { role: 'torso', groupCategory: 'body', psdGroup: '03_Body', baseZ: 20, depthBias: 0.20, meshGrid: [28, 30] };
    case 'footwear':
      return { role: 'legs', groupCategory: 'body', psdGroup: '03_Body', baseZ: 22, depthBias: 0.26, meshGrid: [24, 24] };
    case 'legwear':
      return { role: 'legs', groupCategory: 'body', psdGroup: '03_Body', baseZ: 24, depthBias: 0.30, meshGrid: [28, 32] };
    case 'bottomwear':
      return { role: 'skirt', groupCategory: 'skirt', psdGroup: '04_Skirt', baseZ: 28, depthBias: 0.38, meshGrid: [32, 32] };
    case 'topwear':
      return { role: 'torso', groupCategory: 'body', psdGroup: '03_Body', baseZ: 32, depthBias: 0.49, meshGrid: [34, 36] };
    // Keep neck ABOVE topwear's back-collar lining so the neck stays skin-lit (never occluded into a maroon choker!)
    case 'neck':
      return { role: 'neck', groupCategory: 'body', psdGroup: '03_Body', baseZ: 34, depthBias: 0.43, meshGrid: [20, 24] };
    case 'neckwear':
      return { role: 'torso', groupCategory: 'accessories', psdGroup: '07_Accessories', baseZ: 36, depthBias: 0.52, meshGrid: [24, 24], metalness: 0.25 };
    case 'ears-r':
    case 'ears-l':
    case 'ears':
      return { role: 'head_base', groupCategory: 'face', psdGroup: '05_HeadFace', baseZ: 40, depthBias: 0.55, meshGrid: [18, 18] };
    case 'earwear':
      return { role: 'accessory', groupCategory: 'accessories', psdGroup: '07_Accessories', baseZ: 42, depthBias: 0.85, meshGrid: [18, 18], metalness: 0.72 };
    case 'face':
    case 'head':
      return { role: 'head_base', groupCategory: 'face', psdGroup: '05_HeadFace', baseZ: 44, depthBias: 0.60, meshGrid: [28, 28] };
    case 'mouth':
      return { role: 'mouth_lip', groupCategory: 'face', psdGroup: '05_HeadFace', baseZ: 51, depthBias: 0.67, meshGrid: [24, 24] };
    case 'nose':
      return { role: 'face_nose', groupCategory: 'face', psdGroup: '05_HeadFace', baseZ: 54, depthBias: 0.70, meshGrid: [18, 18] };
    case 'eyewhite-r':
      return { role: 'eye_sclera_l', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 60, depthBias: 0.73, meshGrid: [24, 24] };
    case 'irides-r':
      return { role: 'eye_iris_l', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 61, depthBias: 0.75, meshGrid: [24, 24] };
    case 'eyelash-r':
      return { role: 'eye_lash_l', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 62, depthBias: 0.77, meshGrid: [24, 24] };
    case 'eyewhite-l':
      return { role: 'eye_sclera_r', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 64, depthBias: 0.73, meshGrid: [24, 24] };
    case 'irides-l':
      return { role: 'eye_iris_r', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 65, depthBias: 0.75, meshGrid: [24, 24] };
    case 'eyelash-l':
      return { role: 'eye_lash_r', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 66, depthBias: 0.77, meshGrid: [24, 24] };
    case 'eyebrow-r':
      return { role: 'brow_l', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 70, depthBias: 0.81, meshGrid: [20, 20] };
    case 'eyebrow-l':
      return { role: 'brow_r', groupCategory: 'face', psdGroup: '06_Eyes', baseZ: 71, depthBias: 0.81, meshGrid: [20, 20] };
    case 'eyewear':
      return { role: 'accessory', groupCategory: 'accessories', psdGroup: '07_Accessories', baseZ: 74, depthBias: 0.84, meshGrid: [20, 20], metalness: 0.45 };
    case 'front hair':
      return { role: 'bangs', groupCategory: 'hair', psdGroup: '08_FrontHair', baseZ: 80, depthBias: 0.90, meshGrid: [34, 34] };
    case 'headwear':
      return { role: 'accessory', groupCategory: 'accessories', psdGroup: '07_Accessories', baseZ: 84, depthBias: 0.94, meshGrid: [24, 24], metalness: 0.35 };
    default:
      return { role: 'accessory', groupCategory: 'accessories', psdGroup: '07_Accessories', baseZ: 88, depthBias: 0.96, meshGrid: [24, 24] };
  }
}

export function buildSeeThroughBundle(
  rawLayers: SeeThroughDecodedLayer[],
  width: number,
  height: number,
  characterName = 'See-through 精拆角色'
): { bundle: AvatarBundle; landmarks: PortraitLandmarks } {
  const nonEmpty = rawLayers
    .map((l) => ({
      raw: l,
      norm: normalizeName(l.name),
      box: computeAlphaBBox(l.rgba, width, height, 10),
    }))
    .filter((item): item is { raw: SeeThroughDecodedLayer; norm: string; box: LayerBBox } => item.box !== null);

  if (nonEmpty.length === 0) {
    throw new Error('See-through 未返回任何有效非空图层。');
  }

  const byNorm = new Map(nonEmpty.map((it) => [it.norm, it]));
  const faceItem = byNorm.get('face') ?? byNorm.get('head');
  const frontHairItem = byNorm.get('front hair');
  const backHairItem = byNorm.get('back hair');
  const eyeLeftItem = byNorm.get('eyewhite-r') ?? byNorm.get('irides-r') ?? byNorm.get('eyelash-r');
  const eyeRightItem = byNorm.get('eyewhite-l') ?? byNorm.get('irides-l') ?? byNorm.get('eyelash-l');
  const mouthItem = byNorm.get('mouth');
  const topwearItem = byNorm.get('topwear');
  const bottomwearItem = byNorm.get('bottomwear');
  const neckItem = byNorm.get('neck');
  const armLeftItem = byNorm.get('handwear-r'); // viewer-left
  const armRightItem = byNorm.get('handwear-l'); // viewer-right

  const cx = faceItem?.box.cx ?? 0.5;
  const crownY = Math.min(frontHairItem?.box.y0 ?? 0.05, backHairItem?.box.y0 ?? 0.05, faceItem?.box.y0 ?? 0.08);
  const chinY = faceItem?.box.y1 ?? 0.30;
  const headHalfWidth = clamp((faceItem?.box.w ?? 0.14) * 0.54, 0.06, 0.22);
  const eyeYFallback = lerp(faceItem?.box.y0 ?? crownY, chinY, 0.48);
  const eyeL: [number, number] = eyeLeftItem
    ? [eyeLeftItem.box.cx, eyeLeftItem.box.cy]
    : [cx - headHalfWidth * 0.48, eyeYFallback];
  const eyeR: [number, number] = eyeRightItem
    ? [eyeRightItem.box.cx, eyeRightItem.box.cy]
    : [cx + headHalfWidth * 0.48, eyeYFallback];
  const eyeMidY = (eyeL[1] + eyeR[1]) * 0.5;
  const mouthPt: [number, number] = mouthItem
    ? [mouthItem.box.cx, mouthItem.box.cy]
    : [cx, lerp(eyeMidY, chinY, 0.66)];
  const waistY = bottomwearItem
    ? clamp(bottomwearItem.box.y0 + bottomwearItem.box.h * 0.04, chinY + 0.14, 0.80)
    : topwearItem
      ? clamp(lerp(topwearItem.box.y0, topwearItem.box.y1, 0.58), chinY + 0.14, 0.78)
      : 0.60;

  const landmarks: PortraitLandmarks = {
    crownY,
    eyeL,
    eyeR,
    mouth: mouthPt,
    chinY,
    waistY,
    headHalfWidth,
  };

  // Build exact AnatomicalRig derived straight from See-through layer alpha bboxes
  const baseRig = buildRigFromAnatomy({
    crownY,
    chinY,
    waistY,
    headHalfWidth,
    cx,
    eyeY: eyeMidY,
    eyeL,
    eyeR,
    mouth: mouthPt,
  });
  const collarY = neckItem ? clamp(neckItem.box.y1 - 0.015, chinY + 0.02, waistY - 0.08) : chinY + 0.045;
  const rig: AnatomicalRig = {
    ...baseRig,
    spine: {
      pelvis: [cx, Math.min(0.95, bottomwearItem ? bottomwearItem.box.y1 - 0.02 : waistY + 0.16)],
      waist: [cx, waistY],
      chest: [cx, lerp(collarY, waistY, 0.46)],
      collar: [cx, collarY],
    },
    head: {
      ...baseRig.head,
      neckTop: [cx, Math.max(chinY - 0.006, neckItem?.box.y0 ?? chinY - 0.004)],
      chin: [cx, chinY],
      skullCenter: [cx, eyeMidY],
      crown: [cx, crownY + 0.02],
      headHalfWidth,
      eyeL,
      eyeR,
      mouth: mouthPt,
    },
    arms: {
      left: armLeftItem
        ? {
            shoulder: [lerp(armLeftItem.box.x0, armLeftItem.box.x1, 0.78), armLeftItem.box.y0 + armLeftItem.box.h * 0.05],
            elbow: [lerp(armLeftItem.box.x0, armLeftItem.box.x1, 0.56), lerp(armLeftItem.box.y0, armLeftItem.box.y1, 0.40)],
            wrist: [lerp(armLeftItem.box.x0, armLeftItem.box.x1, 0.36), lerp(armLeftItem.box.y0, armLeftItem.box.y1, 0.74)],
            hand: [lerp(armLeftItem.box.x0, armLeftItem.box.x1, 0.24), armLeftItem.box.y1 - 0.01],
          }
        : baseRig.arms.left,
      right: armRightItem
        ? {
            shoulder: [lerp(armRightItem.box.x0, armRightItem.box.x1, 0.22), armRightItem.box.y0 + armRightItem.box.h * 0.05],
            elbow: [lerp(armRightItem.box.x0, armRightItem.box.x1, 0.44), lerp(armRightItem.box.y0, armRightItem.box.y1, 0.40)],
            wrist: [lerp(armRightItem.box.x0, armRightItem.box.x1, 0.64), lerp(armRightItem.box.y0, armRightItem.box.y1, 0.74)],
            hand: [lerp(armRightItem.box.x0, armRightItem.box.x1, 0.76), armRightItem.box.y1 - 0.01],
          }
        : baseRig.arms.right,
    },
  };

  // Physics chains grounded strictly in real See-through layer bboxes
  const physicsChains: PhysicsChainSpec[] = [];
  if (backHairItem) {
    physicsChains.push({
      id: 'st_chain_back_hair',
      label: '后发长发摆',
      anchor: [backHairItem.box.cx, Math.max(crownY + 0.05, chinY - 0.02)],
      tip: [backHairItem.box.cx, backHairItem.box.y1],
      nodes: 5,
      gravityScale: 1.0,
      windScale: 1.15,
      spinScale: 1.25,
      category: 'hair',
    });
  }
  if (frontHairItem) {
    physicsChains.push({
      id: 'st_chain_bangs',
      label: '前刘海发丝',
      anchor: [frontHairItem.box.cx, frontHairItem.box.y0 + 0.02],
      tip: [frontHairItem.box.cx, frontHairItem.box.y1],
      nodes: 4,
      gravityScale: 0.45,
      windScale: 0.72,
      spinScale: 0.55,
      category: 'hair',
    });
  }
  const skirtRef = bottomwearItem ?? topwearItem;
  if (skirtRef) {
    const hemY = bottomwearItem ? bottomwearItem.box.y1 : topwearItem!.box.y1;
    const xL = bottomwearItem ? lerp(bottomwearItem.box.x0, bottomwearItem.box.x1, 0.22) : cx - headHalfWidth * 1.4;
    const xR = bottomwearItem ? lerp(bottomwearItem.box.x0, bottomwearItem.box.x1, 0.78) : cx + headHalfWidth * 1.4;
    physicsChains.push(
      {
        id: 'ai_chain_skirt_l',
        label: '左侧裙摆',
        anchor: [xL, waistY],
        tip: [xL - 0.02, hemY],
        nodes: 4,
        gravityScale: 0.85,
        windScale: 1.05,
        spinScale: 1.35,
        category: 'skirt',
      },
      {
        id: 'ai_chain_skirt_c',
        label: '中央裙摆',
        anchor: [cx, waistY],
        tip: [cx, hemY],
        nodes: 4,
        gravityScale: 0.80,
        windScale: 0.92,
        spinScale: 1.22,
        category: 'skirt',
      },
      {
        id: 'ai_chain_skirt_r',
        label: '右侧裙摆',
        anchor: [xR, waistY],
        tip: [xR + 0.02, hemY],
        nodes: 4,
        gravityScale: 0.85,
        windScale: 1.05,
        spinScale: 1.35,
        category: 'skirt',
      }
    );
  }
  const earwearItem = byNorm.get('earwear');
  if (earwearItem) {
    physicsChains.push({
      id: 'st_chain_earwear',
      label: '耳坠摇摆',
      anchor: [earwearItem.box.cx, earwearItem.box.y0],
      tip: [earwearItem.box.cx, earwearItem.box.y1],
      nodes: 3,
      gravityScale: 0.95,
      windScale: 0.80,
      spinScale: 1.10,
      category: 'accessory',
    });
  }

  // Ensure stable unique Z-order while keeping stencil pairs strictly contiguous
  const anatomy = { crownY, chinY, waistY, headHalfWidth };
  const layers: AvatarLayerSpec[] = [];
  const usedIds = new Set<string>();
  const uniqueId = (base: string): string => {
    let id = base;
    let k = 2;
    while (usedIds.has(id)) {
      id = `${base}_${k++}`;
    }
    usedIds.add(id);
    return id;
  };

  const scleraIdL = byNorm.has('eyewhite-r') ? 'st_eyewhite_r' : undefined;
  const scleraIdR = byNorm.has('eyewhite-l') ? 'st_eyewhite_l' : undefined;
  const lashRgbL = byNorm.get('eyelash-r')
    ? sampleDominantDarkRgb(byNorm.get('eyelash-r')!.raw.rgba, width, height, [44, 24, 28])
    : [44, 24, 28] as [number, number, number];
  const lashRgbR = byNorm.get('eyelash-l')
    ? sampleDominantDarkRgb(byNorm.get('eyelash-l')!.raw.rgba, width, height, lashRgbL)
    : lashRgbL;
  const skinRgb = faceItem
    ? sampleAverageRgb(faceItem.raw.rgba, width, height, [242, 214, 198])
    : [242, 214, 198] as [number, number, number];
  const lipRgb = mouthItem
    ? sampleAverageRgb(mouthItem.raw.rgba, width, height, [178, 86, 92])
    : [178, 86, 92] as [number, number, number];

  const usedZ = new Set<number>();
  const claimZ = (preferred: number): number => {
    let z = preferred;
    while (usedZ.has(z)) z += 0.1;
    usedZ.add(z);
    return Number(z.toFixed(2));
  };

  for (const item of nonEmpty) {
    const map = mapSeeThroughName(item.norm);
    const id = uniqueId(item.raw.id || `st_${item.norm.replace(/[^a-z0-9]+/g, '_')}`);

    let clipTo: string | undefined;
    if (map.role === 'eye_iris_l' && scleraIdL) clipTo = scleraIdL;
    else if (map.role === 'eye_iris_r' && scleraIdR) clipTo = scleraIdR;

    let physicsChainId: string | undefined;
    if (item.norm === 'back hair' && backHairItem) physicsChainId = 'st_chain_back_hair';
    else if (item.norm === 'front hair' && frontHairItem) physicsChainId = 'st_chain_bangs';
    else if (item.norm === 'bottomwear' && skirtRef) physicsChainId = 'ai_chain_skirt_c';
    else if (item.norm === 'earwear' && earwearItem) physicsChainId = 'st_chain_earwear';

    const pivot: [number, number] =
      map.role === 'eye_sclera_l' || map.role === 'eye_iris_l' || map.role === 'eye_lash_l' || map.role === 'brow_l'
        ? eyeL
        : map.role === 'eye_sclera_r' || map.role === 'eye_iris_r' || map.role === 'eye_lash_r' || map.role === 'brow_r'
          ? eyeR
          : map.role === 'mouth_lip'
            ? mouthPt
            : map.role === 'arm_l'
              ? rig.arms.left.shoulder
              : map.role === 'arm_r'
                ? rig.arms.right.shoulder
                : map.role === 'skirt'
                  ? [cx, waistY]
                  : map.role === 'hair_back' || map.role === 'bangs' || map.role === 'head_base' || map.role === 'face_nose'
                    ? [cx, eyeMidY]
                    : [item.box.cx, item.box.cy];

    const featureCenter: [number, number] | undefined =
      map.role.startsWith('eye_') || map.role.startsWith('brow_') || map.role === 'mouth_lip'
        ? [item.box.cx, item.box.cy]
        : undefined;

    // Synthesize mouth cavity/tongue/teeth right BEFORE mouth_lip so stencil runs stay contiguous
    if (item.norm === 'mouth') {
      const mLayers = synthesizeMouthLayers(width, height, item.box, lipRgb);
      const cavId = uniqueId('st_mouth_cavity');
      layers.push({
        id: cavId,
        name: 'Mouth_Cavity_口腔内腔',
        psdGroup: '05_HeadFace',
        groupCategory: 'face',
        role: 'mouth_cavity',
        zOrder: claimZ(48),
        depthBias: 0.60,
        pivot: mouthPt,
        featureCenter: [item.box.cx, item.box.cy],
        meshGrid: [24, 24],
        anatomy,
        rgba: mLayers.cavity,
      });
      layers.push({
        id: uniqueId('st_mouth_tongue'),
        name: 'Mouth_Tongue_舌头',
        psdGroup: '05_HeadFace',
        groupCategory: 'face',
        role: 'mouth_tongue',
        zOrder: claimZ(49),
        depthBias: 0.605,
        pivot: mouthPt,
        featureCenter: [item.box.cx, item.box.cy],
        meshGrid: [24, 24],
        clipTo: cavId,
        anatomy,
        rgba: mLayers.tongue,
      });
      layers.push({
        id: uniqueId('st_mouth_teeth'),
        name: 'Mouth_Teeth_上齿',
        psdGroup: '05_HeadFace',
        groupCategory: 'face',
        role: 'mouth_teeth',
        zOrder: claimZ(50),
        depthBias: 0.61,
        pivot: mouthPt,
        featureCenter: [item.box.cx, item.box.cy],
        meshGrid: [24, 24],
        clipTo: cavId,
        anatomy,
        rgba: mLayers.teeth,
      });
    }

    layers.push({
      id,
      name: `ST_${item.raw.name}`,
      psdGroup: map.psdGroup,
      groupCategory: map.groupCategory,
      role: map.role,
      zOrder: claimZ(map.baseZ),
      // Use evenly distributed semantic depthBias for crisp Z-explode separation (native depth medians bunch body parts tightly)
      depthBias: map.depthBias,
      pivot,
      featureCenter,
      meshGrid: map.meshGrid,
      clipTo,
      physicsChainId,
      metalness: map.metalness,
      anatomy,
      rgba: item.raw.rgba,
    });
  }

  // Always synthesize crisp closed eyelids matched to each eye bbox (satisfies blink & QA G10!)
  const closedLeftBox = byNorm.get('eyelash-r')?.box ?? eyeLeftItem?.box;
  const closedRightBox = byNorm.get('eyelash-l')?.box ?? eyeRightItem?.box;
  if (closedLeftBox) {
    layers.push({
      id: uniqueId('st_eye_lid_closed_l'),
      name: 'Eye_LidClosed_L_闭眼弧线',
      psdGroup: '06_Eyes',
      groupCategory: 'face',
      role: 'eye_lid_closed_l',
      zOrder: claimZ(63),
      depthBias: 0.695,
      pivot: eyeL,
      featureCenter: [closedLeftBox.cx, closedLeftBox.cy],
      meshGrid: [20, 20],
      anatomy,
      rgba: synthesizeClosedEyelid(width, height, closedLeftBox, lashRgbL, skinRgb, true),
    });
  }
  if (closedRightBox) {
    layers.push({
      id: uniqueId('st_eye_lid_closed_r'),
      name: 'Eye_LidClosed_R_闭眼弧线',
      psdGroup: '06_Eyes',
      groupCategory: 'face',
      role: 'eye_lid_closed_r',
      zOrder: claimZ(67),
      depthBias: 0.695,
      pivot: eyeR,
      featureCenter: [closedRightBox.cx, closedRightBox.cy],
      meshGrid: [20, 20],
      anatomy,
      rgba: synthesizeClosedEyelid(width, height, closedRightBox, lashRgbR, skinRgb, false),
    });
  }

  // Guarantee exact canonical stencil IDs even if layer order differed
  for (const l of layers) {
    if (l.role === 'eye_iris_l') {
      const sc = layers.find((x) => x.role === 'eye_sclera_l');
      if (sc) l.clipTo = sc.id;
    } else if (l.role === 'eye_iris_r') {
      const sc = layers.find((x) => x.role === 'eye_sclera_r');
      if (sc) l.clipTo = sc.id;
    }
  }

  layers.sort((a, b) => a.zOrder - b.zOrder);

  const bundle: AvatarBundle = {
    id: `seethrough_${Date.now().toString(36)}`,
    name: characterName,
    subtitle: `See-through 精拆 · ${nonEmpty.length} 原始语义层 + 闭眼/口腔驱动`,
    origin: 'ai-generated',
    width,
    height,
    layers,
    physicsChains,
    rig,
  };

  return { bundle, landmarks };
}
