import { isSailorCreamCollar, isSailorNavyLapel } from './sailorPalette.ts';
import type { PortraitLandmarks } from './types.ts';

export function smooth01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export type RGB = [number, number, number];

/**
 * Coverage-preserving subpixel edge anti-aliasing + RGB bleed for binary/hard-cutout layers.
 * Eliminates 0->255 staircase aliasing on hair tips, jawline, sailor lapels, sleeves, skirt hem,
 * and accessories at zoomed-in inspection without blurring interior lineart or eroding thin strands.
 */
/** Fast separable 2-pass box blur on a scalar alpha mask (returns Float32Array in [0,1]). */
export function blurAlphaMask(mask: Uint8Array, w: number, h: number, radius: number): Float32Array {
  const n = w * h;
  const tmp = new Float32Array(n);
  const out = new Float32Array(n);
  const r = Math.max(1, radius);
  const inv = 1 / (r * 2 + 1);
  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = mask[row] * (r + 1);
    for (let dx = 1; dx <= r; dx++) sum += mask[row + Math.min(w - 1, dx)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv;
      sum += mask[row + Math.min(w - 1, x + r + 1)] - mask[row + Math.max(0, x - r)];
    }
  }
  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = tmp[x] * (r + 1);
    for (let dy = 1; dy <= r; dy++) sum += tmp[Math.min(h - 1, dy) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * inv;
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Multiply a soft cool slate-indigo contact AO shadow onto targetRgba from a blurred caster alpha mask. */
export function applySoftContactAO(
  targetRgba: Uint8ClampedArray,
  casterRgba: Uint8ClampedArray,
  w: number,
  h: number,
  opts: {
    dx: number;
    dy: number;
    radius: number;
    strength: number;
    tintRgb: [number, number, number];
    y0?: number;
    y1?: number;
    skipSelfOverlap?: boolean;
  }
): void {
  const y0 = Math.max(0, opts.y0 ?? 0);
  const y1 = Math.min(h - 1, opts.y1 ?? h - 1);
  const n = w * h;
  const rawMask = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const sy = y - opts.dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - opts.dx;
      if (sx < 0 || sx >= w) continue;
      rawMask[y * w + x] = casterRgba[(sy * w + sx) * 4 + 3] > 80 ? 1 : 0;
    }
  }
  const soft = blurAlphaMask(rawMask, w, h, opts.radius);
  const [tr, tg, tb] = opts.tintRgb;
  for (let y = y0; y <= y1; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const i = p * 4;
      if (targetRgba[i + 3] < 20) continue;
      if (opts.skipSelfOverlap && casterRgba[i + 3] > 180) continue;
      const occ = Math.min(1, soft[p] * 1.15);
      if (occ <= 0.01) continue;
      const k = occ * opts.strength;
      targetRgba[i] = Math.round(targetRgba[i] * (1 - k) + (targetRgba[i] * tr) / 255 * k);
      targetRgba[i + 1] = Math.round(targetRgba[i + 1] * (1 - k) + (targetRgba[i + 1] * tg) / 255 * k);
      targetRgba[i + 2] = Math.round(targetRgba[i + 2] * (1 - k) + (targetRgba[i + 2] * tb) / 255 * k);
    }
  }
}

/** Build a standalone feathered cool-slate cast shadow layer (clipped dynamically to torso stencil at runtime). */
export function buildDynamicCastShadow(
  casterRgba: Uint8ClampedArray,
  w: number,
  h: number,
  opts: {
    dx: number;
    dy: number;
    radius: number;
    maxAlpha: number;
    tintRgb: [number, number, number];
    y0: number;
    y1: number;
  }
): Uint8ClampedArray {
  const out = emptyBuf(w, h);
  const rawMask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y - opts.dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - opts.dx;
      if (sx < 0 || sx >= w) continue;
      rawMask[y * w + x] = casterRgba[(sy * w + sx) * 4 + 3] > 80 ? 1 : 0;
    }
  }
  const soft = blurAlphaMask(rawMask, w, h, opts.radius);
  const [tr, tg, tb] = opts.tintRgb;
  const y0 = Math.max(0, opts.y0);
  const y1 = Math.min(h - 1, opts.y1);
  for (let y = y0; y <= y1; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const occ = Math.min(1, soft[p] * 1.15);
      if (occ <= 0.015) continue;
      const i = p * 4;
      out[i] = tr;
      out[i + 1] = tg;
      out[i + 2] = tb;
      out[i + 3] = Math.round(occ * opts.maxAlpha * 255);
    }
  }
  return out;
}

export function applySubpixelEdgeAA(buf: Uint8ClampedArray, w: number, h: number): void {
  const n = w * h;
  const origA = new Uint8Array(n);
  for (let i = 0; i < n; i++) origA[i] = buf[i * 4 + 3];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const a0 = origA[p];
      const aL = origA[p - 1];
      const aR = origA[p + 1];
      const aU = origA[p - w];
      const aD = origA[p + w];

      // Case 1: Hard opaque contour pixel touching empty transparent space (outer convex staircase teeth)
      if (a0 >= 210 && (aL <= 12 || aR <= 12 || aU <= 12 || aD <= 12)) {
        const gaussSum =
          origA[p - w - 1] + origA[p - w] * 2 + origA[p - w + 1] +
          origA[p - 1] * 2 + a0 * 4 + origA[p + 1] * 2 +
          origA[p + w - 1] + origA[p + w] * 2 + origA[p + w + 1];
        const cov = gaussSum / 16;
        // Blend smoothly while preserving crisp thin strands (never erase thin 1px hair wisps!)
        const smoothed = Math.round(Math.max(108, Math.min(228, cov * 1.08)));
        buf[p * 4 + 3] = Math.min(a0, smoothed);
        continue;
      }

      // Case 2: Empty transparent pixel tucked inside a diagonal staircase step (concave corner notch)
      if (a0 <= 12) {
        let orthOpaque = 0;
        let rS = 0, gS = 0, bS = 0;
        const addN = (np: number) => {
          if (origA[np] >= 180) {
            orthOpaque++;
            const ni = np * 4;
            rS += buf[ni];
            gS += buf[ni + 1];
            bS += buf[ni + 2];
          }
        };
        addN(p - 1);
        addN(p + 1);
        addN(p - w);
        addN(p + w);
        if (orthOpaque >= 2) {
          const diagOpaque =
            (origA[p - w - 1] >= 180 ? 1 : 0) +
            (origA[p - w + 1] >= 180 ? 1 : 0) +
            (origA[p + w - 1] >= 180 ? 1 : 0) +
            (origA[p + w + 1] >= 180 ? 1 : 0);
          const aaAlpha = orthOpaque >= 3 ? 132 : diagOpaque >= 2 ? 96 : 68;
          const idx = p * 4;
          buf[idx] = Math.round(rS / orthOpaque);
          buf[idx + 1] = Math.round(gS / orthOpaque);
          buf[idx + 2] = Math.round(bS / orthOpaque);
          buf[idx + 3] = aaAlpha;
        }
      }
    }
  }
}

