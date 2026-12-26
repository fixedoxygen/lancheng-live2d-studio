import type { AvatarBundle, AvatarLayerSpec } from './types.ts';

export type ExpressionKey =
  | 'starEyes'
  | 'heartEyes'
  | 'heavyBlush'
  | 'sweatDrop'
  | 'gloomShadow';

export const EXPRESSION_META: Array<{ key: ExpressionKey; label: string; emoji: string }> = [
  { key: 'starEyes', label: '星星眼', emoji: '✦' },
  { key: 'heartEyes', label: '爱心眼', emoji: '♥' },
  { key: 'heavyBlush', label: '害羞红晕', emoji: '///' },
  { key: 'sweatDrop', label: '尴尬汗滴', emoji: '💧' },
  { key: 'gloomShadow', label: '黑化阴影', emoji: '|||' },
];

function drawFourPointStar(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  rgb: [number, number, number],
  alphaMax: number
): void {
  const pad = Math.ceil(outerR * 1.35);
  const x0 = Math.max(0, Math.floor(cx - pad));
  const x1 = Math.min(w - 1, Math.ceil(cx + pad));
  const y0 = Math.max(0, Math.floor(cy - pad));
  const y1 = Math.min(h - 1, Math.ceil(cy + pad));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = Math.abs(x - cx);
      const dy = Math.abs(y - cy);
      // Smooth concave 4-point star field
      const r = Math.hypot(dx, dy);
      const softHalo = Math.max(0, 1 - r / (outerR * 1.15));
      const spikeX = Math.max(0, 1 - (dx / outerR) - Math.pow(dy / innerR, 0.85));
      const spikeY = Math.max(0, 1 - (dy / outerR) - Math.pow(dx / innerR, 0.85));
      const star = Math.min(1, Math.max(spikeX, spikeY) * 2.2);
      const a = Math.min(1, star * 0.96 + softHalo * softHalo * 0.35) * alphaMax;
      if (a <= 0.01) continue;
      const i = (y * w + x) * 4;
      const srcA = buf[i + 3] / 255;
      const outA = a + srcA * (1 - a);
      if (outA > 1e-4) {
        buf[i] = Math.round((rgb[0] * a + buf[i] * srcA * (1 - a)) / outA);
        buf[i + 1] = Math.round((rgb[1] * a + buf[i + 1] * srcA * (1 - a)) / outA);
        buf[i + 2] = Math.round((rgb[2] * a + buf[i + 2] * srcA * (1 - a)) / outA);
        buf[i + 3] = Math.round(outA * 255);
      }
    }
  }
}

function drawHeart(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  size: number
): void {
  const pad = Math.ceil(size * 1.5);
  const x0 = Math.max(0, Math.floor(cx - pad));
  const x1 = Math.min(w - 1, Math.ceil(cx + pad));
  const y0 = Math.max(0, Math.floor(cy - pad));
  const y1 = Math.min(h - 1, Math.ceil(cy + pad));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      // Normalized heart implicit curve (upright)
      const nx = (x - cx) / size;
      const ny = -(y - cy) / size + 0.14;
      const u = nx * nx + ny * ny - 1;
      const val = u * u * u - nx * nx * ny * ny * ny;
      if (val > 0.08) continue;
      const aa = val <= -0.02 ? 1 : Math.max(0, (0.08 - val) / 0.10);
      const isBorder = val > -0.14;
      const grad = Math.max(0, Math.min(1, 0.5 - ny * 0.45));
      const spec = Math.hypot(nx + 0.36, ny - 0.38) < 0.22 ? 1 : 0;
      const r = isBorder ? 175 : spec ? 255 : Math.round(255 - grad * 10);
      const g = isBorder ? 42 : spec ? 235 : Math.round(92 + (1 - grad) * 68);
      const b = isBorder ? 96 : spec ? 245 : Math.round(148 + (1 - grad) * 48);
      const i = (y * w + x) * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = Math.round(aa * 235);
    }
  }
}

