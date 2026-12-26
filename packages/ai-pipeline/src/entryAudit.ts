import type { CopyrightAttestation, EntryAuditResult } from './types.ts';

/**
 * Stage 1: Entry Risk-Control & Image Riggability Audit.
 * Verifies copyright attestation, resolution, aspect ratio, and border background separability.
 */
export function runEntryAudit(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  attestation: CopyrightAttestation
): EntryAuditResult {
  const notes: string[] = [];
  if (!attestation.confirmedRights) {
    notes.push('未通过风控准入：请先确认您对输入图片拥有合法使用权或个人学习授权。');
  }

  const aspectRatio = Number((width / Math.max(1, height)).toFixed(2));
  if (width < 320 || height < 320) {
    notes.push(`分辨率较低 (${width}×${height})，建议至少 512px 以上以保证绑骨和 PSD 质量。`);
  }
  if (aspectRatio < 0.45 || aspectRatio > 1.75) {
    notes.push(`宽高比 ${aspectRatio} 较极端，可能存在裁切不全风险。`);
  }

  // Inspect border pixels for background uniformity & existing alpha
  let transparentCount = 0;
  let borderSamples = 0;
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  const corners = [
    [2, 2],
    [width - 3, 2],
    [2, height - 3],
    [width - 3, height - 3],
  ];
  for (const [cx, cy] of corners) {
    const x = Math.max(0, Math.min(width - 1, cx));
    const y = Math.max(0, Math.min(height - 1, cy));
    const idx = (y * width + x) * 4;
    bgR += rgba[idx];
    bgG += rgba[idx + 1];
    bgB += rgba[idx + 2];
  }
  bgR /= 4;
  bgG /= 4;
  bgB /= 4;

  let cleanBorder = 0;
  const step = Math.max(1, Math.floor(Math.min(width, height) / 40));
  for (let x = 0; x < width; x += step) {
    for (const y of [0, height - 1]) {
      const idx = (y * width + x) * 4;
      borderSamples++;
      if (rgba[idx + 3] < 20) {
        transparentCount++;
        cleanBorder++;
      } else {
        const dist = Math.hypot(rgba[idx] - bgR, rgba[idx + 1] - bgG, rgba[idx + 2] - bgB);
        if (dist < 28) cleanBorder++;
      }
    }
  }
  for (let y = 0; y < height; y += step) {
    for (const x of [0, width - 1]) {
      const idx = (y * width + x) * 4;
      borderSamples++;
      if (rgba[idx + 3] < 20) {
        transparentCount++;
        cleanBorder++;
      } else {
        const dist = Math.hypot(rgba[idx] - bgR, rgba[idx + 1] - bgG, rgba[idx + 2] - bgB);
        if (dist < 28) cleanBorder++;
      }
    }
  }

  const backgroundCleanliness = Number((cleanBorder / Math.max(1, borderSamples)).toFixed(3));
  const hasTransparency = transparentCount > borderSamples * 0.4;

  // Estimate foreground coverage
  let fgPixels = 0;
  let sampled = 0;
  const stride = Math.max(2, Math.floor(Math.min(width, height) / 90));
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const idx = (y * width + x) * 4;
      sampled++;
      if (hasTransparency) {
        if (rgba[idx + 3] > 30) fgPixels++;
      } else {
        const dist = Math.hypot(rgba[idx] - bgR, rgba[idx + 1] - bgG, rgba[idx + 2] - bgB);
        if (dist > 24) fgPixels++;
      }
    }
  }

  const foregroundCoverage = Number((fgPixels / Math.max(1, sampled)).toFixed(3));
  if (backgroundCleanliness < 0.6) {
    notes.push('边缘背景色彩较复杂，建议尽量使用纯色/透明背景立绘以提升自动抠图精度。');
  }
  if (foregroundCoverage < 0.08 || foregroundCoverage > 0.92) {
    notes.push(`主体占画幅比例 (${Math.round(foregroundCoverage * 100)}%) 偏极端，可能影响分层构图。`);
  }

  const passed =
    attestation.confirmedRights &&
    width >= 200 &&
    height >= 200 &&
    foregroundCoverage >= 0.04;

  if (passed && notes.length === 0) {
    notes.push('构图、背景纯度与可绑定性审计全部通过。');
  }

  return {
    passed,
    width,
    height,
    aspectRatio,
    foregroundCoverage,
    backgroundCleanliness,
    hasTransparency,
    notes,
  };
}