export function emptyBuf(w: number, h: number): Uint8ClampedArray {
  return new Uint8ClampedArray(w * h * 4);
}

export function samplePalettePoints(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  coords: [number, number][]
): RGB[] {
  const out: RGB[] = [];
  for (const [nx, ny] of coords) {
    const px = Math.max(0, Math.min(w - 1, Math.round(nx * w)));
    const py = Math.max(0, Math.min(h - 1, Math.round(ny * h)));
    const i = (py * w + px) * 4;
    if (rgba[i + 3] > 180) {
      out.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
    }
  }
  return out;
}

export function minColorDist(r: number, g: number, b: number, palette: RGB[]): number {
  if (palette.length === 0) return 999;
  let best = 999;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const d = Math.hypot(r - p[0], g - p[1], b - p[2]);
    if (d < best) best = d;
  }
  return best;
}

export function sampleRingColor(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  cxPx: number,
  cyPx: number,
  fallback: RGB
): RGB {
  let r = 0;
  let g = 0;
  let b = 0;
  let cnt = 0;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const x = Math.max(0, Math.min(w - 1, Math.round(cxPx + dx)));
      const y = Math.max(0, Math.min(h - 1, Math.round(cyPx + dy)));
      const idx = (y * w + x) * 4;
      if (rgba[idx + 3] > 200) {
        r += rgba[idx];
        g += rgba[idx + 1];
        b += rgba[idx + 2];
        cnt++;
      }
    }
  }
  return cnt > 0 ? [Math.round(r / cnt), Math.round(g / cnt), Math.round(b / cnt)] : fallback;
}

export function isWarmSkinRgb(r: number, g: number, b: number): boolean {
  return r >= 185 && g >= 125 && r - b >= 14 && r >= g;
}

export function sampleSkinRingColor(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  cxPx: number,
  cyPx: number,
  fallback: RGB
): RGB {
  let r = 0;
  let g = 0;
  let b = 0;
  let cnt = 0;
  for (let dy = -6; dy <= 6; dy += 2) {
    for (let dx = -6; dx <= 6; dx += 2) {
      const x = Math.max(0, Math.min(w - 1, Math.round(cxPx + dx)));
      const y = Math.max(0, Math.min(h - 1, Math.round(cyPx + dy)));
      const idx = (y * w + x) * 4;
      if (rgba[idx + 3] > 200 && isWarmSkinRgb(rgba[idx], rgba[idx + 1], rgba[idx + 2])) {
        r += rgba[idx];
        g += rgba[idx + 1];
        b += rgba[idx + 2];
        cnt++;
      }
    }
  }
  return cnt > 0 ? [Math.round(r / cnt), Math.round(g / cnt), Math.round(b / cnt)] : fallback;
}

export function inpaintEllipseDirectional(
  buf: Uint8ClampedArray,
  src: Uint8ClampedArray,
  w: number,
  h: number,
  cxNorm: number,
  cyNorm: number,
  rxNorm: number,
  ryNorm: number,
  fallbackSkin: RGB
): void {
  const cx = cxNorm * w;
  const cy = cyNorm * h;
  const rx = Math.max(4, rxNorm * w);
  const ry = Math.max(4, ryNorm * h);

  const botRgb = sampleSkinRingColor(src, w, h, cx, cy + ry * 1.24, fallbackSkin);
  const leftRgb = sampleSkinRingColor(src, w, h, cx - rx * 1.24, cy + ry * 0.15, botRgb);
  const rightRgb = sampleSkinRingColor(src, w, h, cx + rx * 1.24, cy + ry * 0.15, botRgb);
  const topRgb = sampleSkinRingColor(src, w, h, cx, cy - ry * 1.24, fallbackSkin);
  const smoothTopRgb: RGB = [
    Math.round(topRgb[0] * 0.55 + fallbackSkin[0] * 0.45),
    Math.round(topRgb[1] * 0.55 + fallbackSkin[1] * 0.45),
    Math.round(topRgb[2] * 0.55 + fallbackSkin[2] * 0.45),
  ];

  const x0 = Math.max(0, Math.floor(cx - rx));
  const x1 = Math.min(w - 1, Math.ceil(cx + rx));
  const y0 = Math.max(0, Math.floor(cy - ry));
  const y1 = Math.min(h - 1, Math.ceil(cy + ry));

  for (let y = y0; y <= y1; y++) {
    const ty = Math.max(0, Math.min(1, ((y - cy) / ry + 1) * 0.5));
    for (let x = x0; x <= x1; x++) {
      const tx = Math.max(0, Math.min(1, ((x - cx) / rx + 1) * 0.5));
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
      if (d > 1) continue;

      const idx = (y * w + x) * 4;
      if (buf[idx + 3] < 20) continue;

      const interpR = (smoothTopRgb[0] * (1 - ty) + botRgb[0] * ty + leftRgb[0] * (1 - tx) + rightRgb[0] * tx) * 0.5;
      const interpG = (smoothTopRgb[1] * (1 - ty) + botRgb[1] * ty + leftRgb[1] * (1 - tx) + rightRgb[1] * tx) * 0.5;
      const interpB = (smoothTopRgb[2] * (1 - ty) + botRgb[2] * ty + leftRgb[2] * (1 - tx) + rightRgb[2] * tx) * 0.5;

      const blend = d < 0.88 ? 1 : 1 - smooth01(0.88, 1.0, d);
      buf[idx] = Math.round(buf[idx] * (1 - blend) + interpR * blend);
      buf[idx + 1] = Math.round(buf[idx + 1] * (1 - blend) + interpG * blend);
      buf[idx + 2] = Math.round(buf[idx + 2] * (1 - blend) + interpB * blend);
    }
  }
}

