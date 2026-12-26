import type { PerceptionMaps } from './types.ts';

function smoothFloatField(src: Float32Array, width: number, height: number, passes = 2): Float32Array {
  let cur = new Float32Array(src);
  let nxt = new Float32Array(src.length);

  for (let p = 0; p < passes; p++) {
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = row + x;
        nxt[idx] =
          (cur[idx - width - 1] +
            cur[idx - width] * 2 +
            cur[idx - width + 1] +
            cur[idx - 1] * 2 +
            cur[idx] * 4 +
            cur[idx + 1] * 2 +
            cur[idx + width - 1] +
            cur[idx + width] * 2 +
            cur[idx + width + 1]) /
          16;
      }
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }
  return cur;
}

/**
 * Stage 2: Generate Multi-Modal Perception Maps directly in browser ImageData:
 * - Flood-seeded Foreground Cutout RGBA with edge-color decontamination (removes white fringes!)
 * - Smoothed Relative Depth Map (boundary distance transform + spherical character relief)
 * - Sculpted Surface Normal Map (Gaussian-smoothed depth -> Sobel normals)
 * - White Clay Shading Map
 * - Metalness / Specular Highlight Mask
 */
export function generatePerceptionMaps(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number
): PerceptionMaps {
  const n = width * height;
  const cutoutRgba = new Uint8ClampedArray(srcRgba);

  let alphaZeros = 0;
  for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 1000))) {
    if (srcRgba[i * 4 + 3] < 20) alphaZeros++;
  }
  const hasExistingAlpha = alphaZeros > 40;

  if (!hasExistingAlpha) {
    // Corner-consensus background estimator: immune to hair crowns touching y=0 or dresses/boots touching y=height-1
    const samplePatch = Math.max(6, Math.min(18, Math.floor(Math.min(width, height) * 0.025)));
    const cornerPixels: Array<[number, number, number]> = [];
    const cornerBoxes: Array<[number, number]> = [
      [0, 0],
      [Math.max(0, width - samplePatch), 0],
      [0, Math.max(0, height - samplePatch)],
      [Math.max(0, width - samplePatch), Math.max(0, height - samplePatch)],
    ];
    for (const [cx0, cy0] of cornerBoxes) {
      for (let dy = 0; dy < samplePatch; dy += 2) {
        for (let dx = 0; dx < samplePatch; dx += 2) {
          const idx = ((cy0 + dy) * width + (cx0 + dx)) * 4;
          cornerPixels.push([srcRgba[idx], srcRgba[idx + 1], srcRgba[idx + 2]]);
        }
      }
    }
    // Also add sparse left/right outer edges near top quarter
    for (let y = samplePatch; y < Math.floor(height * 0.35); y += 8) {
      for (const x of [0, 1, width - 2, width - 1]) {
        const idx = (y * width + x) * 4;
        cornerPixels.push([srcRgba[idx], srcRgba[idx + 1], srcRgba[idx + 2]]);
      }
    }
    // Find dominant consistent corner cluster (mode by nearest-neighbor support within Euclidean distance 24)
    let bestAnchor = cornerPixels[0] ?? [255, 255, 255];
    let bestSupport = -1;
    for (let i = 0; i < cornerPixels.length; i++) {
      const a = cornerPixels[i];
      let sup = 0;
      for (let j = 0; j < cornerPixels.length; j++) {
        const b = cornerPixels[j];
        if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 24) sup++;
      }
      if (sup > bestSupport) {
        bestSupport = sup;
        bestAnchor = a;
      }
    }
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let cnt = 0;
    for (const p of cornerPixels) {
      if (Math.hypot(p[0] - bestAnchor[0], p[1] - bestAnchor[1], p[2] - bestAnchor[2]) <= 26) {
        bgR += p[0];
        bgG += p[1];
        bgB += p[2];
        cnt++;
      }
    }
    bgR /= Math.max(1, cnt);
    bgG /= Math.max(1, cnt);
    bgB /= Math.max(1, cnt);
    const bgLum = (bgR * 0.299 + bgG * 0.587 + bgB * 0.114) / 255;

    const visited = new Uint8Array(n);
    const bgMask = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;

    const pushIfBg = (x: number, y: number, refR = bgR, refG = bgG, refB = bgB) => {
      const p = y * width + x;
      if (visited[p]) return;
      const idx = p * 4;
      const r = srcRgba[idx];
      const g = srcRgba[idx + 1];
      const b = srcRgba[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const sat = Math.max(r, g, b) > 0 ? (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b) : 0;
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      const localDelta = Math.hypot(r - refR, g - refG, b - refB);
      // Do not flood-fill warm cream clothes or skin tones as cool studio background; preserve soft edge AA band (dist 26..64)
      const warmCreamOrSkin = r - b >= 4 && r > 155;
      const matchesBg =
        !warmCreamOrSkin &&
        (dist < 26 || (bgLum > 0.72 && lum > 0.80 && sat < 0.08 && localDelta < 10 && dist < 38 && b >= r - 1));
      if (matchesBg) {
        visited[p] = 1;
        bgMask[p] = 1;
        queue[tail++] = p;
      }
    };

    for (let x = 0; x < width; x++) {
      pushIfBg(x, 0);
      pushIfBg(x, height - 1);
    }
    for (let y = 0; y < height; y++) {
      pushIfBg(0, y);
      pushIfBg(width - 1, y);
    }

    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;
      const ri = p * 4;
      const rr = srcRgba[ri];
      const rg = srcRgba[ri + 1];
      const rb = srcRgba[ri + 2];
      if (x > 0) pushIfBg(x - 1, y, rr, rg, rb);
      if (x < width - 1) pushIfBg(x + 1, y, rr, rg, rb);
      if (y > 0) pushIfBg(x, y - 1, rr, rg, rb);
      if (y < height - 1) pushIfBg(x, y + 1, rr, rg, rb);
    }

    // Seed enclosed studio background pockets outside inner torso/face strip (including upper billowing hair loops!)
    const sideMinX = Math.round(width * 0.09);
    const sideY0 = Math.floor(height * 0.02);
    const sideY1 = Math.floor(height * 0.92);
    const cxHalf = width * 0.5;
    const isCoolBgPocket = (p: number): boolean => {
      const idx = p * 4;
      const r = srcRgba[idx];
      const g = srcRgba[idx + 1];
      const b = srcRgba[idx + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const warmCreamOrSkin = r - b >= 3 && r > 165;
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      return !warmCreamOrSkin && b >= r - 2 && sat < 0.12 && dist < 30 && minC >= Math.min(220, Math.round(bgLum * 232));
    };
    const compVisited = new Uint8Array(visited.length);
    for (let y = sideY0; y <= sideY1; y++) {
      for (let x = 0; x < width; x++) {
        if (Math.abs(x - cxHalf) < sideMinX && y > Math.floor(height * 0.07) && y < Math.floor(height * 0.62)) continue;
        const startP = y * width + x;
        if (visited[startP] || compVisited[startP] || !isCoolBgPocket(startP)) continue;
        const comp: number[] = [];
        let cHead = 0;
        compVisited[startP] = 1;
        comp.push(startP);
        while (cHead < comp.length) {
          const p = comp[cHead++];
          const px = p % width;
          const py = (p - px) / width;
          if (px > 0) {
            const np = p - 1;
            if (!visited[np] && !compVisited[np] && isCoolBgPocket(np)) {
              compVisited[np] = 1;
              comp.push(np);
            }
          }
          if (px < width - 1) {
            const np = p + 1;
            if (!visited[np] && !compVisited[np] && isCoolBgPocket(np)) {
              compVisited[np] = 1;
              comp.push(np);
            }
          }
          if (py > 0) {
            const np = p - width;
            if (!visited[np] && !compVisited[np] && isCoolBgPocket(np)) {
              compVisited[np] = 1;
              comp.push(np);
            }
          }
          if (py < height - 1) {
            const np = p + width;
            if (!visited[np] && !compVisited[np] && isCoolBgPocket(np)) {
              compVisited[np] = 1;
              comp.push(np);
            }
          }
        }
        if (comp.length >= 5) {
          for (const p of comp) {
            visited[p] = 1;
            bgMask[p] = 1;
            queue[tail++] = p;
          }
        }
      }
    }
    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;
      const ri = p * 4;
      const rr = srcRgba[ri];
      const rg = srcRgba[ri + 1];
      const rb = srcRgba[ri + 2];
      if (x > 0) pushIfBg(x - 1, y, rr, rg, rb);
      if (x < width - 1) pushIfBg(x + 1, y, rr, rg, rb);
      if (y > 0) pushIfBg(x, y - 1, rr, rg, rb);
      if (y < height - 1) pushIfBg(x, y + 1, rr, rg, rb);
    }

    // Seal interior single-pixel/small off-white highlights inside upper torso/blouse (img2live2d binary_fill_holes guard)
    const hullVis = new Uint8Array(n);
    const hullQ = new Int32Array(n);
    let hHead = 0;
    let hTail = 0;
    const pushOuterBg = (p: number) => {
      if (!bgMask[p] || hullVis[p]) return;
      hullVis[p] = 1;
      hullQ[hTail++] = p;
    };
    for (let x = 0; x < width; x++) {
      pushOuterBg(x);
      pushOuterBg((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
      pushOuterBg(y * width);
      pushOuterBg(y * width + (width - 1));
    }
    while (hHead < hTail) {
      const p = hullQ[hHead++];
      const x = p % width;
      const y = (p - x) / width;
      if (x > 0) pushOuterBg(p - 1);
      if (x < width - 1) pushOuterBg(p + 1);
      if (y > 0) pushOuterBg(p - width);
      if (y < height - 1) pushOuterBg(p + width);
    }
    for (let y = Math.floor(height * 0.25); y < Math.floor(height * 0.65); y++) {
      for (let x = Math.floor(width * 0.36); x <= Math.floor(width * 0.64); x++) {
        const p = y * width + x;
        if (bgMask[p] && !hullVis[p]) {
          bgMask[p] = 0;
        }
      }
    }

    // Directional matte color unmixing across 2px border band (img2live2d Section F matte recovery)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const idx = p * 4;
        if (bgMask[p]) {
          cutoutRgba[idx + 3] = 0;
          continue;
        }
        let hasBg = false;
        for (let dy = -2; dy <= 2 && !hasBg; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && nx < width && ny >= 0 && ny < height && bgMask[ny * width + nx]) {
              hasBg = true;
              break;
            }
          }
        }
        if (hasBg) {
          const cR = srcRgba[idx];
          const cG = srcRgba[idx + 1];
          const cB = srcRgba[idx + 2];
          let fR = cR;
          let fG = cG;
          let fB = cB;
          let bestD = 999;
          for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
              const np = ny * width + nx;
              if (bgMask[np]) continue;
              const ni = np * 4;
              const nbDist = Math.hypot(srcRgba[ni] - bgR, srcRgba[ni + 1] - bgG, srcRgba[ni + 2] - bgB);
              if (nbDist > 42) {
                const sd = dx * dx + dy * dy;
                if (sd < bestD) {
                  bestD = sd;
                  fR = srcRgba[ni];
                  fG = srcRgba[ni + 1];
                  fB = srcRgba[ni + 2];
                }
              }
            }
          }
          const vx = fR - bgR;
          const vy = fG - bgG;
          const vz = fB - bgB;
          const denom = vx * vx + vy * vy + vz * vz;
          let alphaNorm = 1;
          if (denom > 400) {
            const dot = (cR - bgR) * vx + (cG - bgG) * vy + (cB - bgB) * vz;
            alphaNorm = Math.max(0.06, Math.min(1, dot / denom));
          } else {
            const dist = Math.hypot(cR - bgR, cG - bgG, cB - bgB);
            alphaNorm = Math.max(0.08, Math.min(1, (dist - 12) / 38));
          }
          if (alphaNorm < 0.97) {
            const inv = 1 - alphaNorm;
            cutoutRgba[idx + 3] = Math.min(cutoutRgba[idx + 3], Math.round(alphaNorm * 255));
            cutoutRgba[idx] = Math.max(0, Math.min(255, Math.round((cR - inv * bgR) / alphaNorm)));
            cutoutRgba[idx + 1] = Math.max(0, Math.min(255, Math.round((cG - inv * bgG) / alphaNorm)));
            cutoutRgba[idx + 2] = Math.max(0, Math.min(255, Math.round((cB - inv * bgB) / alphaNorm)));
          }
          // Subpixel diagonal-staircase AA smoothing on hard dark/saturated outer corners adjacent to bgMask
          if (x > 0 && x < width - 1 && y > 0 && y < height - 1 && cutoutRgba[idx + 3] > 200) {
            const cardBg =
              (bgMask[p - 1] ? 1 : 0) +
              (bgMask[p + 1] ? 1 : 0) +
              (bgMask[p - width] ? 1 : 0) +
              (bgMask[p + width] ? 1 : 0);
            if (cardBg === 4) {
              cutoutRgba[idx + 3] = 0;
            } else if (cardBg === 3) {
              cutoutRgba[idx + 3] = Math.round(cutoutRgba[idx + 3] * 0.44);
            } else if (cardBg === 2) {
              const adjCorner =
                (bgMask[p - 1] && bgMask[p - width]) ||
                (bgMask[p + 1] && bgMask[p - width]) ||
                (bgMask[p - 1] && bgMask[p + width]) ||
                (bgMask[p + 1] && bgMask[p + width]);
              if (adjCorner) {
                cutoutRgba[idx + 3] = Math.round(cutoutRgba[idx + 3] * 0.76);
              }
            }
          }
        }
      }
    }
  }

  // Distance-to-edge field
  const distField = new Float32Array(n);
  const maxDist = Math.max(width, height) * 0.22;
  for (let i = 0; i < n; i++) {
    distField[i] = cutoutRgba[i * 4 + 3] > 32 ? maxDist : 0;
  }

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      if (distField[p] === 0) continue;
      distField[p] = Math.min(
        distField[p],
        distField[p - 1] + 1,
        distField[p - width] + 1,
        distField[p - width - 1] + 1.414
      );
    }
  }
  for (let y = height - 2; y >= 1; y--) {
    for (let x = width - 2; x >= 1; x--) {
      const p = y * width + x;
      if (distField[p] === 0) continue;
      distField[p] = Math.min(
        distField[p],
        distField[p + 1] + 1,
        distField[p + width] + 1,
        distField[p + width + 1] + 1.414
      );
    }
  }

  const rawDepth = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const idx = p * 4;
      if (cutoutRgba[idx + 3] === 0) continue;
      const dNorm = Math.sqrt(Math.min(1, distField[p] / (maxDist * 0.48)));
      const lum =
        (cutoutRgba[idx] * 0.299 + cutoutRgba[idx + 1] * 0.587 + cutoutRgba[idx + 2] * 0.114) / 255;
      const headBoost =
        Math.max(0, 1 - Math.hypot((x / width - 0.5) * 2.2, (ny - 0.28) * 3.0)) * 0.24;
      rawDepth[p] = Math.min(1, dNorm * 0.66 + lum * 0.14 + headBoost);
    }
  }

  // Smooth depth twice so Clay & Normal maps are sculpted rather than noisy
  const depth = smoothFloatField(rawDepth, width, height, 3);
  const depthRgba = new Uint8ClampedArray(n * 4);
  const normalRgba = new Uint8ClampedArray(n * 4);
  const clayRgba = new Uint8ClampedArray(n * 4);
  const metalnessRgba = new Uint8ClampedArray(n * 4);

  const lx = -0.45;
  const ly = 0.52;
  const lz = 0.72;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const idx = p * 4;
      const a = cutoutRgba[idx + 3];
      if (a === 0) continue;

      const gray = Math.round(Math.min(255, Math.max(0, depth[p] * 255)));
      depthRgba[idx] = gray;
      depthRgba[idx + 1] = gray;
      depthRgba[idx + 2] = gray;
      depthRgba[idx + 3] = a;

      if (x > 0 && x < width - 1 && y > 0 && y < height - 1) {
        const gx = depth[p + 1] - depth[p - 1];
        const gy = depth[p + width] - depth[p - width];
        let nx = -gx * 9.0;
        let ny = gy * 9.0;
        let nz = 1.0;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;

        normalRgba[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        normalRgba[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        normalRgba[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        normalRgba[idx + 3] = a;

        const ndl = Math.max(0, nx * lx + ny * ly + nz * lz);
        const clayV = Math.round(Math.min(255, (0.48 + ndl * 0.52) * 242));
        clayRgba[idx] = clayV;
        clayRgba[idx + 1] = Math.round(clayV * 0.99);
        clayRgba[idx + 2] = Math.round(clayV * 0.97);
        clayRgba[idx + 3] = a;
      }

      const r = cutoutRgba[idx];
      const g = cutoutRgba[idx + 1];
      const b = cutoutRgba[idx + 2];
      const warmGold = r > 165 && g > 130 && r - b > 45;
      const sharpSpec = r > 235 && g > 235 && b > 235 && depth[p] > 0.45;
      const mVal = warmGold ? 210 : sharpSpec ? 140 : 12;
      metalnessRgba[idx] = mVal;
      metalnessRgba[idx + 1] = Math.round(mVal * 0.85);
      metalnessRgba[idx + 2] = Math.round(mVal * 0.45);
      metalnessRgba[idx + 3] = a;
    }
  }

  return {
    width,
    height,
    cutoutRgba,
    depthRgba,
    normalRgba,
    clayRgba,
    metalnessRgba,
  };
}
