import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSeeThroughBundle, runAutomatedQaGates } from '../src/index.ts';

function fillRect(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  col: [number, number, number, number]
): void {
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const i = (y * w + x) * 4;
      rgba[i] = col[0];
      rgba[i + 1] = col[1];
      rgba[i + 2] = col[2];
      rgba[i + 3] = col[3];
    }
  }
}

test('buildSeeThroughBundle maps L/R handedness, stencils, blinks, mouth, physics, and passes QA', () => {
  const w = 512;
  const h = 512;
  const mk = (x0: number, y0: number, x1: number, y1: number, col: [number, number, number, number]) => {
    const buf = new Uint8ClampedArray(w * h * 4);
    fillRect(buf, w, h, x0, y0, x1, y1, col);
    return buf;
  };

  // See-through handedness: '-r' is viewer-left (x < 256), '-l' is viewer-right (x > 256)
  const rawLayers = [
    { id: 'st_back_hair', name: 'back hair', depthMedian: 0.96, rgba: mk(120, 20, 392, 340, [130, 28, 38, 255]) },
    { id: 'st_handwear-r', name: 'handwear-r', depthMedian: 0.72, rgba: mk(60, 200, 145, 420, [238, 206, 190, 255]) },
    { id: 'st_handwear-l', name: 'handwear-l', depthMedian: 0.72, rgba: mk(367, 200, 452, 420, [238, 206, 190, 255]) },
    { id: 'st_bottomwear', name: 'bottomwear', depthMedian: 0.56, rgba: mk(150, 310, 362, 470, [34, 38, 56, 255]) },
    { id: 'st_topwear', name: 'topwear', depthMedian: 0.54, rgba: mk(150, 150, 362, 320, [38, 40, 52, 255]) },
    { id: 'st_neck', name: 'neck', depthMedian: 0.58, rgba: mk(232, 118, 280, 165, [242, 212, 196, 255]) },
    { id: 'st_face', name: 'face', depthMedian: 0.38, rgba: mk(206, 40, 306, 130, [244, 216, 200, 255]) },
    { id: 'st_mouth', name: 'mouth', depthMedian: 0.35, rgba: mk(242, 102, 270, 116, [186, 62, 74, 255]) },
    { id: 'st_eyewhite-r', name: 'eyewhite-r', depthMedian: 0.22, rgba: mk(218, 72, 242, 86, [252, 250, 248, 255]) },
    { id: 'st_irides-r', name: 'irides-r', depthMedian: 0.20, rgba: mk(224, 72, 236, 86, [120, 24, 36, 255]) },
    { id: 'st_eyelash-r', name: 'eyelash-r', depthMedian: 0.25, rgba: mk(214, 68, 244, 80, [36, 18, 22, 255]) },
    { id: 'st_eyewhite-l', name: 'eyewhite-l', depthMedian: 0.22, rgba: mk(270, 72, 294, 86, [252, 250, 248, 255]) },
    { id: 'st_irides-l', name: 'irides-l', depthMedian: 0.20, rgba: mk(276, 72, 288, 86, [120, 24, 36, 255]) },
    { id: 'st_eyelash-l', name: 'eyelash-l', depthMedian: 0.25, rgba: mk(268, 68, 298, 80, [36, 18, 22, 255]) },
    { id: 'st_front_hair', name: 'front hair', depthMedian: 0.12, rgba: mk(182, 10, 330, 112, [148, 32, 42, 255]) },
  ];

  const { bundle, landmarks } = buildSeeThroughBundle(rawLayers, w, h, '绯岚测试');

  // Handedness check: viewer-left arm & eye must be *_l
  const armL = bundle.layers.find((l) => l.role === 'arm_l');
  const armR = bundle.layers.find((l) => l.role === 'arm_r');
  assert.ok(armL && armR);
  assert.ok(armL.pivot[0] < 0.5, 'viewer-left arm_l should pivot left of center');
  assert.ok(armR.pivot[0] > 0.5, 'viewer-right arm_r should pivot right of center');

  const scleraL = bundle.layers.find((l) => l.role === 'eye_sclera_l');
  const scleraR = bundle.layers.find((l) => l.role === 'eye_sclera_r');
  const irisL = bundle.layers.find((l) => l.role === 'eye_iris_l');
  const irisR = bundle.layers.find((l) => l.role === 'eye_iris_r');
  assert.ok(scleraL && scleraR && irisL && irisR);
  assert.equal(irisL.clipTo, scleraL.id);
  assert.equal(irisR.clipTo, scleraR.id);
  assert.ok(landmarks.eyeL[0] < landmarks.eyeR[0]);

  // Synthesized closed lids & mouth cavity/tongue/teeth
  assert.equal(bundle.layers.filter((l) => l.role.startsWith('eye_lid_closed')).length, 2);
  const mouthCav = bundle.layers.find((l) => l.role === 'mouth_cavity');
  const mouthTongue = bundle.layers.find((l) => l.role === 'mouth_tongue');
  assert.ok(mouthCav && mouthTongue && mouthTongue.clipTo === mouthCav.id);

  // Unique Z-orders & skirt 3-chain physics
  assert.equal(new Set(bundle.layers.map((l) => l.zOrder)).size, bundle.layers.length);
  assert.ok(bundle.physicsChains.some((c) => c.id === 'ai_chain_skirt_c'));
  assert.ok(bundle.physicsChains.some((c) => c.id === 'st_chain_back_hair'));

  // Mock perception maps for QA gate verification
  const depth = new Uint8ClampedArray(w * h * 4);
  fillRect(depth, w, h, 100, 100, 200, 200, [40, 40, 40, 255]);
  fillRect(depth, w, h, 200, 200, 300, 300, [220, 220, 220, 255]);
  const qa = runAutomatedQaGates(
    { passed: true, width: w, height: h, aspectRatio: 1, foregroundCoverage: 0.45, backgroundCleanliness: 0.95, hasTransparency: true, notes: [] },
    { width: w, height: h, cutoutRgba: depth, depthRgba: depth, normalRgba: depth, clayRgba: depth, metalnessRgba: depth },
    landmarks,
    bundle,
    { confirmedRights: true, intendedUse: 'original', confirmedAtIso: new Date().toISOString() }
  );
  assert.equal(qa.score, 100, `Expected 100 QA score, got ${qa.score}: ${JSON.stringify(qa.gates)}`);
});