/**
 * Dilate `buf` pixels STRICTLY into pixels covered by `occluderMask` so hidden joints
 * (e.g. forehead behind bangs, top cuff behind cap-sleeve) never show seam gaps while
 * keeping outer silhouettes razor-sharp against background.
 */
export function dilateIntoOccludedMask(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  radiusPx: number,
  occluderBuf: Uint8ClampedArray,
  yMin = 0,
  yMax = h - 1,
  shadeFactor = 1.0
): void {
  const src = new Uint8ClampedArray(buf);
  const y0 = Math.max(1, yMin);
  const y1 = Math.min(h - 2, yMax);
  for (let y = y0; y <= y1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      if (src[idx + 3] > 200 || occluderBuf[idx + 3] < 60) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      let bestDist2 = radiusPx * radiusPx + 1;
      for (let dy = -radiusPx; dy <= radiusPx; dy += 2) {
        const sy = y + dy;
        if (sy < 0 || sy >= h) continue;
        for (let dx = -radiusPx; dx <= radiusPx; dx += 2) {
          const sx = x + dx;
          if (sx < 0 || sx >= w) continue;
          const si = (sy * w + sx) * 4;
          if (src[si + 3] > 210) {
            const d2 = dx * dx + dy * dy;
            if (d2 < bestDist2) {
              bestDist2 = d2;
              r = src[si];
              g = src[si + 1];
              b = src[si + 2];
            }
          }
        }
      }
      if (bestDist2 <= radiusPx * radiusPx) {
        buf[idx] = Math.round(r * shadeFactor);
        buf[idx + 1] = Math.round(g * shadeFactor);
        buf[idx + 2] = Math.round(b * shadeFactor);
        buf[idx + 3] = Math.max(src[idx + 3], 255);
      }
    }
  }
}

/**
 * Semantically separate a single anime eye into 5 layers with zero gap between sclera and lashes:
 * - eye_sclera (almond-shaped opaque white + upper lid shadow, extends 2px beneath upper lash!)
 * - eye_iris (colored iris + dark pupil + amodal top extension behind upper lash, hardware-clipped)
 * - eye_highlight (corneal specular sparkles inside iris, hardware-clipped)
 * - eye_lash (upper lash arch + wing + crease + lower rim anchored cleanly on socket)
 * - eye_lid_closed (crisp smiling closed lash curve ⌒ + warm crease)
 */
/**
 * Extend nearest opaque RGB values outward into transparent gutters (alpha == 0)
 * inside the active bounding box so bilinear GPU texture sampling produces zero dark edge fringes.
 */
export function dilateTransparentRgb(rgba: Uint8ClampedArray, w: number, h: number, passes = 3): void {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return;

  const pad = passes + 1;
  const x0 = Math.max(0, minX - pad);
  const x1 = Math.min(w - 1, maxX + pad);
  const y0 = Math.max(0, minY - pad);
  const y1 = Math.min(h - 1, maxY + pad);

  let valid = new Uint8Array(w * h);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const p = y * w + x;
      if (rgba[p * 4 + 3] > 12) valid[p] = 1;
    }
  }

  for (let pass = 0; pass < passes; pass++) {
    const nextValid = new Uint8Array(valid);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = y * w + x;
        if (valid[p]) continue;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < x0 || nx > x1) continue;
            const np = ny * w + nx;
            if (valid[np]) {
              const ni = np * 4;
              rSum += rgba[ni];
              gSum += rgba[ni + 1];
              bSum += rgba[ni + 2];
              cnt++;
            }
          }
        }
        if (cnt > 0) {
          const idx = p * 4;
          rgba[idx] = Math.round(rSum / cnt);
          rgba[idx + 1] = Math.round(gSum / cnt);
          rgba[idx + 2] = Math.round(bSum / cnt);
          nextValid[p] = 1;
        }
      }
    }
    valid = nextValid;
  }
}

/**
 * Remove tiny isolated island components (or strands starting entirely below an anchor height)
 * so stray concept-art hair outlines / cloth specks never float alongside detached articulated limbs.
 */
export function removeSmallIslands(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  minPixelsRef: number,
  maxStartY?: number
): void {
  const n = w * h;
  const minPixels = Math.max(12, Math.round((minPixelsRef * n) / (864 * 1152)));
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);

  for (let start = 0; start < n; start++) {
    if (visited[start] || rgba[start * 4 + 3] <= 12) continue;
    let head = 0;
    let tail = 0;
    let minY = h;
    queue[tail++] = start;
    visited[start] = 1;

    while (head < tail) {
      const p = queue[head++];
      const x = p % w;
      const y = (p - x) / w;
      if (y < minY) minY = y;

      const neighbors = [p - 1, p + 1, p - w, p + w];
      for (const np of neighbors) {
        if (np < 0 || np >= n || visited[np] || rgba[np * 4 + 3] <= 12) continue;
        const nx = np % w;
        if (Math.abs(nx - x) > 1) continue;
        visited[np] = 1;
        queue[tail++] = np;
      }
    }

    const tooLow = maxStartY !== undefined && minY > maxStartY;
    if (tail < minPixels || tooLow) {
      for (let i = 0; i < tail; i++) {
        rgba[queue[i] * 4 + 3] = 0;
      }
    }
  }
}

