import {
  emptyBuf,
  isWarmSkinRgb,
  sampleRingColor,
  sampleSkinRingColor,
  smooth01,
  type RGB,
} from './imageOps.ts';

export function decomposeEyeRegion(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  [ex, ey]: [number, number],
  rxNorm: number,
  ryNorm: number
): {
  sclera: Uint8ClampedArray;
  iris: Uint8ClampedArray;
  pupil: Uint8ClampedArray;
  highlight: Uint8ClampedArray;
  lash: Uint8ClampedArray;
  lidClosed: Uint8ClampedArray;
} {
  const sclera = emptyBuf(w, h);
  const iris = emptyBuf(w, h);
  const pupil = emptyBuf(w, h);
  const highlight = emptyBuf(w, h);
  const lash = emptyBuf(w, h);
  const lidClosed = emptyBuf(w, h);

  const cx = ex * w;
  const cy = ey * h;
  const rx = Math.max(8, rxNorm * w);
  const ry = Math.max(7, ryNorm * h);

  let lashR = 28;
  let lashG = 26;
  let lashB = 42;
  let lashCnt = 0;

  let irisSumR = 0;
  let irisSumG = 0;
  let irisSumB = 0;
  let irisCnt = 0;

  const x0 = Math.max(0, Math.floor(cx - rx * 1.22));
  const x1 = Math.min(w - 1, Math.ceil(cx + rx * 1.22));
  const y0 = Math.max(0, Math.floor(cy - ry * 1.3));
  const y1 = Math.min(h - 1, Math.ceil(cy + ry * 1.18));

  for (let y = y0; y <= y1; y++) {
    const dyNorm = (y - cy) / ry;
    for (let x = x0; x <= x1; x++) {
      const dxNorm = (x - cx) / rx;
      const d = Math.hypot(dxNorm, dyNorm);
      if (d > 1.18) continue;

      const idx = (y * w + x) * 4;
      const a = src[idx + 3];
      if (a < 25) continue;

      const r = src[idx];
      const g = src[idx + 1];
      const b = src[idx + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

      // Sclera extends cleanly under the upper & lower lash edges so zero skin gaps ever appear
      const dSclera = Math.hypot(dxNorm / 0.88, (dyNorm - 0.02) / 0.72);
      const rCore = Math.hypot(dxNorm / 0.54, (dyNorm - 0.02) / 0.68);
      const notWarmSkin = !isWarmSkinRgb(r, g, b);

      // 1. Eyelashes & crease (anchored strictly around upper/lower socket perimeter, never swallowing blush)
      const inIrisHighlight = rCore < 0.72 && lum > 0.56;
      const isUpperLash = dyNorm < -0.24 && lum < 0.52 && notWarmSkin && !inIrisHighlight;
      const isOuterWing = Math.abs(dxNorm) > 0.54 && dyNorm < 0.34 && lum < 0.54 && notWarmSkin;
      const isCrease = dyNorm >= -0.84 && dyNorm <= -0.56 && lum < 0.56 && sat < 0.24 && Math.abs(dxNorm) < 0.72 && notWarmSkin;
      const isLowerLash = dyNorm > 0.56 && dyNorm <= 0.88 && lum < 0.52 && Math.abs(dxNorm) < 0.66 && notWarmSkin;

      if ((isUpperLash || isOuterWing || isCrease || isLowerLash) && d <= 1.14) {
        const edgeW = 1 - smooth01(0.90, 1.14, d);
        const inkBoost = Math.min(1, Math.max(0.28, (0.56 - lum) / 0.24));
        lash[idx] = r;
        lash[idx + 1] = g;
        lash[idx + 2] = b;
        lash[idx + 3] = Math.round(a * edgeW * inkBoost);
        if (isUpperLash && lum < 0.30) {
          lashR += r;
          lashG += g;
          lashB += b;
          lashCnt++;
        }
      }

      // 2. Specular corneal highlights
      if (rCore < 0.90 && lum > 0.87 && sat < 0.18) {
        highlight[idx] = r;
        highlight[idx + 1] = g;
        highlight[idx + 2] = b;
        highlight[idx + 3] = a;
      }

      // 3. Recessed central Pupil Core for 3-depth spherical eye parallax
      const pupilCoreD = Math.hypot(dxNorm / 0.28, (dyNorm - 0.04) / 0.38);
      if (pupilCoreD < 1.0 && dyNorm > -0.40 && dyNorm < 0.44 && lum < 0.36 && notWarmSkin) {
        const pFade = 1 - smooth01(0.60, 1.0, pupilCoreD);
        pupil[idx] = Math.min(r, 34);
        pupil[idx + 1] = Math.min(g, 42);
        pupil[idx + 2] = Math.min(b, 62);
        pupil[idx + 3] = Math.round(a * pFade * (1 - smooth01(0.16, 0.36, lum)));
      }

      // 4. Vibrant opaque Iris extended behind upper & lower aperture
      if (rCore < 1.04 && dyNorm > -0.72 && dyNorm < 0.82) {
        const wI = 1 - smooth01(0.86, 1.04, rCore);
        iris[idx] = r;
        iris[idx + 1] = g;
        iris[idx + 2] = b;
        iris[idx + 3] = Math.round(a * wI);
        if (sat >= 0.18 && lum > 0.20 && lum < 0.80) {
          irisSumR += r;
          irisSumG += g;
          irisSumB += b;
          irisCnt++;
        }
      }

      // 4. Gap-free Almond Sclera behind iris & tucked 2px under lashes
      if (dSclera <= 1.0) {
        const sAlpha = Math.round(a * (1 - smooth01(0.82, 1.0, dSclera)));
        // Fixed reversed smooth01: soft upper-lash shadow fading smoothly downward into crisp bright eye white
        const lidShadow = 1 - smooth01(-0.68, -0.15, dyNorm);
        const shadeR = Math.round(252 - lidShadow * 34);
        const shadeG = Math.round(253 - lidShadow * 28);
        const shadeB = Math.round(255 - lidShadow * 16);
        if (rCore >= 0.76 && lum > 0.78 && sat < 0.16 && dyNorm > -0.35) {
          sclera[idx] = r;
          sclera[idx + 1] = g;
          sclera[idx + 2] = b;
        } else {
          sclera[idx] = shadeR;
          sclera[idx + 1] = shadeG;
          sclera[idx + 2] = shadeB;
        }
        sclera[idx + 3] = sAlpha;
      }
    }
  }

  // Smoothly extend upper iris color behind upper lash so looking down never clips an upper notch
  const avgIr: RGB =
    irisCnt > 0
      ? [Math.round(irisSumR / irisCnt), Math.round(irisSumG / irisCnt), Math.round(irisSumB / irisCnt)]
      : [42, 74, 118];
  for (let y = y0; y <= y1; y++) {
    const dyNorm = (y - cy) / ry;
    if (dyNorm > -0.08) continue;
    for (let x = x0; x <= x1; x++) {
      const dxNorm = (x - cx) / rx;
      const rCore = Math.hypot(dxNorm / 0.54, (dyNorm - 0.02) / 0.68);
      if (rCore < 0.94 && dyNorm > -0.72) {
        const idx = (y * w + x) * 4;
        if (iris[idx + 3] < 80) {
          iris[idx] = Math.round(avgIr[0] * 0.72);
          iris[idx + 1] = Math.round(avgIr[1] * 0.72);
          iris[idx + 2] = Math.round(avgIr[2] * 0.72);
          iris[idx + 3] = Math.round((1 - smooth01(0.76, 0.94, rCore)) * 240);
        }
      }
    }
  }

  // Synthesize delicate, tapered anime smiling closed eyelash curve (⌒) + soft eyelid crease
  const inkR = lashCnt > 0 ? Math.min(48, Math.round(lashR / lashCnt)) : 38;
  const inkG = lashCnt > 0 ? Math.min(42, Math.round(lashG / lashCnt)) : 34;
  const inkB = lashCnt > 0 ? Math.min(54, Math.round(lashB / lashCnt)) : 46;
  const blinkRx = rx * 0.90;
  const blinkRy = ry * 0.78;
  for (let y = Math.max(0, Math.floor(cy - blinkRy)); y <= Math.min(h - 1, Math.ceil(cy + blinkRy)); y++) {
    for (
      let x = Math.max(0, Math.floor(cx - blinkRx * 1.06));
      x <= Math.min(w - 1, Math.ceil(cx + blinkRx * 1.06));
      x++
    ) {
      const nx = (x - cx) / blinkRx;
      if (Math.abs(nx) > 1.04) continue;
      const absNx = Math.abs(nx);
      // Graceful curved upper arc tapering smoothly to feathered inner & outer tips (zero blunt vertical ends)
      const arcY = cy + (nx * nx - 0.34) * blinkRy * 0.42 + (absNx > 0.80 ? (absNx - 0.80) * 1.6 : 0);
      const endTaper = 1 - smooth01(0.45, 1.04, absNx);
      const wingFlick = absNx > 0.65 && absNx < 0.98 ? Math.sin(((absNx - 0.65) / 0.33) * Math.PI) * 0.65 : 0;
      const halfThick = Math.max(0.45, (2.35 * (0.35 + 0.65 * Math.cos(Math.min(1, absNx) * Math.PI * 0.5)) + wingFlick) * (0.25 + 0.75 * endTaper));
      const distArc = Math.abs(y - arcY);
      if (distArc <= halfThick + 1.0) {
        const idx = (y * w + x) * 4;
        const aa = 1 - smooth01(halfThick * 0.45, halfThick + 0.95, distArc);
        const aVal = Math.round(aa * (0.3 + 0.7 * endTaper) * 245);
        if (aVal > lidClosed[idx + 3]) {
          lidClosed[idx] = inkR;
          lidClosed[idx + 1] = inkG;
          lidClosed[idx + 2] = inkB;
          lidClosed[idx + 3] = aVal;
        }
      }
      // Subtle translucent upper eyelid fold (soft feathered peach-brown, never boxy floating dashes)
      const creaseY = cy - blinkRy * 0.38 + (nx * nx - 0.25) * blinkRy * 0.14;
      const distCrease = Math.abs(y - creaseY);
      if (absNx < 0.62 && distCrease <= 1.2) {
        const idx = (y * w + x) * 4;
        const cFade = (1 - smooth01(0.18, 0.62, absNx)) * (1 - smooth01(0.2, 1.2, distCrease));
        const aCrease = Math.round(cFade * 72);
        if (aCrease > lidClosed[idx + 3]) {
          lidClosed[idx] = 198;
          lidClosed[idx + 1] = 148;
          lidClosed[idx + 2] = 134;
          lidClosed[idx + 3] = aCrease;
        }
      }
    }
  }

  return { sclera, iris, pupil, highlight, lash, lidClosed };
}


/**
 * Extract independent left/right eyebrow strokes onto 01_Brows and return a
 * boolean brow mask so cleanSrc can inpaint pure forehead skin underneath.
 */
export function decomposeBrowRegion(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  [ex, ey]: [number, number],
  hw: number,
  eyeRy: number,
  isLeft: boolean,
  browOut: Uint8ClampedArray,
  browMask: Uint8Array
): void {
  const bcx = (ex + (isLeft ? hw * 0.02 : -hw * 0.02)) * w;
  const bcy = (ey - eyeRy * 1.56) * h;
  const rx = Math.max(8, hw * 0.36 * w);
  const ry = Math.max(6, eyeRy * 0.62 * h);

  const x0 = Math.max(0, Math.floor(bcx - rx));
  const x1 = Math.min(w - 1, Math.ceil(bcx + rx));
  const y0 = Math.max(0, Math.floor(bcy - ry));
  const y1 = Math.min(h - 1, Math.ceil(bcy + ry));

  let darkR = 0;
  let darkG = 0;
  let darkB = 0;
  let darkCnt = 0;

  for (let y = y0; y <= y1; y++) {
    const dyN = (y - bcy) / ry;
    for (let x = x0; x <= x1; x++) {
      const dxN = (x - bcx) / rx;
      const archCurve = -0.10 + (dxN * dxN) * 0.36;
      const dTight = Math.abs(dyN - archCurve) * ry;
      if (Math.abs(dxN) > 0.96 || dTight > 6.0) continue;

      const idx = (y * w + x) * 4;
      const a = src[idx + 3];
      if (a < 30) continue;
      const r = src[idx];
      const g = src[idx + 1];
      const b = src[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;

      if (!isWarmSkinRgb(r, g, b) && lum < 0.68 && r - b < 15) {
        // Horizontal brow strokes touch warm forehead skin right above/below; vertical hair outlines do not
        let skinAdj = false;
        for (let sy = Math.max(0, y - 5); sy <= Math.min(h - 1, y + 5); sy++) {
          const si = (sy * w + x) * 4;
          if (src[si + 3] > 180 && isWarmSkinRgb(src[si], src[si + 1], src[si + 2])) {
            skinAdj = true;
            break;
          }
        }
        if (skinAdj) {
          const taper = 1 - smooth01(0.55, 0.96, Math.abs(dxN));
          const vertFade = 1 - smooth01(2.2, 6.0, dTight);
          const wB = taper * vertFade;
          if (wB > 0.04) {
            browOut[idx] = r;
            browOut[idx + 1] = g;
            browOut[idx + 2] = b;
            browOut[idx + 3] = Math.max(browOut[idx + 3], Math.round(a * wB));
          }
          // Expand browMask by 1px horizontally/vertically around detected eyebrow stroke to purge AA fringes from bangs
          for (let my = Math.max(0, y - 1); my <= Math.min(h - 1, y + 1); my++) {
            for (let mx = Math.max(0, x - 1); mx <= Math.min(w - 1, x + 1); mx++) {
              browMask[my * w + mx] = 1;
            }
          }
          darkR += r;
          darkG += g;
          darkB += b;
          darkCnt++;
        }
      }
    }
  }

  // Synthesize crisp feathered anime brow arch anchored strictly to skull (clean even when bangs occlude center!)
  const strokeR = darkCnt > 6 ? Math.min(134, Math.round(darkR / darkCnt)) : 114;
  const strokeG = darkCnt > 6 ? Math.min(126, Math.round(darkG / darkCnt)) : 106;
  const strokeB = darkCnt > 6 ? Math.min(134, Math.round(darkB / darkCnt)) : 116;
  for (let y = y0; y <= y1; y++) {
    const dyN = (y - bcy) / ry;
    for (let x = x0; x <= x1; x++) {
      const dxN = (x - bcx) / rx;
      if (Math.abs(dxN) > 0.86) continue;
      const archCurve = -0.10 + (dxN * dxN) * 0.36;
      const dLine = Math.abs(dyN - archCurve) * ry;
      const taper = 1 - smooth01(0.40, 0.86, Math.abs(dxN));
      const strokeHalfW = 1.65 + taper * 0.8;
      if (dLine <= strokeHalfW) {
        const idx = (y * w + x) * 4;
        const softA = Math.round((1 - smooth01(0.35, strokeHalfW, dLine)) * (185 + taper * 50));
        if (softA > browOut[idx + 3]) {
          browOut[idx] = strokeR;
          browOut[idx + 1] = strokeG;
          browOut[idx + 2] = strokeB;
          browOut[idx + 3] = softA;
        }
      }
    }
  }
}


/**
 * Synthesize layered anime AIUEO mouth anatomy:
 * - mouthCavity (gradient deep cherry-burgundy oral interior, stencil writer)
 * - mouthTeeth (curved upper pearly teeth row, stencil-clipped inside cavity)
 * - mouthTongue (pastel coral-pink anime tongue dome, stencil-clipped inside cavity)
 * - mouthLip (clean original smile stroke / lip frame)
 */
export function decomposeMouthRegion(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  [mx, my]: [number, number],
  headHalfWidth: number,
  eyeRy: number
): {
  cavity: Uint8ClampedArray;
  teeth: Uint8ClampedArray;
  tongue: Uint8ClampedArray;
  lip: Uint8ClampedArray;
} {
  const cavity = emptyBuf(w, h);
  const teeth = emptyBuf(w, h);
  const tongue = emptyBuf(w, h);
  const lip = emptyBuf(w, h);

  const cxM = mx * w;
  const cyM = my * h;
  const rxM = Math.max(8, headHalfWidth * 0.28 * w);
  const ryM = Math.max(6, eyeRy * 0.66 * h);

  const x0 = Math.max(0, Math.floor(cxM - rxM * 1.1));
  const x1 = Math.min(w - 1, Math.ceil(cxM + rxM * 1.1));
  const y0 = Math.max(0, Math.floor(cyM - ryM * 1.1));
  const y1 = Math.min(h - 1, Math.ceil(cyM + ryM * 1.1));

  for (let y = y0; y <= y1; y++) {
    const dyN = (y - cyM) / ryM;
    for (let x = x0; x <= x1; x++) {
      const dxN = (x - cxM) / rxM;
      const idx = (y * w + x) * 4;

      // Original closed smile contour
      const dLip = Math.hypot(dxN, dyN);
      if (dLip <= 1.0 && src[idx + 3] > 40) {
        const r = src[idx];
        const g = src[idx + 1];
        const b = src[idx + 2];
        const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        if (lum < 0.72 && !isWarmSkinRgb(r, g, b)) {
          const wL = 1 - smooth01(0.65, 1.0, dLip);
          lip[idx] = r;
          lip[idx + 1] = g;
          lip[idx + 2] = b;
          lip[idx + 3] = Math.round(src[idx + 3] * wL);
        }
      }

      // Rounded anime D-shape open oral cavity (flat gently arched top, rounded bottom)
      const cavShapeY = dyN < 0 ? dyN / 0.54 : dyN / 0.86;
      const dc = Math.hypot(dxN / 0.72, cavShapeY);
      if (dc <= 1.0) {
        // Fixed reversed smooth01: darkest deep cherry at the upper roof, warmer berry lower down (zero horizontal cliff!)
        const topShadow = 1 - smooth01(-0.5, 0.35, dyN);
        const rimDark = smooth01(0.70, 0.94, dc);
        cavity[idx] = Math.round(138 - topShadow * 46 - rimDark * 38);
        cavity[idx + 1] = Math.round(44 - topShadow * 18 - rimDark * 18);
        cavity[idx + 2] = Math.round(62 - topShadow * 20 - rimDark * 24);
        cavity[idx + 3] = Math.round((1 - smooth01(0.84, 1.0, dc)) * 255);
      }

      // Pearly upper teeth row strictly clipped inside oral cavity (curved smile arch, zero floating rectangle!)
      const teethBotCurve = -0.20 - dxN * dxN * 0.22;
      if (dc <= 0.89 && dyN >= -0.54 && dyN <= teethBotCurve && Math.abs(dxN) < 0.62) {
        const edgeCav = 1 - smooth01(0.72, 0.89, dc);
        const edgeBot = 1 - smooth01(teethBotCurve - 0.10, teethBotCurve, dyN);
        const shade = 1 - smooth01(-0.50, -0.28, dyN);
        const aTeeth = Math.round(edgeCav * edgeBot * 235);
        if (aTeeth > 4) {
          teeth[idx] = Math.round(252 - shade * 14);
          teeth[idx + 1] = Math.round(247 - shade * 18);
          teeth[idx + 2] = Math.round(250 - shade * 12);
          teeth[idx + 3] = aTeeth;
        }
      }

      // Coral-pink arched tongue strictly clipped inside lower oral cavity bowl (zero rim overhang)
      const archCenterY = 0.48 + (dxN * dxN) * 0.22;
      const dTongue = Math.hypot(dxN / 0.56, (dyN - archCenterY) / 0.46);
      if (dc <= 0.90 && dTongue <= 1.0 && dyN >= 0.06) {
        const topSoft = smooth01(0.06, 0.22, dyN);
        const edgeCav = 1 - smooth01(0.74, 0.90, dc);
        const hi = Math.max(0, 1 - dTongue * 1.15);
        tongue[idx] = Math.round(230 + hi * 20);
        tongue[idx + 1] = Math.round(112 + hi * 42);
        tongue[idx + 2] = Math.round(128 + hi * 34);
        tongue[idx + 3] = Math.round((1 - smooth01(0.75, 1.0, dTongue)) * topSoft * edgeCav * 255);
      }
    }
  }

  return { cavity, teeth, tongue, lip };
}