function drawHeavyBlush(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  eyeL: [number, number],
  eyeR: [number, number],
  hw: number
): void {
  const rx = hw * 0.25 * w;
  const ry = hw * 0.115 * h;
  const offY = hw * 0.23 * h;
  for (const [ex, ey] of [eyeL, eyeR]) {
    const cx = ex * w;
    const cy = ey * h + offY;
    const x0 = Math.max(0, Math.floor(cx - rx * 1.2));
    const x1 = Math.min(w - 1, Math.ceil(cx + rx * 1.2));
    const y0 = Math.max(0, Math.floor(cy - ry * 1.2));
    const y1 = Math.min(h - 1, Math.ceil(cy + ry * 1.2));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (d >= 1.1) continue;
        const soft = Math.pow(Math.max(0, 1 - d / 1.1), 1.6) * 0.56;
        // Delicate anime slanted blush hash lines (///)
        const lx = (x - cx) / rx;
        const ly = (y - cy) / ry;
        let hatch = 0;
        if (Math.abs(lx) < 0.65 && Math.abs(ly) < 0.52) {
          const band = Math.sin((lx + ly * 0.72) * 16.5);
          if (band > 0.78) hatch = (band - 0.78) / 0.22 * 0.42;
        }
        const a = Math.min(0.86, soft + hatch);
        const i = (y * w + x) * 4;
        buf[i] = 255;
        buf[i + 1] = Math.round(112 - hatch * 35);
        buf[i + 2] = Math.round(138 - hatch * 25);
        buf[i + 3] = Math.round(Math.max(buf[i + 3], a * 255));
      }
    }
  }
}

function drawSweatDrop(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  rad: number
): void {
  const x0 = Math.max(0, Math.floor(cx - rad * 1.6));
  const x1 = Math.min(w - 1, Math.ceil(cx + rad * 1.6));
  const y0 = Math.max(0, Math.floor(cy - rad * 2.4));
  const y1 = Math.min(h - 1, Math.ceil(cy + rad * 1.6));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const nx = (x - cx) / rad;
      const ny = (y - cy) / rad;
      // Teardrop SDF: pinched top (ny = -1.65), round bottom (ny = 0)
      const pinch = Math.max(0.28, 1 + ny * 0.42);
      const d = ny < 0 ? Math.hypot(nx / pinch, (ny + 0.1) / 1.55) : Math.hypot(nx, ny);
      if (d > 1.08) continue;
      const aa = d <= 0.96 ? 1 : Math.max(0, (1.08 - d) / 0.12);
      const isOutline = d > 0.84;
      const spec = Math.hypot(nx + 0.28, ny + 0.15) < 0.25 ? 1 : 0;
      const i = (y * w + x) * 4;
      buf[i] = isOutline ? 64 : spec ? 255 : 158;
      buf[i + 1] = isOutline ? 102 : spec ? 255 : 226;
      buf[i + 2] = isOutline ? 164 : spec ? 255 : 255;
      buf[i + 3] = Math.round(aa * 238);
    }
  }
}

function drawGloomShadow(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  crownY: number,
  eyeY: number,
  chinY: number,
  skullX: number,
  hw: number
): void {
  const yTop = Math.max(0, Math.floor((crownY + 0.01) * h));
  const yBot = Math.min(h - 1, Math.ceil((chinY + 0.005) * h));
  const xL = Math.max(0, Math.floor((skullX - hw * 1.1) * w));
  const xR = Math.min(w - 1, Math.ceil((skullX + hw * 1.1) * w));
  for (let y = yTop; y <= yBot; y++) {
    const ny = y / h;
    const vFade = ny < eyeY ? 1 : Math.max(0, 1 - (ny - eyeY) / Math.max(0.02, chinY - eyeY));
    for (let x = xL; x <= xR; x++) {
      const nx = x / w;
      const dx = Math.abs(nx - skullX) / (hw * 1.02);
      if (dx >= 1) continue;
      const hFade = Math.max(0, 1 - Math.pow(dx, 2.2));
      const stripe = Math.pow(Math.abs(Math.sin((nx - skullX) * 140)), 6);
      const a = vFade * hFade * (0.48 + stripe * 0.24);
      if (a <= 0.01) continue;
      const i = (y * w + x) * 4;
      buf[i] = 48;
      buf[i + 1] = 42;
      buf[i + 2] = 88;
      buf[i + 3] = Math.round(Math.min(0.82, a) * 255);
    }
  }
}

/**
 * Synthesize lightweight procedural Blend Shape expression overlay layers for any
 * AvatarBundle (works cleanly on「岚澄」, procedural OC, and arbitrary uploads alike).
 */