/**
 * Seal narrow internal transparent pockets inside hair strands (when adjacent dark ink & bright interior were split)
 * by bridging between left/right and top/bottom opaque hair pixels within maxGap px.
 */
export function closeTinyInteriorHoles(rgba: Uint8ClampedArray, w: number, h: number, maxGap = 4): void {
  const src = new Uint8ClampedArray(rgba);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      if (src[idx + 3] >= 200) continue;

      let lDist = 0;
      let rDist = 0;
      let uDist = 0;
      let dDist = 0;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let cnt = 0;

      for (let k = 1; k <= maxGap; k++) {
        if (x - k >= 0 && src[(y * w + (x - k)) * 4 + 3] >= 180) {
          lDist = k;
          const li = (y * w + (x - k)) * 4;
          rSum += src[li]; gSum += src[li + 1]; bSum += src[li + 2]; cnt++;
          break;
        }
      }
      for (let k = 1; k <= maxGap; k++) {
        if (x + k < w && src[(y * w + (x + k)) * 4 + 3] >= 180) {
          rDist = k;
          const ri = (y * w + (x + k)) * 4;
          rSum += src[ri]; gSum += src[ri + 1]; bSum += src[ri + 2]; cnt++;
          break;
        }
      }
      for (let k = 1; k <= maxGap; k++) {
        if (y - k >= 0 && src[((y - k) * w + x) * 4 + 3] >= 180) {
          uDist = k;
          const ui = ((y - k) * w + x) * 4;
          rSum += src[ui]; gSum += src[ui + 1]; bSum += src[ui + 2]; cnt++;
          break;
        }
      }
      for (let k = 1; k <= maxGap; k++) {
        if (y + k < h && src[((y + k) * w + x) * 4 + 3] >= 180) {
          dDist = k;
          const di = ((y + k) * w + x) * 4;
          rSum += src[di]; gSum += src[di + 1]; bSum += src[di + 2]; cnt++;
          break;
        }
      }

      if ((lDist > 0 && rDist > 0) || (uDist > 0 && dDist > 0)) {
        if (cnt >= 3) {
          rgba[idx] = Math.round(rSum / cnt);
          rgba[idx + 1] = Math.round(gSum / cnt);
          rgba[idx + 2] = Math.round(bSum / cnt);
          rgba[idx + 3] = 255;
        }
      }
    }
  }
}

/**
 * Remove thin protruding hair-outline filaments and stray teal wisps clinging to cloth/sleeves
 * using a fast morphological erosion -> largest-component keep -> dilation mask.
 * Preserves 100% of solid cloth interiors and their real attached ink outlines.
 */
