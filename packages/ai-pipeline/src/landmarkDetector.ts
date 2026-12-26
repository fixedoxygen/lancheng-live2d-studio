import type { PortraitLandmarks } from './types.ts';


/**
 * Automatically locate head, eye pair, mouth, and waist landmarks on any
 * front-facing cutout illustration using bounding-box symmetry and pupil/lash darkness peaks.
 */
export function detectPortraitLandmarks(
  cutoutRgba: Uint8ClampedArray,
  width: number,
  height: number
): PortraitLandmarks {
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (cutoutRgba[(y * width + x) * 4 + 3] > 60) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) {
    return {
      crownY: 0.08,
      eyeL: [0.43, 0.29],
      eyeR: [0.57, 0.29],
      mouth: [0.5, 0.36],
      chinY: 0.4,
      waistY: 0.62,
      headHalfWidth: 0.12,
    };
  }

  const fgH = maxY - minY;
  const fgCenterX = (minX + maxX) / 2 / width;
  const crownY = minY / height;

  // Step 1: Locate upper Facial Skin Oval (immune to billowing hair plumes, dark chokers, AND large bright exposed cleavage!)
  const upperSkinY0 = Math.max(0, Math.round(minY + fgH * 0.03));
  const upperSkinY1 = Math.min(height - 1, Math.round(minY + fgH * 0.40));
  const isFaceSkin = (r: number, g: number, b: number) =>
    r >= 168 && g >= 118 && r - b >= 14 && r - g <= 58 && g >= b;

  const skinVis = new Uint8Array(width * height);
  const queue = new Int32Array(width * (upperSkinY1 - upperSkinY0 + 1));
  let bestSkinPts: number[] = [];
  let bestSkinScore = -1;
  for (let y = upperSkinY0; y <= upperSkinY1; y += 2) {
    for (let x = minX; x <= maxX; x += 2) {
      const p = y * width + x;
      if (skinVis[p]) continue;
      const i = p * 4;
      if (cutoutRgba[i + 3] < 80 || !isFaceSkin(cutoutRgba[i], cutoutRgba[i + 1], cutoutRgba[i + 2])) {
        continue;
      }
      let qh = 0;
      let qt = 0;
      const comp: number[] = [];
      let sumX = 0;
      let sumY = 0;
      let compMinX = width;
      let compMaxX = 0;
      let compMinY = height;
      let compMaxY = 0;
      queue[qt++] = p;
      skinVis[p] = 1;
      while (qh < qt) {
        const cur = queue[qh++];
        comp.push(cur);
        const cxP = cur % width;
        const cyP = (cur - cxP) / width;
        sumX += cxP;
        sumY += cyP;
        if (cxP < compMinX) compMinX = cxP;
        if (cxP > compMaxX) compMaxX = cxP;
        if (cyP < compMinY) compMinY = cyP;
        if (cyP > compMaxY) compMaxY = cyP;
        for (const [dx, dy] of [
          [-2, 0],
          [2, 0],
          [0, -2],
          [0, 2],
        ]) {
          const nx = cxP + dx;
          const ny = cyP + dy;
          if (nx < minX || nx > maxX || ny < upperSkinY0 || ny > upperSkinY1) continue;
          const np = ny * width + nx;
          if (skinVis[np]) continue;
          const ni = np * 4;
          if (cutoutRgba[ni + 3] >= 80 && isFaceSkin(cutoutRgba[ni], cutoutRgba[ni + 1], cutoutRgba[ni + 2])) {
            skinVis[np] = 1;
            queue[qt++] = np;
          }
        }
      }
      if (comp.length < 36) continue;
      const cW = Math.max(8, compMaxX - compMinX);
      const cH = Math.max(8, compMaxY - compMinY);
      const meanX = sumX / comp.length / width;
      const meanYNorm = (sumY / comp.length - minY) / fgH;
      const centerBonus = 1 - Math.min(0.85, Math.abs(meanX - fgCenterX) * 2.5);
      // Strongly prefer upper-portrait face height (~15% down) over exposed cleavage/neck/shoulders (~28%–40% down!)
      const topPrior = Math.exp(-Math.pow((meanYNorm - 0.15) / 0.13, 2));
      const aspectPenalty = cW / cH > 1.75 ? 0.55 : 1.0;

      // Measure symmetric dark eye-pair signal flanking a bright nose bridge (rejects cleavage which has dark CENTER + bright sides!)
      const mCx = sumX / comp.length;
      const ey0 = Math.max(0, Math.round(compMinY + cH * 0.20));
      const ey1 = Math.min(height - 1, Math.round(compMinY + cH * 0.68));
      let eyePairHits = 0;
      let eyePairSamples = 0;
      for (let sy = ey0; sy <= ey1; sy += 2) {
        const ic = (sy * width + Math.min(width - 1, Math.max(0, Math.round(mCx)))) * 4;
        const cLum = (cutoutRgba[ic] + cutoutRgba[ic + 1] + cutoutRgba[ic + 2]) / 3;
        for (let dx = Math.max(3, Math.round(cW * 0.14)); dx <= Math.round(cW * 0.40); dx += 2) {
          const xl = Math.max(0, Math.round(mCx - dx));
          const xr = Math.min(width - 1, Math.round(mCx + dx));
          const il = (sy * width + xl) * 4;
          const ir = (sy * width + xr) * 4;
          if (cutoutRgba[il + 3] < 80 || cutoutRgba[ir + 3] < 80) continue;
          eyePairSamples++;
          const lumL = (cutoutRgba[il] + cutoutRgba[il + 1] + cutoutRgba[il + 2]) / 3;
          const lumR = (cutoutRgba[ir] + cutoutRgba[ir + 1] + cutoutRgba[ir + 2]) / 3;
          if (lumL < 120 && lumR < 120 && cLum > 145) {
            eyePairHits++;
          }
        }
      }
      const eyePairRatio = eyePairSamples > 0 ? eyePairHits / eyePairSamples : 0;
      const score = Math.sqrt(comp.length) * centerBonus * topPrior * aspectPenalty * (0.35 + eyePairRatio * 6.0);
      if (score > bestSkinScore) {
        bestSkinScore = score;
        bestSkinPts = comp;
      }
    }
  }

  let faceCx = fgCenterX;
  let headHalfWidth = 0.105;
  let faceTopY = minY + fgH * 0.14;
  let chinYPx = minY + fgH * 0.34;
  const skinRowMinX = new Int32Array(height).fill(width);
  const skinRowMaxX = new Int32Array(height).fill(-1);

  if (bestSkinPts.length >= 40) {
    let sx = 0;
    let fMinY = height;
    let fMaxY = 0;
    for (const p of bestSkinPts) {
      const px = p % width;
      const py = (p - px) / width;
      sx += px;
      if (py < fMinY) fMinY = py;
      if (py > fMaxY) fMaxY = py;
      if (px < skinRowMinX[py]) skinRowMinX[py] = px;
      if (px > skinRowMaxX[py]) skinRowMaxX[py] = px;
    }
    faceCx = sx / bestSkinPts.length / width;
    // Walk top-down to capture the FIRST face-cheek width peak and STOP at the first chin/neck pinch
    // (prevents wide exposed shoulders or cleavage below the neck from hijacking peakCheekW!)
    let peakCheekW = 0;
    let peakCheekY = Math.round(fMinY + Math.min((fMaxY - fMinY) * 0.45, fgH * 0.09));
    const searchBot = Math.min(upperSkinY1, Math.round(fMinY + Math.min((fMaxY - fMinY) * 0.72, fgH * 0.22)));
    let sumHeadX = 0;
    let sumHeadCnt = 0;
    let neckPinchY = -1;
    for (let y = fMinY; y <= searchBot; y += 2) {
      if (skinRowMaxX[y] > skinRowMinX[y]) {
        const wRow = skinRowMaxX[y] - skinRowMinX[y];
        if (wRow > peakCheekW && wRow < width * 0.36) {
          peakCheekW = wRow;
          peakCheekY = y;
        } else if (peakCheekW >= width * 0.08 && y > peakCheekY + 8 && wRow < peakCheekW * 0.68) {
          neckPinchY = y;
          break;
        }
        sumHeadX += (skinRowMinX[y] + skinRowMaxX[y]) * 0.5;
        sumHeadCnt++;
      } else if (peakCheekW >= width * 0.08 && y > peakCheekY + 8) {
        neckPinchY = y;
        break;
      }
    }
    if (sumHeadCnt > 0) {
      faceCx = sumHeadX / sumHeadCnt / width;
    }
    if (peakCheekW > 12) {
      headHalfWidth = Math.max(0.068, Math.min(0.155, (peakCheekW * 0.64) / width));
    }
    faceTopY = fMinY;
    chinYPx =
      neckPinchY > 0
        ? neckPinchY
        : Math.min(fMaxY, Math.round(peakCheekY + Math.min(headHalfWidth * width * 1.15, fgH * 0.14)));
  } else {
    const sampleHeadY = Math.min(height - 1, Math.round(minY + fgH * 0.22));
    let headL = maxX;
    let headR = minX;
    for (let x = minX; x <= maxX; x++) {
      if (cutoutRgba[(sampleHeadY * width + x) * 4 + 3] > 60) {
        if (x < headL) headL = x;
        if (x > headR) headR = x;
      }
    }
    headHalfWidth = Math.max(0.075, Math.min(0.16, ((headR - headL) * 0.42) / width));
    faceTopY = Math.round(minY + fgH * 0.14);
    chinYPx = Math.round(minY + fgH * 0.35);
  }

  // Score candidate eye rows across the UPPER-MID face skin oval (covers tall 2:3 anime heads whose faceH > 1.2×width!)
  const faceSpanH = Math.max(24, chinYPx - faceTopY);
  const yStart = Math.max(0, Math.round(Math.min(faceTopY + faceSpanH * 0.20, chinYPx - headHalfWidth * width * 1.45)));
  const yEnd = Math.min(height - 1, Math.max(yStart + 6, Math.round(faceTopY + faceSpanH * 0.66)));
  const rowScore = new Float32Array(yEnd - yStart + 1);
  const cxPx = faceCx * width;
  const spanPx = headHalfWidth * width;

  for (let y = yStart; y <= yEnd; y++) {
    let darkPair = 0;
    let skinSupport = 0;
    let sampleCount = 0;
    const centerI = (y * width + Math.min(width - 1, Math.max(0, Math.round(cxPx)))) * 4;
    const centerLum = (cutoutRgba[centerI] + cutoutRgba[centerI + 1] + cutoutRgba[centerI + 2]) / 3;
    const centerRedness = cutoutRgba[centerI] - (cutoutRgba[centerI + 1] + cutoutRgba[centerI + 2]) * 0.5;
    for (let dx = Math.round(spanPx * 0.18); dx <= Math.round(spanPx * 0.68); dx += 2) {
      const xl = Math.max(0, Math.round(cxPx - dx));
      const xr = Math.min(width - 1, Math.round(cxPx + dx));
      const il = (y * width + xl) * 4;
      const ir = (y * width + xr) * 4;
      if (cutoutRgba[il + 3] > 80 && cutoutRgba[ir + 3] > 80) {
        sampleCount++;
        const lumL = (cutoutRgba[il] + cutoutRgba[il + 1] + cutoutRgba[il + 2]) / 3;
        const lumR = (cutoutRgba[ir] + cutoutRgba[ir + 1] + cutoutRgba[ir + 2]) / 3;
        if (lumL < 120 && lumR < 120) {
          darkPair += (240 - lumL - lumR) / 240;
        }
        // Check warm skin right below eye sockets or bridge of nose to reject dark hair/chokers/lips
        const yCheck = Math.min(height - 1, y + Math.max(4, Math.round(spanPx * 0.16)));
        const ic = (yCheck * width + Math.round(cxPx)) * 4;
        const ilb = (yCheck * width + xl) * 4;
        const irb = (yCheck * width + xr) * 4;
        if (isFaceSkin(cutoutRgba[ic], cutoutRgba[ic + 1], cutoutRgba[ic + 2])) skinSupport += 0.5;
        if (isFaceSkin(cutoutRgba[ilb], cutoutRgba[ilb + 1], cutoutRgba[ilb + 2])) skinSupport += 0.25;
        if (isFaceSkin(cutoutRgba[irb], cutoutRgba[irb + 1], cutoutRgba[irb + 2])) skinSupport += 0.25;
      }
    }
    const supportFactor = sampleCount > 0 ? Math.min(1, skinSupport / (sampleCount * 0.35)) : 0;
    // Penalize saturated red lips or dark chin/neck centerline so mouth rows never beat real eye rows
    const mouthPenalty = centerRedness > 68 || centerLum < 95 ? 0.35 : 1.0;
    // Gentle prior favoring classic anime eye height (~0.42 down the face skin oval)
    const relFaceY = (y - faceTopY) / faceSpanH;
    const faceEyePrior = 0.65 + 0.35 * Math.exp(-Math.pow((relFaceY - 0.42) / 0.26, 2));
    rowScore[y - yStart] = darkPair * (0.25 + 0.75 * supportFactor) * mouthPenalty * faceEyePrior;
  }

  let bestRow = Math.round((yStart + yEnd) / 2);
  let bestVal = -1;
  for (let i = 0; i < rowScore.length; i++) {
    if (rowScore[i] > bestVal) {
      bestVal = rowScore[i];
      bestRow = yStart + i;
    }
  }

  const eyeY = bestRow / height + headHalfWidth * 0.02;
  const chinY = Math.max(eyeY + headHalfWidth * 0.68, Math.min(0.92, chinYPx / height));
  const eyeOffset = headHalfWidth * 0.45;
  const mouthY = Math.min(chinY - headHalfWidth * 0.14, eyeY + (chinY - eyeY) * 0.64);

  return {
    crownY,
    eyeL: [faceCx - eyeOffset, eyeY],
    eyeR: [faceCx + eyeOffset, eyeY],
    mouth: [faceCx, mouthY],
    chinY,
    waistY: Math.min(0.95, (minY + fgH * 0.62) / height),
    headHalfWidth,
  };
}

