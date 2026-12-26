import { isSailorCreamCollar, isSailorNavyLapel, isShoulderBackHairLeak } from './sailorPalette.ts';
import type {
  AnatomicalRig,
  AvatarBundle,
  AvatarLayerSpec,
  PhysicsChainSpec,
} from '@lumia/core-engine';
import type {
  DecompositionBackend,
  ExternalLayerOverrides,
  PerceptionMaps,
  PortraitLandmarks,
} from './types.ts';
import {
  applySoftContactAO,
  applySubpixelEdgeAA,
  blurAlphaMask,
  buildDynamicCastShadow,
  closeTinyInteriorHoles,
  dilateIntoOccludedMask,
  dilateTransparentRgb,
  emptyBuf,
  extractEnclosedPinAccessory,
  extractPinByCleanDiff,
  featherRowTransition,
  healTorsoClothClean,
  inpaintEllipseDirectional,
  inpaintMaskSmooth,
  isWarmSkinRgb,
  minColorDist,
  removeSmallIslands,
  samplePalettePoints,
  sampleRingColor,
  sampleSkinRingColor,
  smooth01,
  splitBackHairStrata,
  stripThinHairFilaments,
  type RGB,
} from './imageOps.ts';
import {
  decomposeBrowRegion,
  decomposeEyeRegion,
  decomposeMouthRegion,
} from './facialDecomposer.ts';

export type { ExternalLayerOverrides };
export { detectPortraitLandmarks, requestByokGeminiGuidance } from './landmarkDetector.ts';
export { buildWholePortraitBundle } from './wholePortraitRig.ts';

/**
 * Stage 3: Decompose a single portrait + perception maps into an articulated,
 * zero-ghosting multi-layer AvatarBundle driven by a shared AnatomicalRig:
 * - hair_back -> legs -> skirt -> arm_l -> arm_r -> neck -> torso -> head_base -> mouth/eyes -> front hair
 * - Strict single-owner front surfaces (zero double lineart) + masked occluded joint fills (zero cracks/streaks)
 */