export function stripThinHairFilaments(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  yStart: number,
  yEnd: number,
  erodeRadius = 3
): void {
  const y0 = Math.max(0, Math.floor(yStart));
  const y1 = Math.min(h - 1, Math.ceil(yEnd));
  const subH = y1 - y0 + 1;
  if (subH <= erodeRadius * 2 + 2) return;

  // Step 1: Erode binary alpha mask inside [y0..y1] to snap 1–5px thin hair-outline arcs off solid cloth
  const solid = new Uint8Array(w * subH);
  for (let sy = 0; sy < subH; sy++) {
    const y = y0 + sy;
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (rgba[row + x * 4 + 3] > 140) solid[sy * w + x] = 1;
    }
  }
  // Separable box erosion (fast O(w*h*r))
  const erH = new Uint8Array(w * subH);
  for (let sy = 0; sy < subH; sy++) {
    const base = sy * w;
    for (let x = erodeRadius; x < w - erodeRadius; x++) {
      let ok = 1;
      for (let k = -erodeRadius; k <= erodeRadius; k++) {
        if (!solid[base + x + k]) { ok = 0; break; }
      }
      erH[base + x] = ok;
    }
  }
  const core = new Uint8Array(w * subH);
  for (let sy = erodeRadius; sy < subH - erodeRadius; sy++) {
    for (let x = 0; x < w; x++) {
      let ok = 1;
      for (let k = -erodeRadius; k <= erodeRadius; k++) {
        if (!erH[(sy + k) * w + x]) { ok = 0; break; }
      }
      core[sy * w + x] = ok;
    }
  }

  // Step 2: Keep only the single largest connected core component
  const vis = new Uint8Array(w * subH);
  let bestComp: number[] = [];
  const queue = new Int32Array(w * subH);
  for (let i = 0; i < w * subH; i++) {
    if (!core[i] || vis[i]) continue;
    let qh = 0, qt = 0;
    queue[qt++] = i;
    vis[i] = 1;
    while (qh < qt) {
      const cur = queue[qh++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      if (cx > 0 && core[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; queue[qt++] = cur - 1; }
      if (cx < w - 1 && core[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; queue[qt++] = cur + 1; }
      if (cy > 0 && core[cur - w] && !vis[cur - w]) { vis[cur - w] = 1; queue[qt++] = cur - w; }
      if (cy < subH - 1 && core[cur + w] && !vis[cur + w]) { vis[cur + w] = 1; queue[qt++] = cur + w; }
    }
    if (qt > bestComp.length) {
      bestComp = Array.from(queue.subarray(0, qt));
    }
  }
  if (bestComp.length < 40) return;

  const keep = new Uint8Array(w * subH);
  for (let i = 0; i < bestComp.length; i++) keep[bestComp[i]] = 1;

  // Step 3: Dilate back by erodeRadius + 2px so real attached outer ink stroke stays 100% intact
  const dilR = erodeRadius + 2;
  const dilH = new Uint8Array(w * subH);
  for (let sy = 0; sy < subH; sy++) {
    const base = sy * w;
    for (let x = 0; x < w; x++) {
      if (!keep[base + x]) continue;
      const x0 = Math.max(0, x - dilR);
      const x1 = Math.min(w - 1, x + dilR);
      for (let xx = x0; xx <= x1; xx++) dilH[base + xx] = 1;
    }
  }
  const mask = new Uint8Array(w * subH);
  for (let sy = 0; sy < subH; sy++) {
    const r0 = Math.max(0, sy - dilR);
    const r1 = Math.min(subH - 1, sy + dilR);
    for (let x = 0; x < w; x++) {
      if (!dilH[sy * w + x]) continue;
      for (let yy = r0; yy <= r1; yy++) mask[yy * w + x] = 1;
    }
  }

  for (let sy = erodeRadius; sy < subH - erodeRadius; sy++) {
    const y = y0 + sy;
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (!mask[sy * w + x]) rgba[row + x * 4 + 3] = 0;
    }
  }
}

/**
 * Split one continuous back-hair curtain into a central Core + Left/Right articulated outer Wings
 * using C1 smooth transitions (zero horizontal shelf steps at chin height).
 */
export function splitBackHairStrata(
  fullBack: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  hw: number,
  chinY: number,
  waistY: number
): { core: Uint8ClampedArray; wingL: Uint8ClampedArray; wingR: Uint8ClampedArray } {
  const core = emptyBuf(w, h);
  const wingL = emptyBuf(w, h);
  const wingR = emptyBuf(w, h);

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    const jawT = smooth01(chinY + 0.04, chinY + 0.22, ny);
    const flare = smooth01(chinY + 0.06, waistY + 0.06, ny);
    // Keep core wider than full upper hair until after wings reach full opacity (zero green V-bites at shoulders!)
    const coreHalfW = hw * (3.5 * (1 - jawT) + (1.42 + flare * 0.24) * jawT);
    const wingInnerStart = hw * (0.85 * (1 - jawT) + (0.68 + flare * 0.14) * jawT);
    const wingInnerFull = hw * (1.28 + flare * 0.18);
    const wingUpperTaper = smooth01(chinY - 0.06, chinY + 0.03, ny);

    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const a = fullBack[idx + 3];
      if (a === 0) continue;

      const dx = x / w - cx;
      const absDx = Math.abs(dx);
      const r = fullBack[idx];
      const g = fullBack[idx + 1];
      const b = fullBack[idx + 2];

      if (absDx <= coreHalfW) {
        const edgeAlpha = 1 - smooth01(coreHalfW * 0.88, coreHalfW, absDx);
        const coreEdgeFade = 1 - jawT * (1 - edgeAlpha);
        core[idx] = r;
        core[idx + 1] = g;
        core[idx + 2] = b;
        core[idx + 3] = Math.round(a * coreEdgeFade);
      }

      if (absDx >= wingInnerStart && wingUpperTaper > 0.01) {
        const wing = dx < 0 ? wingL : wingR;
        const innerFade = smooth01(wingInnerStart, wingInnerFull, absDx) * wingUpperTaper;
        wing[idx] = r;
        wing[idx + 1] = g;
        wing[idx + 2] = b;
        wing[idx + 3] = Math.round(a * innerFade);
      }
    }
  }

  return { core, wingL, wingR };
}

/**
 * Smooth 1-pixel interior alpha feathering along cut seam rows/columns
 * so individual soloed PSD layers never expose jagged stair-step scissor cuts.
 */
export function featherRowTransition(buf: Uint8ClampedArray, w: number, h: number, yCut: number, halfBandPx: number, fadeAbove: boolean): void {
  const y0 = Math.max(0, Math.floor(yCut - halfBandPx));
  const y1 = Math.min(h - 1, Math.ceil(yCut + halfBandPx));
  for (let y = y0; y <= y1; y++) {
    const t = smooth01(yCut - halfBandPx, yCut + halfBandPx, y);
    const mult = fadeAbove ? t : 1 - t;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4 + 3;
      if (buf[idx] > 0) {
        buf[idx] = Math.round(buf[idx] * mult);
      }
    }
  }
}


/**
 * Smoothly fill masked occluded holes by distance-weighted averaging of clean nearby unmasked pixels
 * (used beneath small accessories so Solo hair & Solo torso look completely healed without square cutouts).
 */
export function inpaintMaskSmooth(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  occluderBuf: Uint8ClampedArray,
  radiusPx: number,
  y0Norm: number,
  y1Norm: number,
  minLum = 0.0,
  fgAlphaRef?: Uint8ClampedArray,
  xFilter?: (nx: number) => boolean
): void {
  const src = new Uint8ClampedArray(buf);
  const y0 = Math.max(1, Math.floor(y0Norm * h));
  const y1 = Math.min(h - 2, Math.ceil(y1Norm * h));
  const dirs: [number, number][] = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];

  for (let y = y0; y <= y1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (xFilter && !xFilter(x / w)) continue;
      const idx = (y * w + x) * 4;
      if (occluderBuf[idx + 3] < 4 || src[idx + 3] > 210) continue;
      const fgA = fgAlphaRef ? fgAlphaRef[idx + 3] : 255;
      if (fgA < 20) continue;

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;
      for (const [dx, dy] of dirs) {
        for (let step = 1; step <= radiusPx; step += 2) {
          const sx = x + dx * step;
          const sy = y + dy * step;
          if (sx < 0 || sx >= w || sy < 0 || sy >= h) break;
          const si = (sy * w + sx) * 4;
          if (src[si + 3] > 210 && occluderBuf[si + 3] < 30) {
            const lum = (src[si] * 0.299 + src[si + 1] * 0.587 + src[si + 2] * 0.114) / 255;
            if (lum < minLum) continue;
            const wt = 1 / (step + 1);
            rSum += src[si] * wt;
            gSum += src[si + 1] * wt;
            bSum += src[si + 2] * wt;
            wSum += wt;
            break;
          }
        }
      }
      if (wSum > 0) {
        buf[idx] = Math.round(rSum / wSum);
        buf[idx + 1] = Math.round(gSum / wSum);
        buf[idx + 2] = Math.round(bSum / wSum);
        buf[idx + 3] = fgA;
      }
    }
  }
}