export function buildExpressionOverlayLayers(bundle: AvatarBundle): AvatarLayerSpec[] {
  const rigHead = bundle.rig?.head;
  if (!rigHead) return [];
  const { width: w, height: h } = bundle;
  const hw = rigHead.headHalfWidth;
  const skullX = rigHead.skullCenter[0];
  const crownY = rigHead.crown[1];
  const chinY = rigHead.chin[1];
  const eyeL = rigHead.eyeL;
  const eyeR = rigHead.eyeR;
  const eyeY = (eyeL[1] + eyeR[1]) * 0.5;
  const anatomy = { crownY, chinY, waistY: bundle.rig?.spine.waist[1] ?? 0.625, headHalfWidth: hw };

  // Build crisp full-res overlay buffers (skipped cleanly when bundle is tiny unit-test stub)
  const mkBuf = () => new Uint8ClampedArray(w * h * 4);

  const starBuf = mkBuf();
  drawFourPointStar(starBuf, w, h, eyeL[0] * w, eyeL[1] * h, hw * 0.26 * w, hw * 0.088 * w, [255, 240, 148], 0.98);
  drawFourPointStar(starBuf, w, h, eyeR[0] * w, eyeR[1] * h, hw * 0.26 * w, hw * 0.088 * w, [255, 240, 148], 0.98);
  drawFourPointStar(starBuf, w, h, (eyeL[0] + hw * 0.17) * w, (eyeL[1] - hw * 0.11) * h, hw * 0.11 * w, hw * 0.04 * w, [186, 248, 255], 0.94);
  drawFourPointStar(starBuf, w, h, (eyeR[0] + hw * 0.17) * w, (eyeR[1] - hw * 0.11) * h, hw * 0.11 * w, hw * 0.04 * w, [186, 248, 255], 0.94);

  const heartBuf = mkBuf();
  drawHeart(heartBuf, w, h, eyeL[0] * w, eyeL[1] * h, hw * 0.17 * w);
  drawHeart(heartBuf, w, h, eyeR[0] * w, eyeR[1] * h, hw * 0.17 * w);

  const blushBuf = mkBuf();
  drawHeavyBlush(blushBuf, w, h, eyeL, eyeR, hw);

  const sweatBuf = mkBuf();
  drawSweatDrop(sweatBuf, w, h, (skullX + hw * 0.72) * w, (eyeR[1] - hw * 0.28) * h, hw * 0.16 * w);

  const gloomBuf = mkBuf();
  drawGloomShadow(gloomBuf, w, h, crownY, eyeY, chinY, skullX, hw);

  const maxZ = Math.max(40, ...bundle.layers.map((l) => l.zOrder));
  const baseSpec = (
    id: string,
    name: string,
    role: AvatarLayerSpec['role'],
    zOffset: number,
    rgba: Uint8ClampedArray,
    blendMode: AvatarLayerSpec['blendMode'],
    featureCenter: [number, number]
  ): AvatarLayerSpec => ({
    id,
    name,
    psdGroup: '99_Expressions',
    groupCategory: 'face',
    role,
    zOrder: maxZ + zOffset,
    depthBias: 0.72,
    pivot: [skullX, eyeY],
    featureCenter,
    meshGrid: [12, 12],
    renderMode: 'live-only',
    blendMode,
    anatomy,
    rgba,
  });

  return [
    baseSpec('bs_heavy_blush', 'BS_HeavyBlush_害羞红晕', 'face_blush', 1, blushBuf, 'normal', [skullX, eyeY + hw * 0.2]),
    baseSpec('bs_gloom_shadow', 'BS_GloomShadow_黑化阴影', 'face_forehead_shadow', 2, gloomBuf, 'multiply', [skullX, eyeY]),
    baseSpec('bs_star_eyes', 'BS_StarEyes_星星眼', 'accessory', 3, starBuf, 'additive', [skullX, eyeY]),
    baseSpec('bs_heart_eyes', 'BS_HeartEyes_爱心眼', 'accessory', 4, heartBuf, 'normal', [skullX, eyeY]),
    baseSpec('bs_sweat_drop', 'BS_SweatDrop_尴尬汗滴', 'accessory', 5, sweatBuf, 'normal', [skullX + hw * 0.68, eyeR[1] - hw * 0.28]),
  ];
}
