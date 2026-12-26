import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  decomposePortraitToBundle,
  detectPortraitLandmarks,
  generatePerceptionMaps,
  runOneClickPipeline,
} from '../src/index.ts';

function makeSyntheticPortrait(w = 400, h = 500): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Fill pure white studio background
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = 255;
  }

  const paintCircle = (cx: number, cy: number, rx: number, ry: number, r: number, g: number, b: number) => {
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(h - 1, Math.ceil(cy + ry)); y++) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(w - 1, Math.ceil(cx + rx)); x++) {
        if (Math.hypot((x - cx) / rx, (y - cy) / ry) <= 1) {
          const idx = (y * w + x) * 4;
          rgba[idx] = r;
          rgba[idx + 1] = g;
          rgba[idx + 2] = b;
        }
      }
    }
  };

  // Hair / body silhouette + skin face + dark symmetric eyes + mouth + skirt
  paintCircle(w * 0.5, h * 0.28, w * 0.14, h * 0.12, 220, 230, 240);
  paintCircle(w * 0.5, h * 0.29, w * 0.1, h * 0.09, 250, 222, 205);
  paintCircle(w * 0.44, h * 0.28, 12, 12, 30, 45, 70);
  paintCircle(w * 0.56, h * 0.28, 12, 12, 30, 45, 70);
  paintCircle(w * 0.5, h * 0.35, 10, 4, 140, 60, 75);
  paintCircle(w * 0.5, h * 0.52, w * 0.11, h * 0.12, 240, 238, 232);
  paintCircle(w * 0.5, h * 0.74, w * 0.18, h * 0.14, 48, 60, 105);

  return rgba;
}