/**
 * Pure row-based cloth inpainting for occluded torso lapels, shirt plackets & collar trim.
 * Searches along horizontal & tight vertical spans within unoccluded pure cloth pixels (strictly
 * excluding occluder hair/brooch fringe so dark navy lapels never get grey cross-hatched checker smudges).
 */
export function healTorsoClothClean(
  torsoBuf: Uint8ClampedArray,
  w: number,
  h: number,
  occluderBuf: Uint8ClampedArray,
  y0Norm: number,
  y1Norm: number,
  allowNavyLapel: boolean,
  xFilter?: (nx: number) => boolean
): void {
  const src = new Uint8ClampedArray(torsoBuf);
  const y0 = Math.max(2, Math.floor(y0Norm * h));
  const y1 = Math.min(h - 3, Math.ceil(y1Norm * h));

  const isCleanTorsoSample = (si: number): boolean => {
    if (src[si + 3] < 235 || occluderBuf[si + 3] > 12) return false;
    const r = src[si];
    const g = src[si + 1];
    const b = src[si + 2];
    const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
    const isCream = r >= b + 10 && lum > 0.76;
    const isNavy = allowNavyLapel && b > r + 14 && b - g >= 12 && r >= 35 && r < 105 && lum >= 0.22 && lum < 0.44;
    return isCream || isNavy;
  };

  for (let y = y0; y <= y1; y++) {
    for (let x = 2; x < w - 2; x++) {
      if (xFilter && !xFilter(x / w)) continue;
      const idx = (y * w + x) * 4;
      const srcLum = (src[idx] * 0.299 + src[idx + 1] * 0.587 + src[idx + 2] * 0.114) / 255;
      const isDarkFringeUnderBow = !allowNavyLapel && src[idx + 3] > 0 && srcLum < 0.74;
      let nearBowOccluder = occluderBuf[idx + 3] >= 4;
      if (!nearBowOccluder && isDarkFringeUnderBow) {
        const bowR = Math.max(2, Math.round((3 * w) / 864));
        for (let dy = -bowR; dy <= bowR && !nearBowOccluder; dy++) {
          const yy = Math.max(0, Math.min(h - 1, y + dy));
          for (let dx = -bowR; dx <= bowR; dx++) {
            const xx = Math.max(0, Math.min(w - 1, x + dx));
            if (occluderBuf[(yy * w + xx) * 4 + 3] >= 16) {
              nearBowOccluder = true;
              break;
            }
          }
        }
      }
      const isOccludedOrFringe = occluderBuf[idx + 3] >= 4 || (isDarkFringeUnderBow && nearBowOccluder);
      if (!isOccludedOrFringe || (src[idx + 3] > 210 && (allowNavyLapel || srcLum >= 0.74))) continue;

      // Nearest clean left & right horizontal cloth pixels on this exact scanline
      let leftIdx = -1;
      let leftDist = 999;
      let rightIdx = -1;
      let rightDist = 999;
      let leftNavyIdx = -1;
      let leftNavyDist = 999;
      let rightNavyIdx = -1;
      let rightNavyDist = 999;
      const checkSample = (si: number, d: number, isLeft: boolean) => {
        if (!isCleanTorsoSample(si)) return;
        const isN = allowNavyLapel && src[si + 2] > src[si] + 14 && src[si] >= 35 && src[si] < 105;
        if (isLeft) {
          if (leftIdx < 0) { leftIdx = si; leftDist = d; }
          if (isN && leftNavyIdx < 0) { leftNavyIdx = si; leftNavyDist = d; }
        } else {
          if (rightIdx < 0) { rightIdx = si; rightDist = d; }
          if (isN && rightNavyIdx < 0) { rightNavyIdx = si; rightNavyDist = d; }
        }
      };
      for (let d = 1; d <= 36; d++) {
        if (x - d >= 0) checkSample((y * w + (x - d)) * 4, d, true);
        if (x + d < w) checkSample((y * w + (x + d)) * 4, d, false);
      }

      // If healing lapels (`allowNavyLapel`), ONLY interpolate navy when BOTH sides confirm navy (never bleed navy onto cream blouse!)
      let pickedIdx = -1;
      if (allowNavyLapel && leftNavyIdx >= 0 && rightNavyIdx >= 0 && leftNavyDist <= 28 && rightNavyDist <= 28) {
        const t = leftNavyDist / (leftNavyDist + rightNavyDist);
        torsoBuf[idx] = Math.round(src[leftNavyIdx] * (1 - t) + src[rightNavyIdx] * t);
        torsoBuf[idx + 1] = Math.round(src[leftNavyIdx + 1] * (1 - t) + src[rightNavyIdx + 1] * t);
        torsoBuf[idx + 2] = Math.round(src[leftNavyIdx + 2] * (1 - t) + src[rightNavyIdx + 2] * t);
        torsoBuf[idx + 3] = 255;
        continue;
      } else if (leftIdx >= 0 && rightIdx >= 0) {
        const lNavy = src[leftIdx + 2] > src[leftIdx] + 6 && src[leftIdx] < 115;
        const rNavy = src[rightIdx + 2] > src[rightIdx] + 6 && src[rightIdx] < 115;
        if (lNavy === rNavy) {
          // Smooth interpolate inside identical cloth material (pure navy lapel OR pure cream shirt)
          const t = leftDist / (leftDist + rightDist);
          torsoBuf[idx] = Math.round(src[leftIdx] * (1 - t) + src[rightIdx] * t);
          torsoBuf[idx + 1] = Math.round(src[leftIdx + 1] * (1 - t) + src[rightIdx + 1] * t);
          torsoBuf[idx + 2] = Math.round(src[leftIdx + 2] * (1 - t) + src[rightIdx + 2] * t);
          torsoBuf[idx + 3] = 255;
          continue;
        }
        // Prefer vertical same-column cloth neighbor before cross-boundary bleed
        let vPick = -1;
        for (let d = 1; d <= 20; d++) {
          if (y - d >= y0 && isCleanTorsoSample(((y - d) * w + x) * 4)) { vPick = ((y - d) * w + x) * 4; break; }
          if (y + d <= y1 && isCleanTorsoSample(((y + d) * w + x) * 4)) { vPick = ((y + d) * w + x) * 4; break; }
        }
        pickedIdx = vPick >= 0 ? vPick : (leftDist <= rightDist ? leftIdx : rightIdx);
      } else if (leftIdx >= 0 || rightIdx >= 0) {
        let vPick = -1;
        for (let d = 1; d <= 20; d++) {
          if (y - d >= y0 && isCleanTorsoSample(((y - d) * w + x) * 4)) { vPick = ((y - d) * w + x) * 4; break; }
          if (y + d <= y1 && isCleanTorsoSample(((y + d) * w + x) * 4)) { vPick = ((y + d) * w + x) * 4; break; }
        }
        pickedIdx = vPick >= 0 ? vPick : (leftIdx >= 0 ? leftIdx : rightIdx);
      } else {
        for (let d = 1; d <= 24; d++) {
          if (y - d >= y0 && isCleanTorsoSample(((y - d) * w + x) * 4)) {
            pickedIdx = ((y - d) * w + x) * 4;
            break;
          }
          if (y + d <= y1 && isCleanTorsoSample(((y + d) * w + x) * 4)) {
            pickedIdx = ((y + d) * w + x) * 4;
            break;
          }
        }
      }

      if (pickedIdx >= 0) {
        torsoBuf[idx] = src[pickedIdx];
        torsoBuf[idx + 1] = src[pickedIdx + 1];
        torsoBuf[idx + 2] = src[pickedIdx + 2];
        torsoBuf[idx + 3] = 255;
      }
    }
  }
}