export function decomposePortraitToBundle(
  perception: PerceptionMaps,
  landmarks: PortraitLandmarks,
  characterName: string,
  backendUsed: DecompositionBackend,
  externalOverrides?: ExternalLayerOverrides
): AvatarBundle {
  const { width: w, height: h, cutoutRgba: src, normalRgba } = perception;
  const cx = (landmarks.eyeL[0] + landmarks.eyeR[0]) * 0.5;
  const hw = landmarks.headHalfWidth;
  const eyeRy = hw * 0.215;
  const eyeRx = hw * 0.295;
  const eyeYAvg = (landmarks.eyeL[1] + landmarks.eyeR[1]) * 0.5;
  const collarY = landmarks.chinY + 0.05;
  const elbowCuffY = landmarks.chinY + 0.210; // Clean cap-sleeve lower cuff boundary on A-pose portraits

  const hairPalette = samplePalettePoints(src, w, h, [
    [cx - hw * 0.35, landmarks.crownY + 0.08],
    [cx + hw * 0.35, landmarks.crownY + 0.08],
    [cx - hw * 0.92, eyeYAvg + 0.02],
    [cx + hw * 0.92, eyeYAvg + 0.02],
    [cx - hw * 0.85, landmarks.chinY + 0.04],
    [cx + hw * 0.85, landmarks.chinY + 0.04],
  ]);

  const outfitPalette = samplePalettePoints(src, w, h, [
    [cx, landmarks.chinY + 0.09],
    [cx - hw * 0.35, landmarks.chinY + 0.12],
    [cx + hw * 0.35, landmarks.chinY + 0.12],
    [cx, (landmarks.chinY + landmarks.waistY) * 0.5],
  ]);

  const fallbackSkin = sampleSkinRingColor(src, w, h, cx * w, (eyeYAvg + 0.045) * h, [252, 224, 206]);
  const hairShadowRgb: RGB =
    hairPalette.length > 0
      ? [
          Math.round((hairPalette.reduce((s, c) => s + c[0], 0) / hairPalette.length) * 0.82),
          Math.round((hairPalette.reduce((s, c) => s + c[1], 0) / hairPalette.length) * 0.84),
          Math.round((hairPalette.reduce((s, c) => s + c[2], 0) / hairPalette.length) * 0.9),
        ]
      : [186, 202, 224];

  // Extract fine facial parts & independent eyebrows BEFORE skin-inpainting eyes, brows & mouth out of cleanSrc
  const eyeLParts = decomposeEyeRegion(src, w, h, landmarks.eyeL, eyeRx, eyeRy);
  const eyeRParts = decomposeEyeRegion(src, w, h, landmarks.eyeR, eyeRx, eyeRy);
  const browL = emptyBuf(w, h);
  const browR = emptyBuf(w, h);
  const browMask = new Uint8Array(w * h);
  decomposeBrowRegion(src, w, h, landmarks.eyeL, hw, eyeRy, true, browL, browMask);
  decomposeBrowRegion(src, w, h, landmarks.eyeR, hw, eyeRy, false, browR, browMask);
  const mouthParts = decomposeMouthRegion(src, w, h, landmarks.mouth, hw, eyeRy);

  if (externalOverrides?.closedEyesRgba) {
    const closedSrc = externalOverrides.closedEyesRgba;
    const extractClosedFromEdit = (dst: Uint8ClampedArray, [ex, ey]: [number, number]) => {
      dst.fill(0);
      const ecx = ex * w;
      const ecy = ey * h;
      const rx = eyeRx * w;
      const ry = eyeRy * h;
      for (let y = Math.max(0, Math.floor(ecy - ry)); y <= Math.min(h - 1, Math.ceil(ecy + ry)); y++) {
        for (let x = Math.max(0, Math.floor(ecx - rx)); x <= Math.min(w - 1, Math.ceil(ecx + rx)); x++) {
          const d = Math.hypot((x - ecx) / rx, (y - ecy) / ry);
          if (d > 1) continue;
          const idx = (y * w + x) * 4;
          const lum = (closedSrc[idx] * 0.299 + closedSrc[idx + 1] * 0.587 + closedSrc[idx + 2] * 0.114) / 255;
          if (lum < 0.55) {
            const wE = 1 - smooth01(0.75, 1.0, d);
            dst[idx] = closedSrc[idx];
            dst[idx + 1] = closedSrc[idx + 1];
            dst[idx + 2] = closedSrc[idx + 2];
            dst[idx + 3] = Math.round(255 * wE * (1 - smooth01(0.25, 0.55, lum)));
          }
        }
      }
    };
    extractClosedFromEdit(eyeLParts.lidClosed, landmarks.eyeL);
    extractClosedFromEdit(eyeRParts.lidClosed, landmarks.eyeR);
  }

  // Extract ornaments cleanly so `饰品` solo works & ornaments don't tear into hair/blouse
  const accClaimedMask = new Uint8Array(w * h);
  const accStarL = emptyBuf(w, h);
  const accStarR = emptyBuf(w, h);
  const accBowBrooch = emptyBuf(w, h);
  const ahogeBottomY = Math.min(eyeYAvg - 0.10, landmarks.crownY + 0.045);

  const starLPx = externalOverrides?.frontHairCleanRgba
    ? extractPinByCleanDiff(
        src,
        externalOverrides.frontHairCleanRgba,
        w,
        h,
        cx - hw * 1.48,
        cx - hw * 0.78,
        ahogeBottomY + 0.035,
        eyeYAvg - eyeRy * 0.55,
        accStarL,
        accClaimedMask
      )
    : extractEnclosedPinAccessory(
        src,
        w,
        h,
        cx - hw * 1.48,
        cx - hw * 0.78,
        ahogeBottomY + 0.035,
        eyeYAvg - eyeRy * 0.72,
        accStarL,
        accClaimedMask
      );
  const starRPx = externalOverrides?.frontHairCleanRgba
    ? extractPinByCleanDiff(
        src,
        externalOverrides.frontHairCleanRgba,
        w,
        h,
        cx + hw * 0.78,
        cx + hw * 1.48,
        ahogeBottomY + 0.035,
        eyeYAvg - eyeRy * 0.55,
        accStarR,
        accClaimedMask
      )
    : extractEnclosedPinAccessory(
        src,
        w,
        h,
        cx + hw * 0.78,
        cx + hw * 1.48,
        ahogeBottomY + 0.035,
        eyeYAvg - eyeRy * 0.72,
        accStarR,
        accClaimedMask
      );

  // Extract centered ribbon bow & metallic brooch cleanly over V-neck (full bow knot, loops & tails!)
  let bowPx = 0;
  const bowY0 = Math.max(0, Math.floor((landmarks.chinY + 0.030) * h));
  const bowY1 = Math.min(h - 1, Math.ceil((collarY + 0.138) * h));
  const bowX0 = Math.max(0, Math.floor((cx - hw * 0.62) * w));
  const bowX1 = Math.min(w - 1, Math.ceil((cx + hw * 0.62) * w));
  const bowCy = landmarks.chinY + 0.105;
  for (let y = bowY0; y <= bowY1; y++) {
    const ny = y / h;
    for (let x = bowX0; x <= bowX1; x++) {
      const dx = x / w - cx;
      const dBow = Math.hypot(dx / (hw * 0.58), (ny - bowCy) / 0.088);
      if (dBow > 1.0) continue;
      const idx = (y * w + x) * 4;
      if (src[idx + 3] < 60) continue;
      const r = src[idx];
      const g = src[idx + 1];
      const b = src[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const isWarmCreme = r >= b + 12 && lum > 0.72;
      const isDarkRibbon = !isWarmCreme && lum < 0.62 && Math.abs(dx) <= hw * 0.55;
      const isGoldBrooch = r > b + 12 && !isWarmSkinRgb(r, g, b) && Math.abs(dx) <= hw * 0.28 && ny >= landmarks.chinY + 0.035;
      if (isDarkRibbon || isGoldBrooch) {
        const edgeFade = 1 - smooth01(0.92, 1.0, dBow);
        accBowBrooch[idx] = r;
        accBowBrooch[idx + 1] = g;
        accBowBrooch[idx + 2] = b;
        accBowBrooch[idx + 3] = Math.round(src[idx + 3] * edgeFade);
        if (edgeFade >= 0.2) accClaimedMask[y * w + x] = 1;
        bowPx++;
      }
    }
  }

  // Clean eye, brow, & mouth sockets on cleanSrc WITHOUT overwriting hair/bangs
  const cleanSrc = new Uint8ClampedArray(src);
  if (!externalOverrides?.inpaintedFaceRgba) {
    inpaintEllipseDirectional(cleanSrc, src, w, h, landmarks.eyeL[0], landmarks.eyeL[1], eyeRx * 1.18, eyeRy * 1.18, fallbackSkin);
    inpaintEllipseDirectional(cleanSrc, src, w, h, landmarks.eyeR[0], landmarks.eyeR[1], eyeRx * 1.18, eyeRy * 1.18, fallbackSkin);
    inpaintEllipseDirectional(cleanSrc, src, w, h, landmarks.mouth[0], landmarks.mouth[1], hw * 0.24, eyeRy * 0.58, fallbackSkin);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (!browMask[p]) continue;
        const idx = p * 4;
        const localSkin = sampleSkinRingColor(src, w, h, x, y, fallbackSkin);
        cleanSrc[idx] = localSkin[0];
        cleanSrc[idx + 1] = localSkin[1];
        cleanSrc[idx + 2] = localSkin[2];
      }
    }
  } else {
    const ext = externalOverrides.inpaintedFaceRgba;
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const nx = x / w;
        const inL = Math.hypot((nx - landmarks.eyeL[0]) / (eyeRx * 1.15), (ny - landmarks.eyeL[1]) / (eyeRy * 1.15)) <= 1;
        const inR = Math.hypot((nx - landmarks.eyeR[0]) / (eyeRx * 1.15), (ny - landmarks.eyeR[1]) / (eyeRy * 1.15)) <= 1;
        const inM = Math.hypot((nx - landmarks.mouth[0]) / (hw * 0.26), (ny - landmarks.mouth[1]) / (eyeRy * 0.65)) <= 1;
        const p = y * w + x;
        if (!(inL || inR || inM || browMask[p])) continue;
        const idx = p * 4;
        if (cleanSrc[idx + 3] > 20 && ext[idx + 3] > 20) {
          cleanSrc[idx] = ext[idx];
          cleanSrc[idx + 1] = ext[idx + 1];
          cleanSrc[idx + 2] = ext[idx + 2];
        }
      }
    }
  }

  // Prefer pin-free clean plate for front/side hair extraction when provided (Rule 7: Zero Cookie-Cutter Carve)
  const hairSource = externalOverrides?.frontHairCleanRgba ?? cleanSrc;
  const hasCleanPinFreeHair = Boolean(externalOverrides?.frontHairCleanRgba);

  const hairBack = emptyBuf(w, h);
  const legs = emptyBuf(w, h);
  const skirt = emptyBuf(w, h);
  const armL = emptyBuf(w, h);
  const armR = emptyBuf(w, h);
  const neck = emptyBuf(w, h);
  const torso = emptyBuf(w, h);
  const headBase = emptyBuf(w, h);
  const hairCrown = emptyBuf(w, h);
  const sideHairL = emptyBuf(w, h);
  const sideHairR = emptyBuf(w, h);
  const bangs = emptyBuf(w, h);
  const ahoge = emptyBuf(w, h);

  // 1. Precompute exact skirt contours per row using center-outward gap tracing (zero floating outline strands!)
  const skirtMinX = new Int32Array(h).fill(w);
  const skirtMaxX = new Int32Array(h).fill(-1);
  const waistPx = Math.max(0, Math.floor((landmarks.waistY - 0.002) * h));
  const cxPx = Math.round(cx * w);
  const skirtGateAtY = (ny: number): number =>
    hw * (1.30 + Math.max(0, ny - landmarks.waistY) * 6.8);

  const isSkirtOuterNonCloth = (x: number, y: number): boolean => {
    const i = (y * w + x) * 4;
    const r = cleanSrc[i];
    const g = cleanSrc[i + 1];
    const b = cleanSrc[i + 2];
    const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
    const isNavy = b > r + 8 && b - g >= 12 && r < 115 && lum < 0.48;
    const isCyanHair = !isNavy && lum >= 0.32 && g - r >= 12 && b - r >= 16 && b - g <= 26;
    const isWarmSleeveOrSkin = r >= b + 3 && lum >= 0.60;
    return isCyanHair || isWarmSleeveOrSkin;
  };
  const skirtOuterGuardPx = Math.round(hw * 0.92 * w);
  const skirtBodyRowPx = waistPx + Math.round(h * 0.025);

  for (let y = waistPx; y < h; y++) {
    const ny = y / h;
    const maxOffsetPx = Math.round(skirtGateAtY(ny) * w);
    let minLim = cxPx;
    let maxLim = cxPx;
    let gapL = 0;
    let nonSkirtL = 0;
    for (let x = cxPx; x >= Math.max(0, cxPx - maxOffsetPx); x--) {
      if (cleanSrc[(y * w + x) * 4 + 3] < 35) {
        gapL++;
        nonSkirtL = 0;
        if (gapL >= 3 && y > skirtBodyRowPx) break;
      } else if (y > skirtBodyRowPx && cxPx - x > skirtOuterGuardPx && isSkirtOuterNonCloth(x, y)) {
        nonSkirtL++;
        gapL = 0;
        if (nonSkirtL >= 2) break;
      } else {
        gapL = 0;
        nonSkirtL = 0;
        minLim = x;
      }
    }
    let gapR = 0;
    let nonSkirtR = 0;
    for (let x = cxPx; x <= Math.min(w - 1, cxPx + maxOffsetPx); x++) {
      if (cleanSrc[(y * w + x) * 4 + 3] < 35) {
        gapR++;
        nonSkirtR = 0;
        if (gapR >= 3 && y > skirtBodyRowPx) break;
      } else if (y > skirtBodyRowPx && x - cxPx > skirtOuterGuardPx && isSkirtOuterNonCloth(x, y)) {
        nonSkirtR++;
        gapR = 0;
        if (nonSkirtR >= 2) break;
      } else {
        gapR = 0;
        nonSkirtR = 0;
        maxLim = x;
      }
    }
    skirtMinX[y] = minLim;
    skirtMaxX[y] = maxLim;
  }

  // 2. Precompute clean thigh column boundaries below skirt hem (pure warm skin, never border lineart!)
  const thighZoneStartY = Math.max(0, Math.min(h - 1, Math.round((landmarks.waistY + 0.27) * h)));
  const thighTopY = new Int32Array(w).fill(-1);
  for (let x = 0; x < w; x++) {
    if (Math.abs(x / w - cx) > hw * 2.15) continue;
    for (let y = thighZoneStartY; y < h; y++) {
      const idx = (y * w + x) * 4;
      if (cleanSrc[idx + 3] <= 40) continue;
      if (cleanSrc[idx] >= 182 && cleanSrc[idx] - cleanSrc[idx + 2] >= 15) {
        thighTopY[x] = y;
        break;
      }
    }
  }

  // Sample uniform clean thigh skin tone (median of warm pixels inside thighs, ZERO border streaks!)
  let tR = 0;
  let tG = 0;
  let tB = 0;
  let tCnt = 0;
  for (let x = 0; x < w; x++) {
    const ty = thighTopY[x];
    if (ty < 0) continue;
    for (let y = ty + 4; y < Math.min(h, ty + 14); y++) {
      const idx = (y * w + x) * 4;
      if (cleanSrc[idx + 3] > 200 && isWarmSkinRgb(cleanSrc[idx], cleanSrc[idx + 1], cleanSrc[idx + 2])) {
        tR += cleanSrc[idx];
        tG += cleanSrc[idx + 1];
        tB += cleanSrc[idx + 2];
        tCnt++;
      }
    }
  }
  const thighShadowRgb: RGB =
    tCnt > 0
      ? [Math.round((tR / tCnt) * 0.92), Math.round((tG / tCnt) * 0.89), Math.round((tB / tCnt) * 0.88)]
      : [232, 204, 188];

  // 3. Full Crown-to-Temple Front Hair Bangs Dome (reads clean pin-free hairSource when provided!)
  const bangsBottomY = eyeYAvg - eyeRy * 0.48;
  const rawBangsCandidate = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ny = y / h;
    if (ny <= ahogeBottomY || ny > eyeYAvg + 0.036) continue;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const idx = p * 4;
      if (hairSource[idx + 3] === 0 || (!hasCleanPinFreeHair && accClaimedMask[p]) || browMask[p]) continue;
      const absDx = Math.abs(x / w - cx);
      if (absDx > hw * 1.48) continue;
      // Smooth continuous arched crown wrapping gracefully down outer temples (no flat horizontal knife cut)
      const bangCurveY = bangsBottomY + Math.pow(absDx / Math.max(0.05, hw), 1.85) * 0.038;
      if (ny > Math.min(eyeYAvg + 0.034, bangCurveY)) continue;

      const r = hairSource[idx];
      const g = hairSource[idx + 1];
      const b = hairSource[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const dHair = minColorDist(r, g, b, hairPalette);
      const dOutfit = minColorDist(r, g, b, outfitPalette);
      const hairAffinity = smooth01(-40, 40, dOutfit - dHair);
      const skinPx = isWarmSkinRgb(r, g, b) || (r > 188 && r - b >= 14 && lum > 0.54);
      // Guard: exclude lower/outer orbital sclera crescents without cutting outer forehead bangs
      const inEyeOrbL = Math.hypot((x / w - (landmarks.eyeL[0] - eyeRx * 0.10)) / (eyeRx * 1.18), (ny - landmarks.eyeL[1]) / (eyeRy * 1.06)) <= 1.0;
      const inEyeOrbR = Math.hypot((x / w - (landmarks.eyeR[0] + eyeRx * 0.10)) / (eyeRx * 1.18), (ny - landmarks.eyeR[1]) / (eyeRy * 1.06)) <= 1.0;
      const maxC = Math.max(r, g, b);
      const satPx = maxC > 0 ? (maxC - Math.min(r, g, b)) / maxC : 0;
      if ((inEyeOrbL || inEyeOrbR) && lum > 0.72 && satPx < 0.15 && ny >= eyeYAvg - eyeRy * 0.42) continue;

      const inBrowRow = Math.abs(ny - (eyeYAvg - eyeRy * 1.56)) <= 0.013 && absDx >= hw * 0.10 && absDx <= hw * 0.92;
      if (inBrowRow && lum < 0.68) continue;
      const nearForeheadArch = ny >= bangsBottomY - 0.042 && absDx < hw * 0.96;
      if (nearForeheadArch && lum < 0.60) continue;
      const isCrownOutline = !skinPx && lum < 0.54 && ny < eyeYAvg - eyeRy * 2.15;
      const isCoolHairTint = !skinPx && lum >= 0.54 && (hairAffinity > 0.18 || lum > 0.68 || (b >= r + 3 && lum >= 0.48));
      if (ny <= ahogeBottomY + 0.056 || isCrownOutline || isCoolHairTint) {
        rawBangsCandidate[p] = 1;
      }
    }
  }

  // 3x3 morphological cleanup + dark fringe dot purge along bangs lower arch
  const cleanBangsMask = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const ny = y / h;
    if (ny <= ahogeBottomY || ny > eyeYAvg + 0.034) continue;
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      let cnt = 0;
      let brightHairNeighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const np = (y + dy) * w + (x + dx);
          if (rawBangsCandidate[np]) {
            cnt++;
            const ni = np * 4;
            const nLum = (hairSource[ni] * 0.299 + hairSource[ni + 1] * 0.587 + hairSource[ni + 2] * 0.114) / 255;
            if (nLum >= 0.60) brightHairNeighbors++;
          }
        }
      }
      const pi = p * 4;
      const pLum = (hairSource[pi] * 0.299 + hairSource[pi + 1] * 0.587 + hairSource[pi + 2] * 0.114) / 255;
      if (rawBangsCandidate[p]) {
        const keepDarkFringe = ny < eyeYAvg - eyeRy * 1.9 || pLum >= 0.58 || (pLum >= 0.53 && brightHairNeighbors >= 6);
        cleanBangsMask[p] = cnt >= 4 && keepDarkFringe ? 1 : 0;
      } else if (cnt >= 6 && pLum >= 0.60) {
        cleanBangsMask[p] = 1;
      }
    }
  }

  // 3b. Extract clean front hair strata directly from hairSource (preserving crisp pin-free curls even under accStarL/R!)
  const sideTopArchAt = (absDx: number): number =>
    eyeYAvg - 0.026 - smooth01(hw * 0.85, hw * 1.40, absDx) * 0.022;
  const sideMaxBottomY = Math.min(landmarks.waistY - 0.05, landmarks.chinY + 0.158);
  const brightHairCharacter =
    hairPalette.length > 0 &&
    (hairPalette[0][0] * 0.299 + hairPalette[0][1] * 0.587 + hairPalette[0][2] * 0.114) / 255 > 0.68;

  const isFrontChestCurlPixel = (
    r: number,
    g: number,
    b: number,
    lum: number,
    ny: number,
    absDx: number,
    buf: Uint8ClampedArray,
    x: number,
    y: number
  ): boolean => {
    // True aqua/teal dyed chest tips have crisp green uplift g-r >= 18 (not muted slate-grey shadow where g-r <= 16!)
    const tealTip = lum >= 0.34 && g >= r + 18 && b >= r + 18 && !(b - g >= 12 && r < 105 && lum < 0.45);
    if (ny <= eyeYAvg + 0.015) {
      return lum >= 0.44 && r - b <= 10;
    }
    if (!brightHairCharacter) {
      return (lum >= 0.46 || tealTip || (lum < 0.46 && absDx <= hw * 1.18)) && r - b <= 12;
    }
    // Above lower tips, keep continuous cool silver strand (never warm cream blouse where r-b>=12); below chinY+0.13 keep vivid teal hair tips!
    if (ny > landmarks.chinY + 0.09) {
      if (tealTip) return true;
      if (ny <= landmarks.chinY + 0.132 && lum >= 0.58 && b >= r - 5 && r - b <= 6) return true;
      return false;
    }
    if (lum >= 0.56 && b >= r - 6 && r - b <= 6) return true;
    if (tealTip) return true;
    if (lum < 0.48) {
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dxPx = -2; dxPx <= 2; dxPx++) {
          const xx = x + dxPx;
          if (xx < 0 || xx >= w) continue;
          const ni = (yy * w + xx) * 4;
          if (buf[ni + 3] < 40) continue;
          const nr = buf[ni];
          const ng = buf[ni + 1];
          const nb = buf[ni + 2];
          const nLum = (nr * 0.299 + ng * 0.587 + nb * 0.114) / 255;
          if (
            (nLum >= 0.73 && nr - nb <= 14) ||
            (nLum >= 0.36 && ng >= nr + 18 && nb >= nr + 18 && !(nb - ng >= 12 && nr < 105))
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };

  if (hasCleanPinFreeHair) {
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (!accClaimedMask[p]) continue;
        const idx = p * 4;
        const ha = hairSource[idx + 3];
        if (ha === 0) continue;
        const absDx = Math.abs(x / w - cx);
        const hr = hairSource[idx];
        const hg = hairSource[idx + 1];
        const hb = hairSource[idx + 2];
        const hLum = (hr * 0.299 + hg * 0.587 + hb * 0.114) / 255;
        const hSkin = isWarmSkinRgb(hr, hg, hb) || (hr > 180 && hr - hb >= 14 && hLum > 0.55);
        const sideArchTop = sideTopArchAt(absDx);
        if (cleanBangsMask[p]) {
          bangs[idx] = hr; bangs[idx + 1] = hg; bangs[idx + 2] = hb; bangs[idx + 3] = ha;
          if (ny >= sideArchTop && absDx >= hw * 0.72 && absDx <= hw * 1.38 && !hSkin && isFrontChestCurlPixel(hr, hg, hb, hLum, ny, absDx, hairSource, x, y)) {
            const side = x / w < cx ? sideHairL : sideHairR;
            side[idx] = hr; side[idx + 1] = hg; side[idx + 2] = hb; side[idx + 3] = ha;
          }
        } else {
          const chestT = smooth01(landmarks.chinY - 0.015, landmarks.chinY + 0.045, ny);
          const pinMinDx = hw * (0.76 * (1 - chestT) + 0.64 * chestT);
          const pinMaxDx = hw * (1.36 * (1 - chestT) + 1.18 * chestT);
          if (ny >= sideArchTop && ny <= sideMaxBottomY && absDx >= pinMinDx && absDx <= pinMaxDx && !hSkin && isFrontChestCurlPixel(hr, hg, hb, hLum, ny, absDx, hairSource, x, y)) {
            const side = x / w < cx ? sideHairL : sideHairR;
            side[idx] = hr; side[idx + 1] = hg; side[idx + 2] = hb; side[idx + 3] = ha;
          }
        }
      }
    }
  }

  // Trace exact V-jawline outer boundary so headBase never hangs square pink shelves beside the neck!
  const jawMinX = new Int32Array(h).fill(-1);
  const jawMaxX = new Int32Array(h).fill(-1);
  const jawScanEnd = Math.min(h - 1, Math.ceil((landmarks.chinY + 0.005) * h));
  for (let y = Math.max(0, Math.floor(eyeYAvg * h)); y <= jawScanEnd; y++) {
    const ny = y / h;
    const chinFactor = Math.max(0, (ny - landmarks.mouth[1]) / Math.max(0.02, landmarks.chinY - landmarks.mouth[1]));
    const fallbackHalf = Math.max(0.006, hw * (1.02 * Math.sqrt(Math.max(0, 1 - Math.min(1, chinFactor) ** 1.75))));
    const centerPx = Math.round(cx * w);
    const maxSpanPx = Math.round(fallbackHalf * 1.04 * w);
    let jL = Math.max(0, centerPx - maxSpanPx);
    let jR = Math.min(w - 1, centerPx + maxSpanPx);
    if (ny >= landmarks.mouth[1] - 0.008) {
      for (const sgn of [-1, 1]) {
        let hitEdge = -1;
        let sawWarmCenter = false;
        for (let d = 0; d <= maxSpanPx; d++) {
          const x = centerPx + sgn * d;
          if (x < 0 || x >= w) break;
          const si = (y * w + x) * 4;
          const lumPx = (cleanSrc[si] * 0.299 + cleanSrc[si + 1] * 0.587 + cleanSrc[si + 2] * 0.114) / 255;
          if (cleanSrc[si + 3] > 80 && lumPx > 0.72) sawWarmCenter = true;
          if (sawWarmCenter && cleanSrc[si + 3] > 80 && lumPx < 0.62) {
            hitEdge = x + sgn * 1;
            break;
          }
        }
        if (hitEdge >= 0) {
          if (sgn < 0) jL = Math.max(jL, hitEdge);
          else jR = Math.min(jR, hitEdge);
        }
      }
    }
    jawMinX[y] = jL;
    jawMaxX[y] = jR;
  }

  // Trace exact cap-sleeve dark navy cuff boundary strictly along outer sleeve columns (absDx >= hw * 1.34)
  const armCuffY = [new Int32Array(w).fill(Math.round(elbowCuffY * h)), new Int32Array(w).fill(Math.round(elbowCuffY * h))];
  const cuffScanTop = Math.max(0, Math.floor((elbowCuffY - 0.042) * h));
  const cuffScanBot = Math.min(h - 1, Math.ceil((elbowCuffY + 0.018) * h));
  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const sgn = sIdx === 0 ? -1 : 1;
    const xStart = sgn < 0 ? Math.max(0, Math.floor((cx - hw * 2.8) * w)) : Math.min(w - 1, Math.floor((cx + hw * 1.34) * w));
    const xEnd = sgn < 0 ? Math.max(0, Math.ceil((cx - hw * 1.34) * w)) : Math.min(w - 1, Math.ceil((cx + hw * 2.8) * w));
    for (let x = xStart; x <= xEnd; x++) {
      let lastNavyY = -1;
      for (let y = cuffScanTop; y <= cuffScanBot; y++) {
        const si = (y * w + x) * 4;
        if (cleanSrc[si + 3] < 80) continue;
        const r = cleanSrc[si];
        const g = cleanSrc[si + 1];
        const b = cleanSrc[si + 2];
        const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        if ((b > r + 8 && b - g >= 10 && r < 115 && lum < 0.48) || (lum < 0.34 && r >= b - 4)) {
          lastNavyY = y;
        }
      }
      if (lastNavyY >= 0) {
        armCuffY[sIdx][x] = Math.min(h - 1, lastNavyY + 1);
      } else {
        const armProgress = Math.max(0, Math.min(1, (Math.abs(x / w - cx) - hw * 1.34) / (hw * 1.2)));
        armCuffY[sIdx][x] = Math.round((elbowCuffY - armProgress * 0.022) * h);
      }
    }
  }

  // Precompute true blazer torso bounds (keeps full cap-sleeve AND lower blazer jacket hem cleanly down to waist!)
  const torsoOuterLimitX = new Int32Array(h).fill(-1);
  const torsoTopLim = landmarks.chinY - 0.005;
  const armStartYLim = elbowCuffY - 0.042;
  for (let y = Math.max(0, Math.floor(torsoTopLim * h)); y <= Math.min(h - 1, waistPx + 4); y++) {
    const ny = y / h;
    const capSleeveMaxY = elbowCuffY + 0.006;
    const blazerHemMaxY = elbowCuffY + 0.036;
    const rawTorsoHalfW =
      ny <= capSleeveMaxY
        ? hw * (1.16 + Math.max(0, ny - torsoTopLim) * 7.2)
        : ny <= blazerHemMaxY
          ? hw * 1.48
          : hw * (1.28 + Math.max(0, ny - blazerHemMaxY) * 1.5);
    let maxDistPx = Math.round(rawTorsoHalfW * w);
    const minShoulderScanPx = Math.round(hw * 1.05 * w);
    if (ny <= capSleeveMaxY && maxDistPx > minShoulderScanPx) {
      let rowMinOut = maxDistPx;
      for (const sgn of [-1, 1]) {
        let boundPx = minShoulderScanPx;
        for (let dxPx = maxDistPx; dxPx >= minShoulderScanPx; dxPx--) {
          const sx = Math.round(cx * w) + sgn * dxPx;
          if (sx < 0 || sx >= w) continue;
          const si = (y * w + sx) * 4;
          if (cleanSrc[si + 3] < 40) continue;
          const sr = cleanSrc[si];
          const sg = cleanSrc[si + 1];
          const sb = cleanSrc[si + 2];
          const sLum = (sr * 0.299 + sg * 0.587 + sb * 0.114) / 255;
          const sNavy = sb > sr + 8 && sb - sg >= 12 && sr < 115 && sLum < 0.48;
          const isOuterShoulderInk = sNavy || (sLum < 0.48 && !(sg >= sr + 6 && sb >= sr + 8));
          if (isOuterShoulderInk) {
            boundPx = Math.min(maxDistPx, dxPx + 1);
            break;
          }
        }
        rowMinOut = Math.min(rowMinOut, boundPx);
      }
      maxDistPx = Math.max(minShoulderScanPx, rowMinOut);
    } else if (ny <= blazerHemMaxY) {
      // Follow outer dark blazer hem contour smoothly past cap-sleeve cuff down to waist jacket bottom
      for (const sgn of [-1, 1]) {
        let boundPx = maxDistPx;
        for (let dxPx = maxDistPx; dxPx >= Math.round(hw * 1.15 * w); dxPx--) {
          const sx = Math.round(cx * w) + sgn * dxPx;
          if (sx < 0 || sx >= w) continue;
          const si = (y * w + sx) * 4;
          if (cleanSrc[si + 3] < 40) continue;
          const sr = cleanSrc[si];
          const sg = cleanSrc[si + 1];
          const sb = cleanSrc[si + 2];
          const sLum = (sr * 0.299 + sg * 0.587 + sb * 0.114) / 255;
          if ((sb > sr + 8 && sb - sg >= 10 && sr < 115 && sLum < 0.48) || (sLum < 0.46 && sr >= sb - 4)) {
            boundPx = Math.min(maxDistPx, dxPx + 1);
            break;
          }
        }
        maxDistPx = Math.min(maxDistPx, boundPx);
      }
    }
    torsoOuterLimitX[y] = maxDistPx;
  }

  // Precompute exact sleeve-contour bounds per arm (walks outward inside ink outline, stops cleanly before outer cyan/grey back hair!)
  const armMinX = [new Int32Array(h).fill(w), new Int32Array(h).fill(w)];
  const armMaxX = [new Int32Array(h).fill(-1), new Int32Array(h).fill(-1)];
  for (let y = Math.max(0, Math.floor(armStartYLim * h)); y <= Math.min(h - 1, Math.ceil((landmarks.waistY + 0.16) * h)); y++) {
    const ny = y / h;
    const armAxisX = hw * (1.72 + Math.max(0, ny - elbowCuffY) * 3.85);
    const armSearchHalfW = hw * 0.72;
    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const sgn = sIdx === 0 ? -1 : 1;
      const expectedX = Math.round((cx + sgn * armAxisX) * w);
      const xLo = Math.max(0, Math.round((cx + sgn * armAxisX - armSearchHalfW) * w));
      const xHi = Math.min(w - 1, Math.round((cx + sgn * armAxisX + armSearchHalfW) * w));
      let seedX = -1;
      let bestSeedDist = 9999;
      for (let x = xLo; x <= xHi; x++) {
        const si = (y * w + x) * 4;
        if (cleanSrc[si + 3] < 80) continue;
        const r = cleanSrc[si];
        const g = cleanSrc[si + 1];
        const b = cleanSrc[si + 2];
        const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        const isNavy = b > r + 8 && b - g >= 12 && r < 115 && lum < 0.48;
        const isCreamArm = r - b >= 4 && lum >= 0.54;
        const isSkinArm = isWarmSkinRgb(r, g, b);
        const isCuffStripe = ny > landmarks.waistY + 0.08 && lum >= 0.55;
        if (isCreamArm || isNavy || isSkinArm || isCuffStripe) {
          const d = Math.abs(x - expectedX);
          if (d < bestSeedDist) {
            bestSeedDist = d;
            seedX = x;
          }
        }
      }
      if (seedX < 0) continue;
      let lEdge = seedX;
      let rEdge = seedX;
      let lastCreamLeft = seedX;
      let lastCreamRight = seedX;
      for (const dir of [-1, 1]) {
        let xCur = seedX;
        let darkBorderSeen = false;
        let hairRun = 0;
        const limX = dir < 0 ? Math.max(0, seedX - Math.round(hw * 0.95 * w)) : Math.min(w - 1, seedX + Math.round(hw * 0.95 * w));
        while (dir < 0 ? xCur >= limX : xCur <= limX) {
          const si = (y * w + xCur) * 4;
          if (cleanSrc[si + 3] < 25) break;
          const r = cleanSrc[si];
          const g = cleanSrc[si + 1];
          const b = cleanSrc[si + 2];
          const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
          const isNavy = b > r + 8 && b - g >= 12 && r < 115 && lum < 0.48;
          const isCuffStripePx = ny > landmarks.waistY + 0.08 && g - r <= 4 && b - g >= 6 && lum >= 0.48 && lum < 0.80;
          const isCreamOrSkin = isWarmSkinRgb(r, g, b) || (r - b >= 2 && lum >= 0.54) || isNavy || isCuffStripePx || (ny > landmarks.waistY + 0.08 && lum >= 0.55);
          const isTealOrSilverHair = !isWarmSkinRgb(r, g, b) && !isNavy && !isCuffStripePx && ((g >= r + 6 && b >= r + 8) || (lum >= 0.62 && b >= r + 2));
          if (isCreamOrSkin) {
            if (dir < 0) lastCreamLeft = xCur;
            else lastCreamRight = xCur;
          }
          if (lum < 0.50 && !isWarmSkinRgb(r, g, b)) {
            darkBorderSeen = true;
            hairRun = 0;
          } else if (darkBorderSeen && isTealOrSilverHair) {
            // Check 5px lookahead: if navy cuff or warm cream/skin resumes, this is a wrist stripe, NOT outer hair!
            let clothResumes = false;
            for (let k = 1; k <= 5; k++) {
              const lx = xCur + dir * k;
              if (lx < 0 || lx >= w) break;
              const li = (y * w + lx) * 4;
              if (cleanSrc[li + 3] < 25) break;
              const lr = cleanSrc[li];
              const lg = cleanSrc[li + 1];
              const lb = cleanSrc[li + 2];
              const lLum = (lr * 0.299 + lg * 0.587 + lb * 0.114) / 255;
              const lNavy = lb > lr + 8 && lb - lg >= 12 && lr < 115 && lLum < 0.48;
              if (lNavy || isWarmSkinRgb(lr, lg, lb) || (lr - lb >= 5 && lLum >= 0.56)) {
                clothResumes = true;
                break;
              }
            }
            if (clothResumes) {
              hairRun = 0;
            } else {
              hairRun++;
              if (hairRun >= 2) {
                if (dir < 0) lEdge = Math.max(xCur + 1, lastCreamLeft - 3);
                else rEdge = Math.min(xCur - 1, lastCreamRight + 3);
                break;
              }
            }
          } else {
            hairRun = 0;
          }
          if (dir < 0) lEdge = Math.max(xCur, lastCreamLeft - 3);
          else rEdge = Math.min(xCur, lastCreamRight + 3);
          xCur += dir;
        }
      }
      armMinX[sIdx][y] = lEdge;
      armMaxX[sIdx][y] = rEdge;
    }
  }

  // 4. Strict Single-Owner Pixel Partition across all anatomical layers
  for (let y = 0; y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const idx = p * 4;
      const a = cleanSrc[idx + 3];
      if (a === 0 || accClaimedMask[p]) continue;

      const nx = x / w;
      const dx = nx - cx;
      const absDx = Math.abs(dx);
      const r = cleanSrc[idx];
      const g = cleanSrc[idx + 1];
      const b = cleanSrc[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;

      const dHair = minColorDist(r, g, b, hairPalette);
      const dOutfit = minColorDist(r, g, b, outfitPalette);
      const hairAffinity = smooth01(-40, 40, dOutfit - dHair);
      const skinPixel = isWarmSkinRgb(r, g, b) || (r > 180 && r - b >= 14 && lum > 0.55);
      const isNavyCloth = b > r + 8 && b - g >= 12 && r < 115 && lum < 0.48;
      const tealOrCoolHair = !skinPixel && !isNavyCloth && lum >= 0.42 && g >= r + 9 && b >= r + 12;

      const put = (dst: Uint8ClampedArray) => {
        dst[idx] = r;
        dst[idx + 1] = g;
        dst[idx + 2] = b;
        dst[idx + 3] = a;
      };

      // A. Ahoge (crown cowlick cleanly above dome)
      if (ny <= ahogeBottomY && absDx < hw * 0.92) {
        put(ahoge);
        continue;
      }

      // B. Unified Front Hair Bangs ONLY (and cross-copy outer temple arch feather overlap into sideHair)
      const sideArchTop = sideTopArchAt(absDx);
      if (cleanBangsMask[p]) {
        const dstSrc = hairSource;
        bangs[idx] = dstSrc[idx];
        bangs[idx + 1] = dstSrc[idx + 1];
        bangs[idx + 2] = dstSrc[idx + 2];
        bangs[idx + 3] = dstSrc[idx + 3];
        if (ny >= sideArchTop && absDx >= hw * 0.80 && absDx <= hw * 1.44 && !skinPixel && isFrontChestCurlPixel(r, g, b, lum, ny, absDx, cleanSrc, x, y)) {
          const side = dx < 0 ? sideHairL : sideHairR;
          side[idx] = dstSrc[idx];
          side[idx + 1] = dstSrc[idx + 1];
          side[idx + 2] = dstSrc[idx + 2];
          side[idx + 3] = dstSrc[idx + 3];
        }
        continue;
      }

      // C. Solid Side-locks (covers both left & right lapel chest curls 0.64*hw..1.18*hw cleanly)
      const sideEdgeT = smooth01(landmarks.chinY - 0.025, landmarks.chinY + 0.045, ny);
      const sideInnerMinDx = hw * (0.76 * (1 - sideEdgeT) + 0.64 * sideEdgeT);
      const sideOuterMaxDx = hw * (1.36 * (1 - sideEdgeT) + 1.18 * sideEdgeT);
      const isWarmBlouseWhite = r - b >= 14 && lum > 0.72;
      const sideHairBodyPixel =
        !skinPixel &&
        !isNavyCloth &&
        !isWarmBlouseWhite &&
        isFrontChestCurlPixel(r, g, b, lum, ny, absDx, cleanSrc, x, y);
      if (
        ny >= sideArchTop &&
        ny <= sideMaxBottomY &&
        absDx >= sideInnerMinDx &&
        absDx <= sideOuterMaxDx &&
        sideHairBodyPixel
      ) {
        const side = dx < 0 ? sideHairL : sideHairR;
        side[idx] = hairSource[idx];
        side[idx + 1] = hairSource[idx + 1];
        side[idx + 2] = hairSource[idx + 2];
        side[idx + 3] = hairSource[idx + 3];
        continue;
      }

      // D. Neck (true exposed neck skin + dark outer neck contour lines all the way up under jawline)
      const isNeckInkOrSkin =
        (isWarmSkinRgb(r, g, b) && (r - g >= 11 || ny <= landmarks.chinY + 0.025)) ||
        (lum < 0.56 && r >= b && absDx >= hw * 0.27 && absDx <= hw * 0.36 && ny >= landmarks.chinY - 0.004);
      if (ny >= landmarks.chinY - 0.004 && ny <= landmarks.chinY + 0.056 && absDx <= hw * 0.36 && isNeckInkOrSkin) {
        put(neck);
        continue;
      }

      // E. Head / Face skin contour bounded strictly by traced diagonal V-jawline (zero overhanging square corners!)
      const headRad = Math.hypot(
        dx / (hw * 1.06),
        (ny - (eyeYAvg + 0.015)) / Math.max(0.08, (landmarks.chinY - ahogeBottomY) * 0.56)
      );
      const insideJawContour =
        jawMinX[y] >= 0 ? x >= jawMinX[y] && x <= jawMaxX[y] : absDx <= hw * 1.02;
      const isCoolBackHairBesideEar = !skinPixel && (b >= r + 1 || (lum >= 0.42 && r - b <= 6)) && absDx > hw * 0.40 && ny > eyeYAvg;
      if (headRad <= 0.98 && ny <= landmarks.chinY + 0.004 && insideJawContour && !isCoolBackHairBesideEar) {
        put(headBase);
        continue;
      }

      // F. Legs / Thighs below skirt hem
      if (thighTopY[x] >= 0 && y >= thighTopY[x]) {
        put(legs);
        continue;
      }

      // G. Pleated Skirt below waist (solid indigo pleats + shirt waist overlap; reject cyan/pale back-hair strips & wisps!)
      if (y >= waistPx && x >= skirtMinX[y] && x <= skirtMaxX[y]) {
        const nearWaistEdge = y < waistPx + Math.round(h * 0.04) && absDx > hw * 1.12 && lum > 0.62 && r - b <= 4;
        const skirtHairLeak =
          (absDx > hw * 1.05 && tealOrCoolHair) ||
          (lum > 0.48 && b >= r + 6 && ny < landmarks.waistY + 0.14);
        const shirtWaistCream = ny < landmarks.waistY + 0.004 && lum > 0.62 && r >= b;
        if (shirtWaistCream) {
          put(torso);
          continue;
        }
        const isWarmSleeveLeak = ny > landmarks.waistY + 0.02 && r >= b + 2 && lum >= 0.56;
        if (!nearWaistEdge && !skirtHairLeak && !isWarmSleeveLeak) {
          put(skirt);
          continue;
        }
      }

      // H. Arms / Forearms & Hands (starts cleanly below navy cap-sleeve cuff in outer sleeve corridor, NEVER grabs teal back-hair!)
      const armAxisX = hw * (1.72 + Math.max(0, ny - elbowCuffY) * 3.85);
      const isOuterHandOrWrist =
        ny > landmarks.waistY + 0.02 &&
        Math.abs(absDx - armAxisX) <= hw * 1.45 &&
        (skinPixel || isNavyCloth || (r - b >= 2 && lum >= 0.55) || lum < 0.45 || (ny > landmarks.waistY + 0.08 && lum >= 0.55));
      const armSideIdx = dx < 0 ? 0 : 1;
      const cuffCutPx = armCuffY[armSideIdx][x];
      const isArmCyanEdge = !skinPixel && !isNavyCloth && lum >= 0.34 && g >= r + 10 && b >= r + 14 && b - g <= 26;
      const inScannedSleeve =
        absDx >= hw * 1.34 &&
        y >= cuffCutPx &&
        y < armMinX[armSideIdx].length &&
        x >= armMinX[armSideIdx][y] &&
        x <= armMaxX[armSideIdx][y] &&
        !tealOrCoolHair &&
        !isArmCyanEdge &&
        (skinPixel || isNavyCloth || r - b >= 1 || lum < 0.46 || ny > landmarks.waistY + 0.05);
      if (inScannedSleeve || isOuterHandOrWrist) {
        put(dx < 0 ? armL : armR);
        continue;
      }

      // I. Torso / Shirt / Collar / Blazer Flaps (solid cloth inside traced shoulder contour; strips collar-gap back hair!)
      const torsoLimitNorm = torsoOuterLimitX[y] > 0 ? torsoOuterLimitX[y] / w : hw * 1.28;
      const isCreamShirt = lum > 0.60 && r >= b + 2 && !tealOrCoolHair;
      const isCollarBackHair =
        !skinPixel &&
        !isNavyCloth &&
        (tealOrCoolHair ||
          (absDx > hw * 0.55 &&
            ny < landmarks.chinY + 0.10 &&
            ((lum >= 0.25 && g >= r + 4 && b >= r + 6) || (lum >= 0.42 && b >= r + 3))));
      if (
        ny >= torsoTopLim &&
        y <= waistPx + 4 &&
        absDx <= torsoLimitNorm &&
        !isCollarBackHair
      ) {
        put(torso);
        continue;
      }

      // Guard remaining outfit/sleeve/skin boundary pixels inside body envelope
      if (ny >= torsoTopLim && !tealOrCoolHair && (skinPixel || isNavyCloth || isCreamShirt)) {
        if (y >= waistPx) {
          put(skirt);
        } else if (absDx <= torsoLimitNorm) {
          put(torso);
        } else if (ny > landmarks.waistY + 0.02) {
          put(dx < 0 ? armL : armR);
        }
        continue;
      }

      // J. Remaining back hair ONLY (pearl/silver/cyan hair locks & outlines behind head, neck, torso, sleeves)
      put(hairBack);
    }
  }

  // 4. Clean Feathered Forehead & Temple Skin Under-Fill (soft scalp fade, natural skin blending)
  const fhBlendTop = bangsBottomY - 0.016;
  const fhBlendBot = bangsBottomY + 0.008;
  for (let y = Math.floor((ahogeBottomY + 0.035) * h); y <= Math.ceil((landmarks.chinY - 0.015) * h); y++) {
    const ny = y / h;
    const upperWarmFade = 1 - smooth01(fhBlendTop, fhBlendBot, ny);
    for (let x = 0; x < w; x++) {
      const dx = x / w - cx;
      const idx = (y * w + x) * 4;
      const skullEllipse = Math.hypot(
        dx / (hw * 1.06),
        (ny - (eyeYAvg + 0.012)) / Math.max(0.08, (landmarks.chinY - ahogeBottomY) * 0.56)
      );
      if (skullEllipse > 0.97) continue;
      const scalpFeather = 1 - smooth01(0.84, 0.97, skullEllipse);

      if (headBase[idx + 3] > 200) {
        if (upperWarmFade > 0.01 && ny >= fhBlendTop - 0.006) {
          const lumPx = (headBase[idx] * 0.299 + headBase[idx + 1] * 0.587 + headBase[idx + 2] * 0.114) / 255;
          if (lumPx > 0.72) {
            const softW = upperWarmFade * 0.45;
            headBase[idx] = Math.round(headBase[idx] * (1 - softW) + fallbackSkin[0] * softW);
            headBase[idx + 1] = Math.round(headBase[idx + 1] * (1 - softW) + fallbackSkin[1] * softW);
            headBase[idx + 2] = Math.round(headBase[idx + 2] * (1 - softW) + fallbackSkin[2] * softW);
          }
        }
        continue;
      }
      if (bangs[idx + 3] < 30 && sideHairL[idx + 3] < 30 && sideHairR[idx + 3] < 30) continue;
      const fillAlpha = Math.round(255 * scalpFeather);
      if (fillAlpha > headBase[idx + 3]) {
        headBase[idx] = fallbackSkin[0];
        headBase[idx + 1] = fallbackSkin[1];
        headBase[idx + 2] = fallbackSkin[2];
        headBase[idx + 3] = fillAlpha;
      }
    }
  }

  // Smooth feathered temple taper along outer bangs transition so bangs blend seamlessly into side-locks (zero horizontal knife-cut!)
  for (let y = Math.floor((bangsBottomY - 0.008) * h); y <= Math.ceil((eyeYAvg + 0.036) * h); y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const absDx = Math.abs(x / w - cx);
      if (absDx < hw * 0.80) continue;
      const idx = (y * w + x) * 4 + 3;
      if (bangs[idx] > 0) {
        const bangCurveY = Math.min(eyeYAvg + 0.034, bangsBottomY + Math.pow(absDx / Math.max(0.05, hw), 1.85) * 0.038);
        const fade = 1 - smooth01(bangCurveY - 0.032, bangCurveY, ny);
        bangs[idx] = Math.round(bangs[idx] * fade);
      }
    }
  }

  // Feather side-lock roots smoothly along the curved temple arch (zero flat horizontal cut line!)
  dilateIntoOccludedMask(
    sideHairL,
    w,
    h,
    14,
    bangs,
    Math.max(0, Math.floor((eyeYAvg - 0.048) * h)),
    Math.ceil((eyeYAvg + 0.025) * h)
  );
  dilateIntoOccludedMask(
    sideHairR,
    w,
    h,
    14,
    bangs,
    Math.max(0, Math.floor((eyeYAvg - 0.048) * h)),
    Math.ceil((eyeYAvg + 0.025) * h)
  );
  for (const sideBuf of [sideHairL, sideHairR]) {
    for (let y = Math.max(0, Math.floor((eyeYAvg - 0.06) * h)); y <= Math.min(h - 1, Math.ceil((eyeYAvg + 0.02) * h)); y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4 + 3;
        if (sideBuf[idx] === 0) continue;
        const absDx = Math.abs(x / w - cx);
        const topArch = sideTopArchAt(absDx);
        const archFade = smooth01(topArch - 0.012, topArch + 0.018, ny);
        sideBuf[idx] = Math.round(sideBuf[idx] * archFade);
      }
    }
  }
  // Seal micro interior gaps inside front chest locks and torso cloth so outlines never look hollow
  closeTinyInteriorHoles(sideHairL, w, h, 4);
  closeTinyInteriorHoles(sideHairR, w, h, 4);
  closeTinyInteriorHoles(torso, w, h, 4);
  // Purge stray disconnected hair-outline slivers alongside sleeves/skirt and detached blazer bits from side-locks
  removeSmallIslands(armL, w, h, 260);
  removeSmallIslands(armR, w, h, 260);
  removeSmallIslands(torso, w, h, 280);
  removeSmallIslands(skirt, w, h, 280);
  removeSmallIslands(bangs, w, h, 120);
  removeSmallIslands(sideHairL, w, h, 110, (landmarks.chinY + 0.08) * h);
  removeSmallIslands(sideHairR, w, h, 110, (landmarks.chinY + 0.08) * h);
  // Strip thin dangling back-hair outlines & cyan tips clinging to waist/hips/sleeves so lifting hair leaves ZERO ghost lines!
  stripThinHairFilaments(skirt, w, h, waistPx - 6, h - 1, Math.max(3, Math.round(w * 0.0035)));
  stripThinHairFilaments(armL, w, h, Math.floor((elbowCuffY - 0.02) * h), Math.ceil((landmarks.waistY + 0.14) * h), Math.max(3, Math.round(w * 0.0035)));
  stripThinHairFilaments(armR, w, h, Math.floor((elbowCuffY - 0.02) * h), Math.ceil((landmarks.waistY + 0.14) * h), Math.max(3, Math.round(w * 0.0035)));
  stripThinHairFilaments(torso, w, h, Math.floor((collarY + 0.06) * h), waistPx + 6, Math.max(3, Math.round(w * 0.0035)));

  // Strip any stray white collar/shirt pixels from raw neck layer while preserving true tapered neck silhouette + ink lines
  for (let y = 0; y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (neck[idx + 3] === 0) continue;
      const nr = neck[idx];
      const ng = neck[idx + 1];
      const nb = neck[idx + 2];
      const nLum = (nr * 0.299 + ng * 0.587 + nb * 0.114) / 255;
      const isCollarCream = nr - ng <= 10 && nr > 215;
      const isInkBorder = nLum < 0.58 && nr >= nb;
      if (ny > landmarks.chinY + 0.018 && (isCollarCream || (!isWarmSkinRgb(nr, ng, nb) && !isInkBorder))) {
        neck[idx + 3] = 0;
      }
    }
  }
  const neckMaxHalfW = hw * 0.35;
  // Clear anything outside natural neck silhouette & trace row-wise bounds for seamless under-chin extension
  const neckRowL = new Int32Array(h).fill(w);
  const neckRowR = new Int32Array(h).fill(-1);
  let refTopY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const absDx = Math.abs(x / w - cx);
      const idx = (y * w + x) * 4;
      if (neck[idx + 3] > 0 && absDx > neckMaxHalfW) {
        neck[idx + 3] = 0;
      } else if (neck[idx + 3] > 80) {
        if (x < neckRowL[y]) neckRowL[y] = x;
        if (x > neckRowR[y]) neckRowR[y] = x;
      }
    }
    if (refTopY < 0 && y / h >= landmarks.chinY + 0.014 && neckRowR[y] - neckRowL[y] >= hw * 0.36 * w) {
      refTopY = y;
    }
  }
  // Sample true exposed mid-lower neck skin tone so upper under-chin extension blends with ZERO horizontal band step!
  let nSumR = 0, nSumG = 0, nSumB = 0, nCnt = 0;
  const nSampleY0 = Math.max(0, Math.floor((landmarks.chinY + 0.016) * h));
  const nSampleY1 = Math.min(h - 1, Math.ceil(Math.min(collarY + 0.006, landmarks.chinY + 0.040) * h));
  for (let y = nSampleY0; y <= nSampleY1; y++) {
    for (let x = Math.max(0, Math.floor((cx - hw * 0.22) * w)); x <= Math.min(w - 1, Math.ceil((cx + hw * 0.22) * w)); x++) {
      const i = (y * w + x) * 4;
      if (neck[i + 3] < 200) continue;
      const r = neck[i], g = neck[i + 1], b = neck[i + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      if (isWarmSkinRgb(r, g, b) && lum > 0.55 && lum < 0.94) {
        nSumR += r; nSumG += g; nSumB += b; nCnt++;
      }
    }
  }
  const trueNeckTone: RGB =
    nCnt >= 20
      ? [Math.round(nSumR / nCnt), Math.round(nSumG / nCnt), Math.round(nSumB / nCnt)]
      : sampleSkinRingColor(
          externalOverrides?.inpaintedFaceRgba ?? src,
          w,
          h,
          cx * w,
          (landmarks.chinY + 0.022) * h,
          [Math.round(fallbackSkin[0] * 0.92), Math.round(fallbackSkin[1] * 0.80), Math.round(fallbackSkin[2] * 0.76)]
        );

  // Clean jagged cream collar remnants off bottom of neck layer (opaque torso owns crisp collar cleanly)
  for (let y = Math.floor((landmarks.chinY + 0.022) * h); y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (neck[i + 3] === 0) continue;
      const r = neck[i], g = neck[i + 1], b = neck[i + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      if (!isWarmSkinRgb(r, g, b) && lum > 0.62) {
        neck[i + 3] = 0;
      }
    }
  }

  // Measure real artist neck left/right dark-brown outline X positions & ink color (eliminates width step & missing upper ink!)
  let inkSumL = 0, inkCntL = 0, inkSumR = 0, inkCntR = 0;
  let inkR = 0, inkG = 0, inkB = 0, inkColorCnt = 0;
  const inkScanY0 = Math.max(0, Math.floor((landmarks.chinY + 0.006) * h));
  const inkScanY1 = Math.min(h - 1, Math.ceil((landmarks.chinY + 0.020) * h));
  const midPx = Math.round(cx * w);
  for (let y = inkScanY0; y <= inkScanY1; y++) {
    let bestXL = -1, bestLumL = 0.50;
    let bestXR = -1, bestLumR = 0.50;
    for (let x = midPx - Math.round(hw * 0.22 * w); x >= Math.max(0, midPx - Math.round(hw * 0.38 * w)); x--) {
      const i = (y * w + x) * 4;
      if (neck[i + 3] < 160) continue;
      const lum = (neck[i] * 0.299 + neck[i + 1] * 0.587 + neck[i + 2] * 0.114) / 255;
      if (lum < bestLumL) {
        bestLumL = lum;
        bestXL = x;
      }
    }
    for (let x = midPx + Math.round(hw * 0.22 * w); x <= Math.min(w - 1, midPx + Math.round(hw * 0.38 * w)); x++) {
      const i = (y * w + x) * 4;
      if (neck[i + 3] < 160) continue;
      const lum = (neck[i] * 0.299 + neck[i + 1] * 0.587 + neck[i + 2] * 0.114) / 255;
      if (lum < bestLumR) {
        bestLumR = lum;
        bestXR = x;
      }
    }
    if (bestXL >= 0) {
      const il = (y * w + bestXL) * 4;
      inkSumL += bestXL; inkCntL++;
      inkR += neck[il]; inkG += neck[il + 1]; inkB += neck[il + 2]; inkColorCnt++;
    }
    if (bestXR >= 0) {
      const ir = (y * w + bestXR) * 4;
      inkSumR += bestXR; inkCntR++;
      inkR += neck[ir]; inkG += neck[ir + 1]; inkB += neck[ir + 2]; inkColorCnt++;
    }
  }
  const realNeckL = inkCntL >= 3 ? inkSumL / inkCntL : (cx - hw * 0.322) * w;
  const realNeckR = inkCntR >= 3 ? inkSumR / inkCntR : (cx + hw * 0.322) * w;
  const neckHalfPx = Math.max(8, (realNeckR - realNeckL) * 0.5);
  const neckCenterPx = (realNeckL + realNeckR) * 0.5;
  const neckInkRgb: RGB =
    inkColorCnt >= 4
      ? [Math.round(inkR / inkColorCnt), Math.round(inkG / inkColorCnt), Math.round(inkB / inkColorCnt)]
      : [78, 50, 44];
  const inkStrokeHalfPx = Math.max(1.3, Math.min(2.6, w * 0.00145));

  // Smooth continuous vertical neck fill + consistent dark outer contour lines up behind jawline (ZERO width step or missing ink!)
  const upTop = Math.max(0, Math.floor((landmarks.chinY - 0.026) * h));
  const blendBot = Math.min(h - 1, Math.ceil((landmarks.chinY + 0.036) * h));
  const spanL = Math.max(0, Math.floor(realNeckL - inkStrokeHalfPx - 6));
  const spanR = Math.min(w - 1, Math.ceil(realNeckR + inkStrokeHalfPx + 6));
  for (let y = upTop; y <= blendBot; y++) {
    const ny = y / h;
    const vAlphaFade = smooth01(upTop, Math.min(blendBot, upTop + 8), y);
    const chinDist = smooth01(landmarks.chinY - 0.002, landmarks.chinY + 0.034, ny);
    // Gentle warm under-chin ambient occlusion decaying continuously into exact exposed neck tone
    const shadeMul = 0.90 + 0.10 * chinDist;
    const gradR = Math.round(trueNeckTone[0] * (shadeMul * 0.99 + 0.01));
    const gradG = Math.round(trueNeckTone[1] * (shadeMul * 0.95 + 0.05));
    const gradB = Math.round(trueNeckTone[2] * (shadeMul * 0.94 + 0.06));
    const extendInk = ny <= landmarks.chinY + 0.014;
    for (let x = spanL; x <= spanR; x++) {
      const idx = (y * w + x) * 4;
      const distCenter = Math.abs(x - neckCenterPx);
      const distOuter = Math.min(Math.abs(x - realNeckL), Math.abs(x - realNeckR));

      // Clear stray horizontal chin-tip ink remnants inside neck center (head_base already owns crisp V-jawline!)
      if (neck[idx + 3] > 120 && ny <= landmarks.chinY + 0.006 && distCenter < neckHalfPx * 0.65) {
        const lum = (neck[idx] * 0.299 + neck[idx + 1] * 0.587 + neck[idx + 2] * 0.114) / 255;
        if (lum < 0.50) {
          neck[idx] = gradR;
          neck[idx + 1] = gradG;
          neck[idx + 2] = gradB;
          neck[idx + 3] = Math.round(255 * vAlphaFade);
          continue;
        }
      }

      // Trim any stray skin pixels sticking slightly past the real neck outline on upper neck
      if (distCenter > neckHalfPx + inkStrokeHalfPx + 1.0) {
        if (extendInk) neck[idx + 3] = 0;
        continue;
      }

      // Continuous anti-aliased outer ink border matching real lower neck lines straight up behind jawline
      if (extendInk && distOuter <= inkStrokeHalfPx + 0.85 && distCenter >= neckHalfPx - inkStrokeHalfPx - 0.85) {
        const inkCov = 1 - smooth01(inkStrokeHalfPx * 0.45, inkStrokeHalfPx + 0.85, distOuter);
        const existingInk =
          neck[idx + 3] > 180 &&
          (neck[idx] * 0.299 + neck[idx + 1] * 0.587 + neck[idx + 2] * 0.114) / 255 < 0.48;
        if (!existingInk && inkCov > 0.05) {
          const baseR = neck[idx + 3] > 180 ? neck[idx] : gradR;
          const baseG = neck[idx + 3] > 180 ? neck[idx + 1] : gradG;
          const baseB = neck[idx + 3] > 180 ? neck[idx + 2] : gradB;
          neck[idx] = Math.round(baseR * (1 - inkCov) + neckInkRgb[0] * inkCov);
          neck[idx + 1] = Math.round(baseG * (1 - inkCov) + neckInkRgb[1] * inkCov);
          neck[idx + 2] = Math.round(baseB * (1 - inkCov) + neckInkRgb[2] * inkCov);
          neck[idx + 3] = Math.max(neck[idx + 3], Math.round(255 * vAlphaFade * Math.max(inkCov, distCenter <= neckHalfPx ? 1 : 0)));
          continue;
        }
      }

      if (neck[idx + 3] > 180) {
        const lum = (neck[idx] * 0.299 + neck[idx + 1] * 0.587 + neck[idx + 2] * 0.114) / 255;
        if (lum < 0.42) continue;
        // Blend interior skin smoothly toward continuous vertical gradient so zero horizontal band appears!
        const innerW = 1 - smooth01(neckHalfPx * 0.72, neckHalfPx * 0.94, distCenter);
        const wGrad = innerW * (1 - chinDist * 0.85);
        neck[idx] = Math.round(neck[idx] * (1 - wGrad) + gradR * wGrad);
        neck[idx + 1] = Math.round(neck[idx + 1] * (1 - wGrad) + gradG * wGrad);
        neck[idx + 2] = Math.round(neck[idx + 2] * (1 - wGrad) + gradB * wGrad);
      } else if (distCenter <= neckHalfPx) {
        neck[idx] = gradR;
        neck[idx + 1] = gradG;
        neck[idx + 2] = gradB;
        neck[idx + 3] = Math.max(neck[idx + 3], Math.round(255 * vAlphaFade));
      }
    }
  }

  // Tuck bottom V-neck gently under cream shirt collar matching exact trueNeckTone
  const tuckY0 = Math.max(0, Math.floor((landmarks.chinY + 0.024) * h));
  const tuckY1 = Math.min(h - 1, Math.ceil((collarY + 0.012) * h));
  for (let y = tuckY0; y <= tuckY1; y++) {
    const ny = y / h;
    const vFrac = smooth01(landmarks.chinY + 0.024, collarY + 0.012, ny);
    const maxVHalf = hw * (0.26 * (1 - vFrac) + 0.08 * vFrac);
    for (let x = 0; x < w; x++) {
      const absDx = Math.abs(x / w - cx);
      if (absDx > maxVHalf) continue;
      const idx = (y * w + x) * 4;
      if (neck[idx + 3] < 200) {
        const edgeFade = 1 - smooth01(maxVHalf * 0.70, maxVHalf, absDx);
        neck[idx] = trueNeckTone[0];
        neck[idx + 1] = trueNeckTone[1];
        neck[idx + 2] = trueNeckTone[2];
        neck[idx + 3] = Math.max(neck[idx + 3], Math.round(255 * edgeFade));
      }
    }
  }

  // Skirt waistband tucked 6px up under shirt hem so torso bend/waist tilt shows zero seam
  dilateIntoOccludedMask(
    skirt,
    w,
    h,
    6,
    torso,
    Math.max(0, waistPx - 6),
    waistPx + 2
  );

  // Forearms tucked 10px up behind opaque navy cap-sleeve cuff (strictly excluding outer hair/blazer gap!)
  dilateIntoOccludedMask(
    armL,
    w,
    h,
    10,
    torso,
    Math.max(0, Math.floor((elbowCuffY - 0.036) * h)),
    Math.ceil((elbowCuffY + 0.015) * h)
  );
  dilateIntoOccludedMask(
    armR,
    w,
    h,
    10,
    torso,
    Math.max(0, Math.floor((elbowCuffY - 0.036) * h)),
    Math.ceil((elbowCuffY + 0.015) * h)
  );

  // Extend legs gently behind lower skirt ONLY (soft warm occlusion gradient, never protruding flat salmon/dark slabs!)
  for (let x = 0; x < w; x++) {
    const ty = thighTopY[x];
    if (ty < 0) continue;
    const maxLift = Math.round(h * 0.055);
    const upStart = Math.max(waistPx + 42, ty - maxLift);
    for (let y = upStart; y < ty; y++) {
      const idx = (y * w + x) * 4;
      if (skirt[idx + 3] < 220 || legs[idx + 3] > 20) continue;
      const t = (y - upStart) / Math.max(1, ty - upStart);
      const fade = smooth01(0.0, 0.72, t);
      // Softly darken deeper under the skirt hem for natural ambient shadow (never harsh black rectangle!)
      const sh = 0.72 + 0.28 * t;
      legs[idx] = Math.round(thighShadowRgb[0] * sh);
      legs[idx + 1] = Math.round(thighShadowRgb[1] * (sh * 0.96 + 0.04));
      legs[idx + 2] = Math.round(thighShadowRgb[2] * (sh * 0.97 + 0.03));
      legs[idx + 3] = Math.round(255 * fade);
    }
  }

  // Heal hairpins across full temple dome ONLY when using raw heuristic image (pin-free clean plate already has continuous hair!)
  if (!hasCleanPinFreeHair) {
    inpaintMaskSmooth(bangs, w, h, accStarL, 32, ahogeBottomY + 0.02, eyeYAvg + 0.03, 0.58, cleanSrc, (nx) => Math.abs(nx - cx) <= hw * 1.48);
    inpaintMaskSmooth(bangs, w, h, accStarR, 32, ahogeBottomY + 0.02, eyeYAvg + 0.03, 0.58, cleanSrc, (nx) => Math.abs(nx - cx) <= hw * 1.48);
    inpaintMaskSmooth(sideHairL, w, h, accStarL, 28, ahogeBottomY + 0.02, eyeYAvg + 0.05, 0.58, cleanSrc, (nx) => nx < cx);
    inpaintMaskSmooth(sideHairR, w, h, accStarR, 28, ahogeBottomY + 0.02, eyeYAvg + 0.05, 0.58, cleanSrc, (nx) => nx > cx);
  }
  const hasCleanTorsoPlate = Boolean(externalOverrides?.torsoCleanRgba);
  const torsoClothOnly = new Uint8ClampedArray(torso);

  if (externalOverrides?.torsoCleanRgba) {
    const tc = externalOverrides.torsoCleanRgba;
    const chestY0 = Math.max(0, Math.floor((landmarks.chinY - 0.006) * h));
    const chestY1 = Math.min(h - 1, Math.ceil((sideMaxBottomY + 0.030) * h));
    const neckColY1 = Math.min(h - 1, Math.ceil((collarY + 0.002) * h));

    // Erase leaked chin-tip dark dash & tiny floating collar-gap back-hair wisps stranded above the navy shoulder line on torso
    for (let y = Math.max(0, Math.floor((landmarks.chinY - 0.010) * h)); y <= Math.min(h - 1, Math.ceil((landmarks.chinY + 0.056) * h)); y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const absDx = Math.abs(x / w - cx);
        const i = (y * w + x) * 4;
        if (torso[i + 3] === 0) continue;
        if (ny <= landmarks.chinY + 0.010 && absDx <= hw * 0.25) {
          const lum = (torso[i] * 0.299 + torso[i + 1] * 0.587 + torso[i + 2] * 0.114) / 255;
          if (lum < 0.55) {
            torso[i + 3] = 0;
            continue;
          }
        }
        if (absDx <= hw * 0.42) continue;
        const r = torso[i], g = torso[i + 1], b = torso[i + 2];
        if (!isSailorCreamCollar(r, g, b) && !isSailorNavyLapel(r, g, b)) {
          torso[i + 3] = 0;
        }
      }
    }

    // A. Replace ENTIRE cheek-tip + chest curl cleanly with single-component diff (hairSource vs clean torso/no-cheektips plate)
    // Eliminates mosaic threshold shredding on teal cheek-tips (y=390..426) AND keeps 100% continuous dark ink!
    const extractChestCurlByDiff = (isLeft: boolean, targetBuf: Uint8ClampedArray) => {
      const rx0 = Math.max(1, Math.floor((isLeft ? cx - hw * 1.38 : cx + hw * 0.54) * w));
      const rx1 = Math.min(w - 2, Math.ceil((isLeft ? cx - hw * 0.54 : cx + hw * 1.38) * w));
      const ry0 = Math.max(1, Math.floor((eyeYAvg + 0.018) * h));
      const ry1 = Math.min(h - 2, Math.ceil((sideMaxBottomY + 0.015) * h));
      const rw = rx1 - rx0 + 1;
      const rh = ry1 - ry0 + 1;
      if (rw <= 4 || rh <= 4) return;

      const diff = new Uint8Array(rw * rh);
      for (let y = ry0; y <= ry1; y++) {
        const ny = y / h;
        const lowerChest = ny >= collarY + 0.015;
        for (let x = rx0; x <= rx1; x++) {
          const absDx = Math.abs(x / w - cx);
          const i = (y * w + x) * 4;
          if (hairSource[i + 3] < 60) continue;
          const sr = hairSource[i], sg = hairSource[i + 1], sb = hairSource[i + 2];
          const tr = tc[i], tg = tc[i + 1], tb = tc[i + 2];
          const sLum = (sr * 0.299 + sg * 0.587 + sb * 0.114) / 255;
          const isSolidNavy = sb > sr + 14 && sb - sg >= 12 && sr < 110 && sLum < 0.44;
          if (isSolidNavy) continue;
          // Exclude warm ear/jawline skin slivers exposed on torso_clean.png above chinY
          const isEarSkin = ny < landmarks.chinY + 0.015 && (isWarmSkinRgb(sr, sg, sb) || (sr > sg + 14 && sr > 165 && sg > 110 && sr > sb + 16));
          if (isEarSkin) continue;
          // Prevent grabbing outer flat white back-hair chunks at the ROI edge above chinY
          if (ny < landmarks.chinY + 0.010 && absDx > hw * 1.18 && sLum > 0.86 && Math.abs(sb - sr) < 12) continue;

          const maxD = Math.max(Math.abs(sr - tr), Math.abs(sg - tg), Math.abs(sb - tb));
          if (maxD <= (lowerChest ? 24 : 22)) continue;

          // Strict hair-body filter on lower chest: never fuse shifted warm-cream sleeve seams or navy stripe scraps!
          if (lowerChest) {
            const isTealHair = sg >= sr + 6 && sb >= sr + 8 && sLum >= 0.16 && sLum <= 0.88;
            const isSilverHair = sb >= sr - 3 && Math.abs(sr - sg) <= 18 && sLum >= 0.44 && sLum <= 0.96 && !(sr > sg + 5 && sr > sb + 6);
            if (!isTealHair && !isSilverHair) continue;
          }
          diff[(y - ry0) * rw + (x - rx0)] = 1;
        }
      }

      // Keep ALL genuine large hair components (scaled cleanly by image area so 2K plates match 864x1152!)
      const minCurlCompPx = Math.max(80, Math.round((180 * w * h) / (864 * 1152)));
      const vis = new Uint8Array(rw * rh);
      const q = new Int32Array(rw * rh);
      const keep = new Uint8Array(rw * rh);
      let keptTotal = 0;
      for (let s = 0; s < rw * rh; s++) {
        if (!diff[s] || vis[s]) continue;
        let hd = 0, tl = 0;
        const comp: number[] = [];
        q[tl++] = s; vis[s] = 1;
        while (hd < tl) {
          const cur = q[hd++];
          comp.push(cur);
          const px = cur % rw, py = (cur - px) / rw;
          for (let dy = -1; dy <= 1; dy++) {
            const nyP = py + dy;
            if (nyP < 0 || nyP >= rh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nxP = px + dx;
              if (nxP < 0 || nxP >= rw) continue;
              const np = nyP * rw + nxP;
              if (diff[np] && !vis[np]) { vis[np] = 1; q[tl++] = np; }
            }
          }
        }
        if (comp.length >= minCurlCompPx) {
          for (const p of comp) keep[p] = 1;
          keptTotal += comp.length;
        }
      }
      if (keptTotal < minCurlCompPx) return;

      // Flood-fill exterior so thin interior highlights inside the curl remain 100% solid (zero holes!)
      const ext = new Uint8Array(rw * rh);
      let eh = 0, et = 0;
      const pushExt = (p: number) => { if (!keep[p] && !ext[p]) { ext[p] = 1; q[et++] = p; } };
      for (let rx = 0; rx < rw; rx++) { pushExt(rx); pushExt((rh - 1) * rw + rx); }
      for (let ry = 0; ry < rh; ry++) { pushExt(ry * rw); pushExt(ry * rw + rw - 1); }
      while (eh < et) {
        const cur = q[eh++];
        const px = cur % rw, py = (cur - px) / rw;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const nxP = px + dx, nyP = py + dy;
          if (nxP < 0 || nxP >= rw || nyP < 0 || nyP >= rh) continue;
          pushExt(nyP * rw + nxP);
        }
      }

      // Build crisp tight mask = interior of curl body + ONLY real dark hair ink outline within 2px (restores razor-sharp anime strand tips!)
      const finalMask = new Uint8Array(rw * rh);
      for (let ry = 0; ry < rh; ry++) {
        for (let rx = 0; rx < rw; rx++) {
          const lp = ry * rw + rx;
          if (!ext[lp]) finalMask[lp] = 1;
        }
      }
      for (let ry = 0; ry < rh; ry++) {
        const gy = ry0 + ry;
        for (let rx = 0; rx < rw; rx++) {
          const lp = ry * rw + rx;
          if (finalMask[lp]) continue;
          const gx = rx0 + rx;
          const i = (gy * w + gx) * 4;
          if (hairSource[i + 3] < 40) continue;
          const sr = hairSource[i], sg = hairSource[i + 1], sb = hairSource[i + 2];
          const sLum = (sr * 0.299 + sg * 0.587 + sb * 0.114) / 255;
          const isNavyLapelInk = sb > sr + 10 && sb - sg >= 8 && sr < 110 && sLum < 0.48;
          const isWarmCloth = sr > sg + 5 && sr > sb + 6 && sLum > 0.46;
          if (isNavyLapelInk || isWarmCloth) continue;
          const isTealEdge = sg >= sr + 6 && sb >= sr + 8 && sLum <= 0.85;
          const isDarkHairOutline = sLum < 0.46 && (sg >= sr + 10 || Math.abs(sb - sr) <= 10);
          if (!isTealEdge && !isDarkHairOutline) continue;
          // Require >= 2 confident hair-body neighbors within 1px so isolated outer stripe arcs never snag onto curl tips
          let nearBodyCount = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = ry + dy;
            if (yy < 0 || yy >= rh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = rx + dx;
              if (xx >= 0 && xx < rw && keep[yy * rw + xx]) nearBodyCount++;
            }
          }
          if (nearBodyCount >= (isTealEdge ? 1 : 2)) finalMask[lp] = 1;
        }
      }

      // Clear old heuristic noisy pixels in this chest corridor before pasting razor-sharp curl
      for (let y = ry0; y <= ry1; y++) {
        for (let x = rx0; x <= rx1; x++) {
          const i = (y * w + x) * 4;
          targetBuf[i + 3] = 0;
        }
      }

      for (let ry = 0; ry < rh; ry++) {
        for (let rx = 0; rx < rw; rx++) {
          const lp = ry * rw + rx;
          if (!finalMask[lp]) continue;
          const gx = rx0 + rx;
          const gy = ry0 + ry;
          const i = (gy * w + gx) * 4;
          if (hairSource[i + 3] < 40) continue;
          const sr = hairSource[i], sg = hairSource[i + 1], sb = hairSource[i + 2];
          const sLum = (sr * 0.299 + sg * 0.587 + sb * 0.114) / 255;
          // Never leak warm ear/jawline skin slivers into sideHair above chinY
          if (gy < (landmarks.chinY + 0.015) * h && (isWarmSkinRgb(sr, sg, sb) || (sr > sg + 14 && sr > 165 && sg > 110 && sr > sb + 16))) continue;
          // Exclude pure dark navy lapel slivers & bright stray background ticks touching the outer curl edge
          if (!diff[lp] && ((sb > sr + 14 && sb - sg >= 12 && sr < 110 && sLum < 0.44) || sLum > 0.94)) continue;
          const aOut = diff[lp] ? hairSource[i + 3] : Math.round(hairSource[i + 3] * 0.92);
          targetBuf[i] = sr;
          targetBuf[i + 1] = sg;
          targetBuf[i + 2] = sb;
          targetBuf[i + 3] = aOut;
        }
      }
      // Trim tiny stray collar wisps left outside the curl silhouette
      removeSmallIslands(targetBuf, w, h, 80, (landmarks.chinY + 0.01) * h);
    };

    extractChestCurlByDiff(true, sideHairL);
    extractChestCurlByDiff(false, sideHairR);

    // B. Paste spotless navy sailor lapels & shoulders directly from torsoCleanRgba (ZERO barcode smears!)
    for (let y = chestY0; y <= chestY1; y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const absDx = Math.abs(x / w - cx);
        if (absDx > hw * 1.46) continue;
        // Preserve upper neck skin center above collar opening
        if (y <= neckColY1 && absDx < hw * 0.36) continue;
        const i = (y * w + x) * 4;
        const tr = tc[i], tg = tc[i + 1], tb = tc[i + 2], ta = tc[i + 3];
        if (ta < 80) continue;
        const isWhiteBg = tr > 246 && tg > 246 && tb > 246;
        // Erase stray floating collar/back-hair wisps above the clean navy shoulder line (zero spiderweb artifacts!)
        if (ny < landmarks.chinY + 0.056 && absDx > hw * 0.42 && isWhiteBg) {
          torso[i + 3] = 0;
          continue;
        }
        // Keep hair/background outside real torso/collar silhouette clean
        if (torsoClothOnly[i + 3] === 0 && isWhiteBg) continue;
        const tLum = (tr * 0.299 + tg * 0.587 + tb * 0.114) / 255;
        const isShoulderSkinHair =
          ny < landmarks.chinY + 0.052 &&
          absDx > hw * 0.46 &&
          isShoulderBackHairLeak(tr, tg, tb);
        if (isShoulderSkinHair) {
          torso[i + 3] = 0;
          continue;
        }
        const isLapelOrCollarBand = absDx >= hw * 0.42 || ny <= landmarks.chinY + 0.055;
        const isCleanNavyOrCream =
          isSailorNavyLapel(tr, tg, tb) ||
          isSailorCreamCollar(tr, tg, tb) ||
          (tLum < 0.54 && tr <= tb + 28 && !(tg >= tr + 8 && tb >= tr + 8));
        // Never paste cheek-hair or blue-grey back hair next to neck above shoulder line!
        // Keep dark brown/charcoal collar ink tentatively; final cloth-adjacency sweep below drops any detached dots.
        if (ny < landmarks.chinY + 0.046 && absDx > hw * 0.36 && !isCleanNavyOrCream) {
          torso[i + 3] = 0;
          continue;
        }
        if (isLapelOrCollarBand && (torsoClothOnly[i + 3] > 20 || !isWhiteBg)) {
          torso[i] = tr;
          torso[i + 1] = tg;
          torso[i + 2] = tb;
          torso[i + 3] = 255;
        }
      }
    }
    // Final sweep: guarantee zero blue-grey hair rectangles, stray collar dots, OR pink vertical neck horns remain on torso!
    for (let y = Math.max(0, Math.floor((landmarks.chinY - 0.010) * h)); y <= Math.min(h - 1, Math.ceil((landmarks.chinY + 0.052) * h)); y++) {
      const nyRow = y / h;
      for (let x = 0; x < w; x++) {
        const absDx = Math.abs(x / w - cx);
        const i = (y * w + x) * 4;
        if (torso[i + 3] === 0) continue;
        const r = torso[i], g = torso[i + 1], b = torso[i + 2];
        const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        const isCreamCollar = isSailorCreamCollar(r, g, b);
        // Purge stray salmon neck-skin stubs strictly above cream collar tips (y <= chinY + 0.001)
        if (absDx <= hw * 0.44 && nyRow < landmarks.chinY + 0.001 && !isCreamCollar) {
          torso[i + 3] = 0;
          continue;
        }
        if (absDx <= hw * 0.36) continue;
        const isNavyLapel = isSailorNavyLapel(r, g, b);
        // Keep dark charcoal/brown collar ink if within resolution-scaled 2px (8-neighborhood) of actual cream collar or navy lapel
        const collarR = Math.max(2, Math.round((2 * w) / 864));
        let touchesCloth = false;
        if (!isNavyLapel && !isCreamCollar && lum < 0.62 && r <= b + 28) {
          for (let dy = -collarR; dy <= collarR && !touchesCloth; dy++) {
            const yy = Math.max(0, Math.min(h - 1, y + dy));
            for (let dx = -collarR; dx <= collarR; dx++) {
              if (dx === 0 && dy === 0) continue;
              const xx = Math.max(0, Math.min(w - 1, x + dx));
              const ni = (yy * w + xx) * 4;
              if (torso[ni + 3] < 40) continue;
              const nr = torso[ni], ng = torso[ni + 1], nb = torso[ni + 2];
              if (isSailorNavyLapel(nr, ng, nb) || isSailorCreamCollar(nr, ng, nb)) {
                touchesCloth = true;
                break;
              }
            }
          }
        }
        if (!isNavyLapel && !isCreamCollar && !touchesCloth) {
          torso[i + 3] = 0;
        }
      }
    }
  }

  // Clear leftover brooch dark filigree (and fallback heuristic side-hair fringe smears when no torsoCleanRgba)
  for (let y = Math.max(0, Math.floor((landmarks.chinY + 0.01) * h)); y <= Math.min(h - 1, Math.ceil((sideMaxBottomY + 0.015) * h)); y++) {
    for (let x = 0; x < w; x++) {
      const nx = x / w;
      const absDx = Math.abs(nx - cx);
      const i = (y * w + x) * 4;
      if (torso[i + 3] === 0) continue;
      const r = torso[i], g = torso[i + 1], b = torso[i + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      // Clear dark brooch outline specks right inside the bow/brooch zone
      if (accBowBrooch[i + 3] > 2 && lum < 0.72 && absDx <= hw * 0.56) {
        torso[i + 3] = 0;
        continue;
      }
      if (!hasCleanTorsoPlate) {
        // Clear teal/cool-grey stray hair pixels trapped under side curls (never touch solid navy lapel far outside side curls)
        const nearSideHair = sideHairL[i + 3] > 2 || sideHairR[i + 3] > 2;
        const isStrongNavyLapel = b > r + 14 && b - g >= 12 && r < 105 && lum < 0.44;
        if (nearSideHair && !isStrongNavyLapel && ((g >= r + 6 && b >= r + 6) || (lum < 0.62 && Math.abs(b - r) <= 10)) && absDx >= hw * 0.56 && absDx <= hw * 1.18) {
          torso[i + 3] = 0;
        }
      }
    }
  }
  healTorsoClothClean(torso, w, h, accBowBrooch, landmarks.chinY + 0.015, collarY + 0.140, false, (nx) => Math.abs(nx - cx) <= hw * 0.56);
  if (!hasCleanTorsoPlate) {
    healTorsoClothClean(torso, w, h, sideHairL, landmarks.chinY + 0.005, sideMaxBottomY + 0.01, true, (nx) => nx < cx && nx >= cx - hw * 1.15);
    healTorsoClothClean(torso, w, h, sideHairR, landmarks.chinY + 0.005, sideMaxBottomY + 0.01, true, (nx) => nx > cx && nx <= cx + hw * 1.15);
  }
  for (let y = Math.floor(landmarks.chinY * h); y <= Math.ceil((landmarks.chinY + 0.16) * h); y++) {
    let rowL = w;
    let rowR = -1;
    for (let x = 0; x < w; x++) {
      if (torsoClothOnly[(y * w + x) * 4 + 3] > 180) {
        if (x < rowL) rowL = x;
        if (x > rowR) rowR = x;
      }
    }
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (torsoClothOnly[i + 3] === 0 && torso[i + 3] > 0) {
        if (cleanSrc[i + 3] < 40 || x < rowL || x > rowR) {
          torso[i + 3] = 0;
        }
      }
    }
  }

  // Build soft arched upper crown cap underneath movable bangs (fades radially & vertically so turns never expose white steps)
  const crownCapEnd = eyeYAvg - eyeRy * 0.25;
  for (let y = Math.max(0, Math.floor(ahogeBottomY * h)); y <= Math.min(h - 1, Math.ceil(crownCapEnd * h)); y++) {
    const ny = y / h;
    const crownFade = 1 - smooth01(crownCapEnd - 0.045, crownCapEnd, ny);
    for (let x = 0; x < w; x++) {
      const absDx = Math.abs(x / w - cx);
      if (absDx > hw * 0.96) continue;
      const radialFade = 1 - smooth01(hw * 0.72, hw * 0.96, absDx);
      const idx = (y * w + x) * 4;
      const ba = bangs[idx + 3];
      if (ba > 20) {
        hairCrown[idx] = bangs[idx];
        hairCrown[idx + 1] = bangs[idx + 1];
        hairCrown[idx + 2] = bangs[idx + 2];
        hairCrown[idx + 3] = Math.round(ba * crownFade * radialFade);
      }
    }
  }

  // Synthesize soft Gaussian-blurred forehead bangs cast shadow (warm-tinted multiply blend, never harsh sticker edges!)
  const faceForeheadShadow = emptyBuf(w, h);
  const shRaw = new Float32Array(w * h);
  const shadowShiftY = Math.max(4, Math.round(h * 0.0075));
  const shY0 = Math.max(shadowShiftY, Math.floor(ahogeBottomY * h));
  const shY1 = Math.min(h - 1, Math.ceil((eyeYAvg + 0.025) * h));
  for (let y = shY0; y <= shY1; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (headBase[idx + 3] < 40) continue;
      const srcIdx = ((y - shadowShiftY) * w + x) * 4;
      const ba = bangs[srcIdx + 3];
      if (ba > 20) {
        const ny = y / h;
        const fade = smooth01(ahogeBottomY + 0.02, eyeYAvg - eyeRy * 0.45, ny);
        shRaw[y * w + x] = (ba / 255) * fade;
      }
    }
  }
  // 2-pass separable soft box blur (radius 4px) for natural ambient hair-to-skin contact shadow
  const shTmp = new Float32Array(w * h);
  const shRad = 4;
  for (let y = shY0; y <= shY1; y++) {
    for (let x = shRad; x < w - shRad; x++) {
      let sum = 0;
      for (let k = -shRad; k <= shRad; k++) sum += shRaw[y * w + (x + k)];
      shTmp[y * w + x] = sum / (shRad * 2 + 1);
    }
  }
  for (let y = Math.max(shRad, shY0); y <= Math.min(h - 1 - shRad, shY1); y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (headBase[idx + 3] < 40) continue;
      let sum = 0;
      for (let k = -shRad; k <= shRad; k++) sum += shTmp[(y + k) * w + x];
      const v = sum / (shRad * 2 + 1);
      if (v > 0.01) {
        faceForeheadShadow[idx] = 212;
        faceForeheadShadow[idx + 1] = 192;
        faceForeheadShadow[idx + 2] = 208;
        faceForeheadShadow[idx + 3] = Math.round(v * 72);
      }
    }
  }

  // Synthesize cheekbone-apple blush (strictly excluded from eye orbital masks, Rule 4)
  const faceBlush = emptyBuf(w, h);
  const blushCy = eyeYAvg + eyeRy * 1.95;
  const blushRx = Math.max(10, hw * 0.25 * w);
  const blushRy = Math.max(6, eyeRy * 0.72 * h);
  for (const sideSign of [-1, 1]) {
    const bcx = (cx + sideSign * hw * 0.48) * w;
    const bcy = blushCy * h;
    for (let y = Math.max(0, Math.floor(bcy - blushRy)); y <= Math.min(h - 1, Math.ceil(bcy + blushRy)); y++) {
      for (let x = Math.max(0, Math.floor(bcx - blushRx)); x <= Math.min(w - 1, Math.ceil(bcx + blushRx)); x++) {
        const idx = (y * w + x) * 4;
        if (headBase[idx + 3] < 80) continue;
        const dOrbL = Math.hypot((x / w - landmarks.eyeL[0]) / (eyeRx * 1.25), (y / h - landmarks.eyeL[1]) / (eyeRy * 1.25));
        const dOrbR = Math.hypot((x / w - landmarks.eyeR[0]) / (eyeRx * 1.25), (y / h - landmarks.eyeR[1]) / (eyeRy * 1.25));
        if (dOrbL < 1.0 || dOrbR < 1.0) continue;
        const dB = Math.hypot((x - bcx) / blushRx, (y - bcy) / blushRy);
        if (dB < 1.0) {
          const wB = (1 - smooth01(0.15, 1.0, dB)) * Math.min(1, dOrbL - 1.0, dOrbR - 1.0) * 3.0;
          const aB = Math.min(58, Math.round(58 * Math.min(1, wB)));
          if (aB > faceBlush[idx + 3]) {
            faceBlush[idx] = 246;
            faceBlush[idx + 1] = 158;
            faceBlush[idx + 2] = 162;
            faceBlush[idx + 3] = aB;
          }
        }
      }
    }
  }

  // Crisp independent nose highlight/dot anchored cleanly on mid-face (Rule 6)
  const faceNose = emptyBuf(w, h);
  const noseX = Math.round(cx * w);
  const noseY = Math.round(((eyeYAvg + landmarks.mouth[1]) * 0.495) * h);
  for (let y = Math.max(0, noseY - 4); y <= Math.min(h - 1, noseY + 4); y++) {
    for (let x = Math.max(0, noseX - 3); x <= Math.min(w - 1, noseX + 3); x++) {
      const idx = (y * w + x) * 4;
      const dShadow = Math.hypot((x - (noseX - 0.5)) / 1.6, (y - (noseY + 1.2)) / 2.2);
      const dDot = Math.hypot((x - noseX) / 1.4, (y - noseY) / 1.8);
      if (dDot <= 1.0) {
        faceNose[idx] = 255;
        faceNose[idx + 1] = 248;
        faceNose[idx + 2] = 246;
        faceNose[idx + 3] = Math.round((1 - smooth01(0.2, 1.0, dDot)) * 170);
      } else if (dShadow <= 1.0) {
        faceNose[idx] = 212;
        faceNose[idx + 1] = 162;
        faceNose[idx + 2] = 152;
        faceNose[idx + 3] = Math.round((1 - smooth01(0.2, 1.0, dShadow)) * 115);
      }
    }
  }

  // Consume external amodal back hair directly — NEVER stamp torso/jawline/shoulder masks onto back hair!
  // Continuous C-infinity cool-slate nape depth gradient preserves silky unbroken hair curtain with zero body silhouettes or seams.
  if (externalOverrides?.backHairRgba) {
    hairBack.set(externalOverrides.backHairRgba);
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      const dyN = (ny - (collarY + 0.04)) / 0.19;
      const vBell = Math.exp(-dyN * dyN);
      if (vBell < 0.01) continue;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (hairBack[i + 3] < 20) continue;
        const dxN = (x / w - cx) / Math.max(0.08, hw * 1.48);
        const hBell = Math.exp(-dxN * dxN);
        const k = vBell * hBell * 0.24;
        if (k < 0.005) continue;
        hairBack[i] = Math.round(hairBack[i] * (1 - k) + (hairBack[i] * 136) / 255 * k);
        hairBack[i + 1] = Math.round(hairBack[i + 1] * (1 - k) + (hairBack[i + 1] * 156) / 255 * k);
        hairBack[i + 2] = Math.round(hairBack[i + 2] * (1 - k) + (hairBack[i + 2] * 188) / 255 * k);
      }
    }
  } else {
    // Purge stray dark jaw/collar outlines, blazer cap-sleeve cuffs, & skirt outlines from raw hairBack above waist
  for (let y = Math.floor((eyeYAvg + 0.035) * h); y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (hairBack[idx + 3] === 0) continue;
      const r = hairBack[idx];
      const g = hairBack[idx + 1];
      const b = hairBack[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const absDx = Math.abs(x / w - cx);
      const isNavyCloth = b > r + 7 && r < 115 && lum < 0.48;
      const isInnerDarkCloth = absDx < hw * 1.52 && lum < 0.44 && ny >= eyeYAvg + 0.04;
      const isCoreChinInk = absDx < hw * 1.05 && lum < 0.52;
      const isWaistClothEdge = y >= waistPx - 6 && absDx < hw * 1.65 && lum < 0.56;
      if (isNavyCloth || isInnerDarkCloth || isCoreChinInk || isWaistClothEdge) {
        hairBack[idx + 3] = 0;
      }
    }
  }

  // Adaptive color sampling across ANY hair tone (silver, red, black, blonde — never falls back to Lumia silver on dark hair!)
  const rawRowRgb: RGB[] = new Array(h);
  const rawRowEdge: number[] = new Array(h).fill(0);
  let lastValidHairRgb: RGB = hairPalette[0] ?? [90, 86, 102];
  for (let y = 0; y < h; y++) {
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let cnt = 0;
    let maxDx = 0;
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      const isOuterBack = hairBack[i + 3] > 200;
      const srcBuf = isOuterBack ? hairBack : bangs[i + 3] > 200 ? bangs : null;
      if (!srcBuf) continue;
      const sr = srcBuf[i];
      const sg = srcBuf[i + 1];
      const sb = srcBuf[i + 2];
      const dH = hairPalette.length > 0 ? minColorDist(sr, sg, sb, hairPalette) : 0;
      const dO = outfitPalette.length > 0 ? minColorDist(sr, sg, sb, outfitPalette) : 999;
      if (hairPalette.length === 0 || (dH < 95 && dH <= dO + 16)) {
        rSum += sr;
        gSum += sg;
        bSum += sb;
        cnt++;
        if (isOuterBack) {
          maxDx = Math.max(maxDx, Math.abs(x / w - cx));
        }
      }
    }
    if (cnt >= 6) {
      lastValidHairRgb = [Math.round(rSum / cnt), Math.round(gSum / cnt), Math.round(bSum / cnt)];
    }
    rawRowRgb[y] = lastValidHairRgb;
    rawRowEdge[y] = maxDx;
  }

  // Smooth sampled row RGBs over ±22px sliding window so color shifts cleanly across back hair
  const rowHairRgb: RGB[] = new Array(h);
  for (let y = 0; y < h; y++) {
    let rS = 0;
    let gS = 0;
    let bS = 0;
    let cS = 0;
    const yA = Math.max(0, y - 22);
    const yB = Math.min(h - 1, y + 22);
    for (let yy = yA; yy <= yB; yy++) {
      rS += rawRowRgb[yy][0];
      gS += rawRowRgb[yy][1];
      bS += rawRowRgb[yy][2];
      cS++;
    }
    rowHairRgb[y] = [Math.round(rS / cS), Math.round(gS / cS), Math.round(bS / cS)];
  }

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    if (ny < ahogeBottomY + 0.025 || ny > landmarks.waistY + 0.055) continue;
    const baseRgb = rowHairRgb[y];
    const tDown = smooth01(ahogeBottomY + 0.05, landmarks.waistY + 0.02, ny);
    // Keep occluded back-hair core bounded by actual visible back-hair width (never synthesize square shoulder capes!)
    const shoulderBlend = smooth01(landmarks.chinY, landmarks.waistY - 0.04, ny);
    const naturalCoreW = ny <= landmarks.chinY ? hw * 1.12 : hw * (1.06 + shoulderBlend * 0.22);
    const capeHalfW = rawRowEdge[y] > hw * 0.5 ? Math.max(naturalCoreW, rawRowEdge[y] * 0.94) : naturalCoreW;
    for (let x = 0; x < w; x++) {
      const dx = x / w - cx;
      const absDx = Math.abs(dx);
      const idx = (y * w + x) * 4;
      if (hairBack[idx + 3] > 200) continue;
      if (absDx > capeHalfW) continue;

      const lowerScallopY =
        landmarks.waistY + 0.028 - Math.abs(dx / Math.max(0.05, hw)) * 0.018 - Math.cos(dx * 54) * 0.012;
      if (ny > lowerScallopY) continue;

      // Connect seamlessly behind head, neck & upper collar only when foreground parts actually cover the spot
      const insideHeadNeckFill = ny >= ahogeBottomY + 0.04 && ny <= collarY + 0.06 && absDx <= hw * 1.04;
      const coveredfg =
        insideHeadNeckFill ||
        bangs[idx + 3] > 50 ||
        sideHairL[idx + 3] > 50 ||
        sideHairR[idx + 3] > 50 ||
        headBase[idx + 3] > 50 ||
        neck[idx + 3] > 50 ||
        torso[idx + 3] > 50;
      if (!coveredfg) continue;

      const strandWave = 0.90 + 0.06 * Math.sin(dx * 165 + Math.sin(ny * 26) * 0.9) + 0.03 * Math.cos(dx * 340);
      const napeAO = 1 - 0.16 * (1 - smooth01(0, hw * 0.95, absDx)) * Math.exp(-Math.pow((ny - collarY) / 0.14, 2));
      const shade = strandWave * napeAO * (0.94 - tDown * 0.04);
      const sideEdgeFade = 1 - smooth01(capeHalfW * 0.85, capeHalfW, absDx);
      const botFade = 1 - smooth01(lowerScallopY - 0.025, lowerScallopY, ny);

      hairBack[idx] = Math.min(255, Math.round(baseRgb[0] * shade));
      hairBack[idx + 1] = Math.min(255, Math.round(baseRgb[1] * shade));
      hairBack[idx + 2] = Math.min(255, Math.round(baseRgb[2] * shade));
      hairBack[idx + 3] = Math.round(255 * sideEdgeFade * botFade);
    }
  }
  dilateIntoOccludedMask(
    hairBack,
    w,
    h,
    10,
    sideHairL,
    Math.floor(eyeYAvg * h),
    Math.ceil((landmarks.chinY + 0.21) * h)
  );
  dilateIntoOccludedMask(
    hairBack,
    w,
    h,
    10,
    sideHairR,
    Math.floor(eyeYAvg * h),
    Math.ceil((landmarks.chinY + 0.21) * h)
  );
  } // end fallback heuristic backHair

  // Build dynamic cast shadow layers for chest curls (move live with ai_chain_side_l/r and clip cleanly to ai_torso stencil!)
  // Replaces static baked torso AO so large head turns never leave a ghost shadow behind on the blouse.
  const pxScale = Math.max(0.75, w / 864);
  const chestShadowL = buildDynamicCastShadow(sideHairL, w, h, {
    dx: Math.round(2 * pxScale),
    dy: Math.round(4 * pxScale),
    radius: Math.max(3, Math.round(5 * pxScale)),
    maxAlpha: 0.25,
    tintRgb: [62, 74, 114],
    y0: Math.floor((collarY - 0.01) * h),
    y1: Math.ceil((sideMaxBottomY + 0.02) * h),
  });
  const chestShadowR = buildDynamicCastShadow(sideHairR, w, h, {
    dx: -Math.round(2 * pxScale),
    dy: Math.round(4 * pxScale),
    radius: Math.max(3, Math.round(5 * pxScale)),
    maxAlpha: 0.25,
    tintRgb: [62, 74, 114],
    y0: Math.floor((collarY - 0.01) * h),
    y1: Math.ceil((sideMaxBottomY + 0.02) * h),
  });

  // Split unified continuous back hair into Core + Left/Right articulated outer Wings (Rule 1 one-sided feathering)
  const { core: hairBackCore, wingL: hairBackWingL, wingR: hairBackWingR } = splitBackHairStrata(
    hairBack,
    w,
    h,
    cx,
    hw,
    landmarks.chinY,
    landmarks.waistY
  );

  // Disable horizontal shelf-like row feathering across upper arm cuff — Torso sits opaque above arm start!
  featherRowTransition(skirt, w, h, waistPx - 3, 2, true);

  // Apply external amodal clean face strictly to warm skin/chin (never re-add grey back-hair flaps near ears!)
  if (externalOverrides?.inpaintedFaceRgba) {
    const ext = externalOverrides.inpaintedFaceRgba;
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      for (let x = 0; x < w; x++) {
        const dx = x / w - cx;
        const absDx = Math.abs(dx);
        const headRad = Math.hypot(
          dx / (hw * 1.02),
          (ny - (eyeYAvg + 0.012)) / Math.max(0.08, (landmarks.chinY - ahogeBottomY) * 0.54)
        );
        const i = (y * w + x) * 4;
        if (ext[i + 3] <= 20) continue;
        const isWarmSkin = isWarmSkinRgb(ext[i], ext[i + 1], ext[i + 2]) || (ext[i] > 218 && ext[i] >= ext[i + 2] + 4);
        const isJawLine = (ext[i] * 0.299 + ext[i + 1] * 0.587 + ext[i + 2] * 0.114) / 255 < 0.52 && absDx <= hw * 0.92;
        const insideJawRow = jawMinX[y] >= 0 ? x >= jawMinX[y] && x <= jawMaxX[y] : absDx <= hw * 0.92;
        if (headRad <= 0.94 && ny <= landmarks.chinY + 0.001 && insideJawRow && (isWarmSkin || isJawLine)) {
          headBase[i] = ext[i];
          headBase[i + 1] = ext[i + 1];
          headBase[i + 2] = ext[i + 2];
          headBase[i + 3] = Math.max(headBase[i + 3], ext[i + 3]);
        }
      }
    }
  }
  // Purge any leftover cool grey back-hair ear flaps or below-jawline protruding corners on headBase
  for (let y = Math.floor((eyeYAvg + 0.01) * h); y <= Math.min(h - 1, Math.ceil((landmarks.chinY + 0.02) * h)); y++) {
    const nyRow = y / h;
    for (let x = 0; x < w; x++) {
      const absDx = Math.abs(x / w - cx);
      const i = (y * w + x) * 4;
      if (headBase[i + 3] === 0) continue;
      const isWarm = isWarmSkinRgb(headBase[i], headBase[i + 1], headBase[i + 2]);
      const outOfJaw = (jawMinX[y] >= 0 && (x < jawMinX[y] || x > jawMaxX[y])) || nyRow > landmarks.chinY + 0.001;
      if (outOfJaw || (absDx > hw * 0.40 && !isWarm && headBase[i + 2] >= headBase[i]) || (nyRow >= landmarks.chinY - 0.002 && !isWarm && absDx > hw * 0.25)) {
        headBase[i + 3] = 0;
      }
    }
  }

  const pelvisY = Math.min(0.94, landmarks.waistY + 0.14);
  const chestY = collarY + (landmarks.waistY - collarY) * 0.45;
  const rig: AnatomicalRig = {
    spine: {
      pelvis: [cx, pelvisY],
      waist: [cx, landmarks.waistY],
      chest: [cx, chestY],
      collar: [cx, collarY],
    },
    head: {
      neckTop: [cx, landmarks.chinY - 0.004],
      chin: [cx, landmarks.chinY],
      skullCenter: [cx, eyeYAvg],
      crown: [cx, ahogeBottomY],
      headHalfWidth: hw,
      eyeL: [landmarks.eyeL[0], landmarks.eyeL[1]],
      eyeR: [landmarks.eyeR[0], landmarks.eyeR[1]],
      mouth: [landmarks.mouth[0], landmarks.mouth[1]],
    },
    arms: {
      left: {
        shoulder: [cx - hw * 1.48, collarY + 0.032],
        elbow: [cx - hw * 2.15, collarY + 0.145],
        wrist: [cx - hw * 2.58, landmarks.waistY + 0.07],
        hand: [cx - hw * 3.15, landmarks.waistY + 0.195],
      },
      right: {
        shoulder: [cx + hw * 1.48, collarY + 0.032],
        elbow: [cx + hw * 2.15, collarY + 0.145],
        wrist: [cx + hw * 2.58, landmarks.waistY + 0.07],
        hand: [cx + hw * 3.15, landmarks.waistY + 0.195],
      },
    },
  };

  const physicsChains: PhysicsChainSpec[] = [
    {
      id: 'ai_chain_ahoge',
      label: '头顶呆毛',
      anchor: [cx - 0.010, ahogeBottomY - 0.002],
      tip: [cx + 0.036, Math.max(0.025, landmarks.crownY + 0.002)],
      nodes: 4,
      gravityScale: 1.15,
      windScale: 1.3,
      spinScale: 0.4,
      category: 'hair',
    },
    {
      id: 'ai_chain_bangs',
      label: '前发刘海',
      anchor: [cx, ahogeBottomY + 0.035],
      tip: [cx, bangsBottomY],
      nodes: 4,
      gravityScale: 0.45,
      windScale: 0.55,
      spinScale: 0.2,
      category: 'hair',
    },
    {
      id: 'ai_chain_side_l',
      label: '左侧鬓发',
      anchor: [cx - hw * 1.24, eyeYAvg + 0.018],
      tip: [cx - hw * 1.44, landmarks.chinY + 0.185],
      nodes: 4,
      gravityScale: 1.0,
      windScale: 1.2,
      spinScale: 0.65,
      category: 'hair',
    },
    {
      id: 'ai_chain_side_r',
      label: '右侧鬓发',
      anchor: [cx + hw * 1.24, eyeYAvg + 0.018],
      tip: [cx + hw * 1.44, landmarks.chinY + 0.185],
      nodes: 4,
      gravityScale: 1.0,
      windScale: 1.2,
      spinScale: 0.65,
      category: 'hair',
    },
    {
      id: 'ai_chain_hair_back',
      label: '后发内幕',
      anchor: [cx, eyeYAvg + 0.05],
      tip: [cx, landmarks.waistY + 0.04],
      nodes: 4,
      gravityScale: 0.55,
      windScale: 0.72,
      spinScale: 0.65,
      category: 'hair',
    },
    {
      id: 'ai_chain_back_l',
      label: '左后飘发',
      anchor: [cx - hw * 0.85, eyeYAvg + 0.06],
      tip: [cx - hw * 1.95, landmarks.waistY + 0.08],
      nodes: 5,
      gravityScale: 0.92,
      windScale: 1.38,
      spinScale: 1.15,
      category: 'hair',
    },
    {
      id: 'ai_chain_back_r',
      label: '右后飘发',
      anchor: [cx + hw * 0.85, eyeYAvg + 0.06],
      tip: [cx + hw * 1.95, landmarks.waistY + 0.08],
      nodes: 5,
      gravityScale: 0.92,
      windScale: 1.38,
      spinScale: 1.15,
      category: 'hair',
    },
    {
      id: 'ai_chain_skirt_l',
      label: '左裙摆',
      anchor: [cx - 0.1, landmarks.waistY],
      tip: [cx - 0.18, Math.min(0.95, landmarks.waistY + 0.29)],
      nodes: 4,
      gravityScale: 0.45,
      windScale: 1.45,
      spinScale: 1.5,
      category: 'skirt',
    },
    {
      id: 'ai_chain_skirt_c',
      label: '中裙摆',
      anchor: [cx, landmarks.waistY],
      tip: [cx, Math.min(0.95, landmarks.waistY + 0.30)],
      nodes: 4,
      gravityScale: 0.35,
      windScale: 1.35,
      spinScale: 1.35,
      category: 'skirt',
    },
    {
      id: 'ai_chain_skirt_r',
      label: '右裙摆',
      anchor: [cx + 0.1, landmarks.waistY],
      tip: [cx + 0.18, Math.min(0.95, landmarks.waistY + 0.29)],
      nodes: 4,
      gravityScale: 0.45,
      windScale: 1.45,
      spinScale: 1.5,
      category: 'skirt',
    },
  ];

  const anatomySpec = {
    crownY: landmarks.crownY,
    chinY: landmarks.chinY,
    waistY: landmarks.waistY,
    headHalfWidth: hw,
  };

  const makeSpec = (
    id: string,
    name: string,
    psdGroup: string,
    groupCategory: AvatarLayerSpec['groupCategory'],
    role: AvatarLayerSpec['role'],
    zOrder: number,
    depthBias: number,
    rgba: Uint8ClampedArray,
    opts?: {
      clipTo?: string;
      physicsChainId?: string;
      meshGrid?: [number, number];
      featureCenter?: [number, number];
      blendMode?: 'normal' | 'multiply' | 'additive';
    }
  ): AvatarLayerSpec => {
    const skipAA =
      role === 'eye_sclera_l' ||
      role === 'eye_sclera_r' ||
      role === 'mouth_cavity' ||
      role === 'face_forehead_shadow' ||
      role === 'face_blush' ||
      role.startsWith('eye_iris_') ||
      role.startsWith('eye_pupil_') ||
      role.startsWith('eye_highlight_');
    if (!skipAA) {
      applySubpixelEdgeAA(rgba, w, h);
    }
    dilateTransparentRgb(rgba, w, h, 4);
    return {
      id,
      name,
      psdGroup,
      groupCategory,
      role,
      zOrder,
      depthBias,
      pivot: [cx, eyeYAvg],
      featureCenter: opts?.featureCenter,
      meshGrid: opts?.meshGrid ?? [18, 22],
      clipTo: opts?.clipTo,
      physicsChainId: opts?.physicsChainId,
      renderMode: 'all',
      blendMode: opts?.blendMode,
      anatomy: anatomySpec,
      rgba,
      normalRgba,
    };
  };

  const layers: AvatarLayerSpec[] = [
    makeSpec('ai_hair_back', 'HairBack_Core_后发内幕', '08_Hair_Back', 'hair', 'hair_back', 0, 0.24, hairBackCore, {
      physicsChainId: 'ai_chain_hair_back',
      meshGrid: [26, 30],
    }),
    makeSpec('ai_hair_back_wing_l', 'HairBack_WingL_左后飘发', '08_Hair_Back', 'hair', 'hair_back_wing_l', 1, 0.27, hairBackWingL, {
      physicsChainId: 'ai_chain_back_l',
      meshGrid: [24, 30],
    }),
    makeSpec('ai_hair_back_wing_r', 'HairBack_WingR_右后飘发', '08_Hair_Back', 'hair', 'hair_back_wing_r', 2, 0.27, hairBackWingR, {
      physicsChainId: 'ai_chain_back_r',
      meshGrid: [24, 30],
    }),
    makeSpec('ai_legs', 'Body_Legs_双腿底层', '07_Body_Outfit', 'body', 'legs', 3, 0.38, legs, {
      meshGrid: [18, 20],
    }),
    makeSpec('ai_skirt', 'Skirt_AI裙摆层', '06_Skirt_Cloth', 'skirt', 'skirt', 4, 0.45, skirt, {
      physicsChainId: 'ai_chain_skirt_c',
      meshGrid: [28, 30],
    }),
    makeSpec('ai_arm_l', 'Body_ArmL_左臂前臂', '07_Body_Outfit', 'body', 'arm_l', 5, 0.48, armL, {
      meshGrid: [22, 26],
    }),
    makeSpec('ai_arm_r', 'Body_ArmR_右臂前臂', '07_Body_Outfit', 'body', 'arm_r', 6, 0.48, armR, {
      meshGrid: [22, 26],
    }),
    makeSpec('ai_neck', 'Body_Neck_颈部关节', '07_Body_Outfit', 'body', 'neck', 7, 0.44, neck, {
      meshGrid: [16, 16],
    }),
    makeSpec('ai_torso', 'Body_Torso_躯干上衣', '07_Body_Outfit', 'body', 'torso', 8, 0.50, torso, {
      meshGrid: [26, 28],
    }),
    makeSpec('ai_head_base', 'Face_Inpainted_补全底脸', '05_Face_Base', 'face', 'head_base', 9, 0.68, headBase, {
      meshGrid: [28, 28],
    }),
    makeSpec('ai_face_blush', 'Face_Blush_苹果肌红晕', '05_Face_Base', 'face', 'face_blush', 10, 0.685, faceBlush, {
      meshGrid: [24, 24],
    }),
    makeSpec('ai_face_nose', 'Face_Nose_鼻尖投影', '05_Face_Base', 'face', 'face_nose', 11, 0.70, faceNose, {
      meshGrid: [14, 14],
    }),
    makeSpec('ai_mouth_cavity', 'Mouth_Cavity_口腔底模板', '04_Mouth', 'face', 'mouth_cavity', 12, 0.71, mouthParts.cavity, {
      featureCenter: landmarks.mouth,
      meshGrid: [32, 42],
    }),
    makeSpec('ai_mouth_teeth', 'Mouth_Teeth_上排贝齿', '04_Mouth', 'face', 'mouth_teeth', 13, 0.72, mouthParts.teeth, {
      clipTo: 'ai_mouth_cavity',
      featureCenter: landmarks.mouth,
      meshGrid: [32, 42],
    }),
    makeSpec('ai_mouth_tongue', 'Mouth_Tongue_柔和舌苔', '04_Mouth', 'face', 'mouth_tongue', 14, 0.72, mouthParts.tongue, {
      clipTo: 'ai_mouth_cavity',
      featureCenter: landmarks.mouth,
      meshGrid: [32, 42],
    }),
    makeSpec('ai_mouth_lip', 'Mouth_Lip_双瓣唇形', '04_Mouth', 'face', 'mouth_lip', 15, 0.74, mouthParts.lip, {
      featureCenter: landmarks.mouth,
      meshGrid: [32, 42],
    }),
    makeSpec('ai_eye_sclera_l', 'EyeL_Sclera_左眼白模板', '02_Eyes_L', 'face', 'eye_sclera_l', 16, 0.72, eyeLParts.sclera, {
      featureCenter: landmarks.eyeL,
      meshGrid: [16, 16],
    }),
    makeSpec('ai_eye_iris_l', 'EyeL_Iris_左眼虹膜', '02_Eyes_L', 'face', 'eye_iris_l', 17, 0.73, eyeLParts.iris, {
      clipTo: 'ai_eye_sclera_l',
      featureCenter: landmarks.eyeL,
      meshGrid: [14, 14],
    }),
    makeSpec('ai_eye_pupil_l', 'EyeL_Pupil_左瞳孔核', '02_Eyes_L', 'face', 'eye_pupil_l', 18, 0.70, eyeLParts.pupil, {
      clipTo: 'ai_eye_sclera_l',
      featureCenter: landmarks.eyeL,
      meshGrid: [12, 12],
    }),
    makeSpec('ai_eye_highlight_l', 'EyeL_Highlight_左眼高光', '02_Eyes_L', 'face', 'eye_highlight_l', 19, 0.75, eyeLParts.highlight, {
      clipTo: 'ai_eye_sclera_l',
      featureCenter: landmarks.eyeL,
      meshGrid: [12, 12],
    }),
    makeSpec('ai_eye_lash_l', 'EyeL_Eyelash_左眼睫毛', '02_Eyes_L', 'face', 'eye_lash_l', 20, 0.76, eyeLParts.lash, {
      featureCenter: landmarks.eyeL,
      meshGrid: [16, 16],
    }),
    makeSpec('ai_eye_lid_l', 'EyeL_Closed_左闭眼睑', '02_Eyes_L', 'face', 'eye_lid_closed_l', 21, 0.77, eyeLParts.lidClosed, {
      featureCenter: landmarks.eyeL,
      meshGrid: [12, 10],
    }),
    makeSpec('ai_eye_sclera_r', 'EyeR_Sclera_右眼白模板', '03_Eyes_R', 'face', 'eye_sclera_r', 22, 0.72, eyeRParts.sclera, {
      featureCenter: landmarks.eyeR,
      meshGrid: [16, 16],
    }),
    makeSpec('ai_eye_iris_r', 'EyeR_Iris_右眼虹膜', '03_Eyes_R', 'face', 'eye_iris_r', 23, 0.73, eyeRParts.iris, {
      clipTo: 'ai_eye_sclera_r',
      featureCenter: landmarks.eyeR,
      meshGrid: [14, 14],
    }),
    makeSpec('ai_eye_pupil_r', 'EyeR_Pupil_右瞳孔核', '03_Eyes_R', 'face', 'eye_pupil_r', 24, 0.70, eyeRParts.pupil, {
      clipTo: 'ai_eye_sclera_r',
      featureCenter: landmarks.eyeR,
      meshGrid: [12, 12],
    }),
    makeSpec('ai_eye_highlight_r', 'EyeR_Highlight_右眼高光', '03_Eyes_R', 'face', 'eye_highlight_r', 25, 0.75, eyeRParts.highlight, {
      clipTo: 'ai_eye_sclera_r',
      featureCenter: landmarks.eyeR,
      meshGrid: [12, 12],
    }),
    makeSpec('ai_eye_lash_r', 'EyeR_Eyelash_右眼睫毛', '03_Eyes_R', 'face', 'eye_lash_r', 26, 0.76, eyeRParts.lash, {
      featureCenter: landmarks.eyeR,
      meshGrid: [16, 16],
    }),
    makeSpec('ai_eye_lid_r', 'EyeR_Closed_右闭眼睑', '03_Eyes_R', 'face', 'eye_lid_closed_r', 27, 0.77, eyeRParts.lidClosed, {
      featureCenter: landmarks.eyeR,
      meshGrid: [12, 10],
    }),
    makeSpec('ai_brow_l', 'BrowL_左眉独立层', '01_Brows', 'face', 'brow_l', 28, 0.78, browL, {
      featureCenter: [landmarks.eyeL[0], landmarks.eyeL[1] - eyeRy * 1.24],
      meshGrid: [12, 10],
    }),
    makeSpec('ai_brow_r', 'BrowR_右眉独立层', '01_Brows', 'face', 'brow_r', 29, 0.78, browR, {
      featureCenter: [landmarks.eyeR[0], landmarks.eyeR[1] - eyeRy * 1.24],
      meshGrid: [12, 10],
    }),
    makeSpec('ai_forehead_shadow', 'Face_ForeheadShadow_额前发影', '05_Face_Base', 'face', 'face_forehead_shadow', 30, 0.79, faceForeheadShadow, {
      physicsChainId: 'ai_chain_bangs',
      meshGrid: [20, 18],
      blendMode: 'multiply',
    }),
    makeSpec('ai_chest_shadow_l', 'Shadow_ChestCurlL_左胸发影', '07_Body_Outfit', 'hair', 'side_hair_l', 31, 0.80, chestShadowL, {
      clipTo: 'ai_torso',
      physicsChainId: 'ai_chain_side_l',
      meshGrid: [24, 28],
    }),
    makeSpec('ai_chest_shadow_r', 'Shadow_ChestCurlR_右胸发影', '07_Body_Outfit', 'hair', 'side_hair_r', 32, 0.80, chestShadowR, {
      clipTo: 'ai_torso',
      physicsChainId: 'ai_chain_side_r',
      meshGrid: [24, 28],
    }),
    makeSpec('ai_hair_crown', 'HairFront_Crown_头顶发冠', '01_Hair_Front', 'hair', 'hair_crown', 33, 0.81, hairCrown, {
      meshGrid: [22, 18],
    }),
    makeSpec('ai_side_hair_l', 'HairSide_L_左鬓角', '01_Hair_Front', 'hair', 'side_hair_l', 34, 0.83, sideHairL, {
      physicsChainId: 'ai_chain_side_l',
      meshGrid: [24, 28],
    }),
    makeSpec('ai_side_hair_r', 'HairSide_R_右鬓角', '01_Hair_Front', 'hair', 'side_hair_r', 35, 0.83, sideHairR, {
      physicsChainId: 'ai_chain_side_r',
      meshGrid: [24, 28],
    }),
    makeSpec('ai_bangs', 'HairFront_Bangs_刘海', '01_Hair_Front', 'hair', 'bangs', 36, 0.87, bangs, {
      physicsChainId: 'ai_chain_bangs',
      meshGrid: [26, 24],
    }),
    makeSpec('ai_ahoge', 'HairFront_Ahoge_呆毛', '01_Hair_Front', 'hair', 'ahoge', 37, 0.92, ahoge, {
      physicsChainId: 'ai_chain_ahoge',
      meshGrid: [14, 14],
    }),
  ];

  if (bowPx >= 50) {
    layers.push({
      ...makeSpec('ai_acc_bow_brooch', 'Acc_BowBrooch_胸前领结胸针', '09_Accessories', 'accessories', 'accessory', 38, 0.56, accBowBrooch, {
        meshGrid: [14, 14],
      }),
      role: 'torso',
      groupCategory: 'accessories',
      metalness: 0.35,
    });
  }
  if (starLPx >= 45) {
    layers.push({
      ...makeSpec('ai_acc_star_l', 'Acc_StarPinL_左星形发卡', '09_Accessories', 'accessories', 'accessory', 39, 0.90, accStarL, {
        meshGrid: [12, 12],
      }),
      metalness: 0.18,
    });
  }
  if (starRPx >= 45) {
    layers.push({
      ...makeSpec('ai_acc_star_r', 'Acc_StarPinR_右星形发卡', '09_Accessories', 'accessories', 'accessory', 40, 0.90, accStarR, {
        meshGrid: [12, 12],
      }),
      metalness: 0.18,
    });
  }

  return {
    id: `ai_avatar_${Date.now()}`,
    name: characterName || 'AI 生成角色',
    subtitle:
      backendUsed === 'byok-gemini-nb3'
        ? `BYOK Gemini NB3 多模态 + 骨骼绑定 · ${layers.length} 层独立驱动`
        : backendUsed === 'local-gpu-worker'
          ? `本地 Python GPU 服务 (BiRefNet / LaMa) · ${layers.length} 层独立驱动`
          : `语义骨骼拆层引擎 · ${layers.length} 层无叠影独立驱动`,
    origin: 'ai-generated',
    width: w,
    height: h,
    layers,
    physicsChains,
    rig,
  };
}