describe('AI One-Click Pipeline', () => {
  it('blocks processing when copyright attestation is unchecked', async () => {
    const img = makeSyntheticPortrait();
    await assert.rejects(
      runOneClickPipeline(img, 400, 500, {
        attestation: {
          confirmedRights: false,
          intendedUse: 'personal',
          confirmedAtIso: new Date().toISOString(),
        },
        backend: 'local-zero-gpu',
      }),
      /风控合规/
    );
  });

  it('runs cutout, perception maps, local decomposition, and 14 QA gates cleanly', async () => {
    const w = 400;
    const h = 500;
    const img = makeSyntheticPortrait(w, h);
    const res = await runOneClickPipeline(img, w, h, {
      attestation: {
        confirmedRights: true,
        intendedUse: 'original',
        confirmedAtIso: new Date().toISOString(),
      },
      backend: 'local-zero-gpu',
      rigMode: 'layered-auto',
      characterName: '测试原创角色',
    });

    assert.equal(res.audit.passed, true);
    assert.equal(res.perception.cutoutRgba[3], 0); // Corner background removed
    assert.ok(res.bundle.layers.length >= 22);
    assert.equal(res.qaGates.length, 14);
    assert.ok(res.overallScore >= 70, `Unexpected low score: ${res.overallScore}`);

    // Eyebrows & skull face must NEVER attach to hair physics chains
    const browL = res.bundle.layers.find((l) => l.role === 'brow_l');
    const browR = res.bundle.layers.find((l) => l.role === 'brow_r');
    const headBase = res.bundle.layers.find((l) => l.role === 'head_base');
    const bangs = res.bundle.layers.find((l) => l.role === 'bangs');
    assert.ok(browL && browR && headBase && bangs);
    assert.equal(browL.groupCategory, 'face');
    assert.equal(browR.groupCategory, 'face');
    assert.equal(browL.physicsChainId, undefined);
    assert.equal(headBase.physicsChainId, undefined);
    assert.equal(bangs.physicsChainId, 'ai_chain_bangs');
  });

  it('applies external amodal inpainted face & closed-eyes overrides cleanly', () => {
    const w = 400;
    const h = 500;
    const img = makeSyntheticPortrait(w, h);
    const perception = generatePerceptionMaps(img, w, h);
    const lm = detectPortraitLandmarks(perception.cutoutRgba, w, h);

    const extFace = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      extFace[i * 4] = 248;
      extFace[i * 4 + 1] = 220;
      extFace[i * 4 + 2] = 205;
      extFace[i * 4 + 3] = 255;
    }
    const extClosed = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      extClosed[i * 4] = 25;
      extClosed[i * 4 + 1] = 30;
      extClosed[i * 4 + 2] = 45;
      extClosed[i * 4 + 3] = 255;
    }

    const bundle = decomposePortraitToBundle(perception, lm, 'GPU测试', 'local-gpu-worker', {
      inpaintedFaceRgba: extFace,
      closedEyesRgba: extClosed,
    });
    const head = bundle.layers.find((l) => l.role === 'head_base');
    const lidL = bundle.layers.find((l) => l.role === 'eye_lid_closed_l');
    assert.ok(head && lidL);
    const eyeCenterIdx = (Math.round(lm.eyeL[1] * h) * w + Math.round(lm.eyeL[0] * w)) * 4;
    assert.equal(head.rgba[eyeCenterIdx], 248);
    assert.ok(lidL.rgba[eyeCenterIdx + 3] > 180);
  });

  it('defaults arbitrary uploads to lossless whole-portrait 2.5D rig without punching holes', async () => {
    const w = 400;
    const h = 500;
    const img = makeSyntheticPortrait(w, h);
    const res = await runOneClickPipeline(img, w, h, {
      attestation: {
        confirmedRights: true,
        intendedUse: 'original',
        confirmedAtIso: new Date().toISOString(),
      },
      backend: 'local-zero-gpu',
      characterName: '上传测试',
    });

    assert.equal(res.bundle.layers.length, 1);
    assert.equal(res.bundle.layers[0].role, 'body_unified');
    assert.equal(res.bundle.physicsChains.length, 3);
    assert.equal(res.qaGates.length, 14);
    assert.ok(res.overallScore >= 75, `Unexpected whole-portrait QA score: ${res.overallScore}`);
  });

  it('locks landmarks onto upper face with symmetric eyes instead of larger exposed cleavage', () => {
    const w = 400;
    const h = 600;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = 0;
    const paint = (cx: number, cy: number, rx: number, ry: number, r: number, g: number, b: number) => {
      for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(h - 1, Math.ceil(cy + ry)); y++) {
        for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(w - 1, Math.ceil(cx + rx)); x++) {
          if (Math.hypot((x - cx) / rx, (y - cy) / ry) <= 1) {
            const idx = (y * w + x) * 4;
            rgba[idx] = r; rgba[idx + 1] = g; rgba[idx + 2] = b; rgba[idx + 3] = 255;
          }
        }
      }
    };
    // Tall gothic figure silhouette (head at y=0.14, huge exposed cleavage at y=0.31)
    paint(w * 0.5, h * 0.14, w * 0.14, h * 0.11, 130, 18, 28); // crimson hair
    paint(w * 0.5, h * 0.15, w * 0.08, h * 0.06, 248, 214, 196); // smaller face
    paint(w * 0.46, h * 0.145, 7, 5, 28, 22, 26); // left eye
    paint(w * 0.54, h * 0.145, 7, 5, 28, 22, 26); // right eye
    paint(w * 0.5, h * 0.185, 6, 3, 140, 42, 52); // lips
    paint(w * 0.5, h * 0.31, w * 0.18, h * 0.10, 248, 214, 196); // much larger cleavage!
    paint(w * 0.5, h * 0.33, 4, h * 0.05, 85, 58, 52); // cleavage center crease
    paint(w * 0.5, h * 0.68, w * 0.22, h * 0.28, 30, 26, 30); // dark gown

    const lm = detectPortraitLandmarks(rgba, w, h);
    assert.ok(lm.eyeL[1] < 0.21, `Expected eyeL.y on face (<0.21), got ${lm.eyeL[1]}`);
    assert.ok(lm.chinY < 0.26, `Expected chinY below face (<0.26), got ${lm.chinY}`);
  });
});