/**
 * Pixel-exact hairpin cutout via diff against the aligned pin-free front hair plate.
 * Keeps only the largest connected ornament component and fills its closed interior facets,
 * guaranteeing ZERO neighboring silver hair strips leak into the accessory layer.
 */
export function extractPinByCleanDiff(
  src: Uint8ClampedArray,
  cleanHair: Uint8ClampedArray,
  w: number,
  h: number,
  x0Norm: number,
  x1Norm: number,
  y0Norm: number,
  y1Norm: number,
  outBuf: Uint8ClampedArray,
  claimedMask: Uint8Array
): number {
  const x0 = Math.max(1, Math.floor(x0Norm * w));
  const x1 = Math.min(w - 2, Math.ceil(x1Norm * w));
  const y0 = Math.max(1, Math.floor(y0Norm * h));
  const y1 = Math.min(h - 2, Math.ceil(y1Norm * h));
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  if (rw <= 4 || rh <= 4) return 0;

  const diffMask = new Uint8Array(rw * rh);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * w + x) * 4;
      if (src[i + 3] < 80 || cleanHair[i + 3] < 40) continue;
      const d = Math.max(
        Math.abs(src[i] - cleanHair[i]),
        Math.abs(src[i + 1] - cleanHair[i + 1]),
        Math.abs(src[i + 2] - cleanHair[i + 2])
      );
      if (d > 26) diffMask[(y - y0) * rw + (x - x0)] = 1;
    }
  }

  // Dilate 2px to bridge thin bright inner facets along the star perimeter
  const bridged = new Uint8Array(rw * rh);
  for (let ry = 0; ry < rh; ry++) {
    for (let rx = 0; rx < rw; rx++) {
      let hit = 0;
      for (let dy = -2; dy <= 2 && !hit; dy++) {
        const yy = ry + dy;
        if (yy < 0 || yy >= rh) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = rx + dx;
          if (xx < 0 || xx >= rw) continue;
          if (diffMask[yy * rw + xx]) { hit = 1; break; }
        }
      }
      bridged[ry * rw + rx] = hit;
    }
  }

  // Keep only the single largest connected component (drops stray single-pixel hair differences)
  const visited = new Uint8Array(rw * rh);
  let bestComp: number[] = [];
  const q = new Int32Array(rw * rh);
  for (let s = 0; s < rw * rh; s++) {
    if (!bridged[s] || visited[s]) continue;
    let head = 0, tail = 0;
    const comp: number[] = [];
    q[tail++] = s;
    visited[s] = 1;
    while (head < tail) {
      const cur = q[head++];
      comp.push(cur);
      const cxP = cur % rw;
      const cyP = (cur - cxP) / rw;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nxP = cxP + dx;
        const nyP = cyP + dy;
        if (nxP < 0 || nxP >= rw || nyP < 0 || nyP >= rh) continue;
        const np = nyP * rw + nxP;
        if (bridged[np] && !visited[np]) { visited[np] = 1; q[tail++] = np; }
      }
    }
    if (comp.length > bestComp.length) bestComp = comp;
  }
  if (bestComp.length < 180) return 0;

  const compMask = new Uint8Array(rw * rh);
  for (const p of bestComp) compMask[p] = 1;

  // Flood-fill exterior from ROI borders so interior star facets fill cleanly with zero hair leakage
  const ext = new Uint8Array(rw * rh);
  let eh = 0, et = 0;
  const pushExt = (p: number) => {
    if (!compMask[p] && !ext[p]) { ext[p] = 1; q[et++] = p; }
  };
  for (let rx = 0; rx < rw; rx++) { pushExt(rx); pushExt((rh - 1) * rw + rx); }
  for (let ry = 0; ry < rh; ry++) { pushExt(ry * rw); pushExt(ry * rw + rw - 1); }
  while (eh < et) {
    const cur = q[eh++];
    const cxP = cur % rw;
    const cyP = (cur - cxP) / rw;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nxP = cxP + dx;
      const nyP = cyP + dy;
      if (nxP < 0 || nxP >= rw || nyP < 0 || nyP >= rh) continue;
      pushExt(nyP * rw + nxP);
    }
  }

  let kept = 0;
  for (let ry = 0; ry < rh; ry++) {
    for (let rx = 0; rx < rw; rx++) {
      const lp = ry * rw + rx;
      if (ext[lp]) continue;
      // Trim 1px outer dilation halo where diff was zero and pixel matches clean hair
      const gx = x0 + rx;
      const gy = y0 + ry;
      const p = gy * w + gx;
      const idx = p * 4;
      if (src[idx + 3] < 40) continue;
      let isInside = !ext[lp];
      if (!diffMask[lp]) {
        const lum = (src[idx] * 0.299 + src[idx + 1] * 0.587 + src[idx + 2] * 0.114) / 255;
        let dNeighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = ry + dy, xx = rx + dx;
            if (yy >= 0 && yy < rh && xx >= 0 && xx < rw && diffMask[yy * rw + xx]) dNeighbors++;
          }
        }
        // Only keep interior pixels truly surrounded by the star outline
        let interiorHit = 0;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const yy = ry + dy, xx = rx + dx;
          if (yy >= 0 && yy < rh && xx >= 0 && xx < rw && !ext[yy * rw + xx]) interiorHit++;
        }
        if (dNeighbors === 0 && (interiorHit < 4 || lum > 0.97)) isInside = false;
      }
      if (!isInside) continue;
      outBuf[idx] = src[idx];
      outBuf[idx + 1] = src[idx + 1];
      outBuf[idx + 2] = src[idx + 2];
      outBuf[idx + 3] = src[idx + 3];
      claimedMask[p] = 1;
      kept++;
    }
  }
  // Drop tiny edge specks
  removeSmallIslands(outBuf, w, h, 80);
  return kept;
}