/**
 * Optional BYOK Cloud Gemini Vision audit + landmark extraction.
 * Keeps API key purely in browser request headers; never persisted server-side.
 */
export async function requestByokGeminiGuidance(
  imageBase64Png: string,
  apiKey: string,
  model = 'gemini-2.5-flash'
): Promise<{ landmarks?: PortraitLandmarks; critique: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;
  const body = {
    contents: [
      {
        parts: [
          {
            text:
              'Analyze this front-facing original anime portrait for 2.5D rigging. Respond ONLY in JSON matching: {"crownY":0..1,"eyeL":[x,y],"eyeR":[x,y],"mouth":[x,y],"chinY":0..1,"waistY":0..1,"headHalfWidth":0.05..0.3,"critique":"short Chinese artistic note"}. All coordinates normalized 0..1.',
          },
          {
            inline_data: {
              mime_type: 'image/png',
              data: imageBase64Png.replace(/^data:image\/\w+;base64,/, ''),
            },
          },
        ],
      },
    ],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
  };

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    throw new Error(`Gemini API HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  const parsed = JSON.parse(rawText) as Partial<PortraitLandmarks> & { critique?: string; summary?: string };

  const landmarks =
    parsed.eyeL && parsed.eyeR && parsed.mouth && typeof parsed.waistY === 'number'
      ? {
          crownY: parsed.crownY ?? 0.08,
          eyeL: parsed.eyeL,
          eyeR: parsed.eyeR,
          mouth: parsed.mouth,
          chinY: parsed.chinY ?? 0.36,
          waistY: parsed.waistY,
          headHalfWidth: parsed.headHalfWidth ?? 0.11,
        }
      : undefined;

  return { landmarks, critique: parsed.critique ?? parsed.summary ?? 'BYOK 云端语义对齐已完成。' };
}