/**
 * Extract enclosed hairpin accessory via tight centroid-bounded connected ink flood-fill,
 * avoiding wide row-span grabs of neighboring hair strips.
 */
export function extractEnclosedPinAccessory(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  x0Norm: number,
  x1Norm: number,
  y0Norm: number,
  y1Norm: number,
  outBuf: Uint8ClampedArray,
  claimedMask: Uint8Array
): number {
  const x0 = Math.max(0, Math.floor(x0Norm * w));
  const x1 = Math.min(w - 1, Math.ceil(x1Norm * w));
  const y0 = Math.max(0, Math.floor(y0Norm * h));
  const y1 = Math.min(h - 1, Math.ceil(y1Norm * h));

  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  if (rw <= 4 || rh <= 4) return 0;

  const ink = new Uint8Array(rw * rh);
  let sumX = 0, sumY = 0, cnt = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * w + x) * 4;
      if (src[idx + 3] < 80) continue;
      const r = src[idx], g = src[idx + 1], b = src[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      if (lum < 0.54 && !isWarmSkinRgb(r, g, b) && r - b < 14) {
        ink[(y - y0) * rw + (x - x0)] = 1;
        sumX += x - x0; sumY += y - y0; cnt++;
      }
    }
  }
  if (cnt < 45) return 0;

  // Keep only the largest connected ink component inside the hairpin window
  const vis = new Uint8Array(rw * rh);
  const q = new Int32Array(rw * rh);
  let best: number[] = [];
  for (let s = 0; s < rw * rh; s++) {
    if (!ink[s] || vis[s]) continue;
    let hd = 0, tl = 0;
    const comp: number[] = [];
    q[tl++] = s; vis[s] = 1;
    while (hd < tl) {
      const cur = q[hd++];
      comp.push(cur);
      const px = cur % rw, py = (cur - px) / rw;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx, ny = py + dy;
          if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
          const np = ny * rw + nx;
          if (ink[np] && !vis[np]) { vis[np] = 1; q[tl++] = np; }
        }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  const cxPin = sumX / cnt;
  const cyPin = sumY / cnt;
  const maxRad = Math.min(w * 0.036, Math.max(rw, rh) * 0.42);
  const compMask = new Uint8Array(rw * rh);
  for (const p of best) {
    const px = p % rw, py = (p - px) / rw;
    if (Math.hypot(px - cxPin, py - cyPin) <= maxRad) compMask[p] = 1;
  }

  // Flood-fill exterior to keep only enclosed pin facets (never wide horizontal hair slabs!)
  const ext = new Uint8Array(rw * rh);
  let eh = 0, et = 0;
  const pushExt = (p: number) => { if (!compMask[p] && !ext[p]) { ext[p] = 1; q[et++] = p; } };
  for (let rx = 0; rx < rw; rx++) { pushExt(rx); pushExt((rh - 1) * rw + rx); }
  for (let ry = 0; ry < rh; ry++) { pushExt(ry * rw); pushExt(ry * rw + rw - 1); }
  while (eh < et) {
    const cur = q[eh++];
    const px = cur % rw, py = (cur - px) / rw;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nx = px + dx, ny = py + dy;
      if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
      pushExt(ny * rw + nx);
    }
  }

  let kept = 0;
  for (let ry = 0; ry < rh; ry++) {
    for (let rx = 0; rx < rw; rx++) {
      if (ext[ry * rw + rx]) continue;
      const p = (y0 + ry) * w + (x0 + rx);
      const idx = p * 4;
      if (src[idx + 3] < 40) continue;
      outBuf[idx] = src[idx];
      outBuf[idx + 1] = src[idx + 1];
      outBuf[idx + 2] = src[idx + 2];
      outBuf[idx + 3] = src[idx + 3];
      claimedMask[p] = 1;
      kept++;
    }
  }
  return kept;
}

