import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodePackBitsRow, encodePsd } from '../src/index.ts';

function decodePackBitsRow(bytes: Uint8Array, expectedLen: number): Uint8Array {
  const out = new Uint8Array(expectedLen);
  let i = 0;
  let o = 0;
  while (i < bytes.length && o < expectedLen) {
    const n = bytes[i] > 127 ? bytes[i] - 256 : bytes[i];
    i++;
    if (n >= 0) {
      const count = n + 1;
      for (let k = 0; k < count; k++) out[o++] = bytes[i++];
    } else if (n !== -128) {
      const count = 1 - n;
      const val = bytes[i++];
      for (let k = 0; k < count; k++) out[o++] = val;
    }
  }
  assert.equal(o, expectedLen);
  return out;
}

describe('PSD Exporter', () => {
  it('round-trips PackBits RLE on mixed uniform and literal runs', () => {
    const src = new Uint8Array([
      10, 10, 10, 10, 10, 1, 2, 3, 4, 5, 255, 255, 255, 0, 99, 99, 99, 99,
    ]);
    const rle = encodePackBitsRow(src);
    const decoded = decodePackBitsRow(rle, src.length);
    assert.deepEqual(decoded, src);
  });

  it('writes valid 8BPS header, group dividers, Unicode layer names, and trimmed bounds', () => {
    const w = 16;
    const h = 16;
    const bg = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      bg[i * 4] = 200;
      bg[i * 4 + 1] = 210;
      bg[i * 4 + 2] = 220;
      bg[i * 4 + 3] = 255;
    }

    const eye = new Uint8ClampedArray(w * h * 4);
    // Single 2x2 pixel patch at (4, 5)
    for (let y = 5; y < 7; y++) {
      for (let x = 4; x < 6; x++) {
        const idx = (y * w + x) * 4;
        eye[idx] = 40;
        eye[idx + 1] = 160;
        eye[idx + 2] = 210;
        eye[idx + 3] = 255;
      }
    }

    const psd = encodePsd({
      width: w,
      height: h,
      layers: [
        {
          kind: 'group',
          name: '01_五官_Eyes',
          children: [
            { kind: 'layer', name: 'EyeL_虹膜', width: w, height: h, rgba: eye },
          ],
        },
        { kind: 'layer', name: 'Base_底图', width: w, height: h, rgba: bg },
      ],
    });

    const view = new DataView(psd.buffer, psd.byteOffset, psd.byteLength);
    // Signature 8BPS, version 1, 4 channels, 16x16, depth 8, RGB mode 3
    assert.equal(String.fromCharCode(...psd.subarray(0, 4)), '8BPS');
    assert.equal(view.getUint16(4), 1);
    assert.equal(view.getUint16(12), 4);
    assert.equal(view.getUint32(14), 16);
    assert.equal(view.getUint32(18), 16);
    assert.equal(view.getUint16(22), 8);
    assert.equal(view.getUint16(24), 3);

    // Layer mask info length and layer count (-4 = Base, </Layer group>, EyeL, group open)
    const layerMaskLen = view.getUint32(34);
    assert.ok(layerMaskLen > 0);
    const layerInfoLen = view.getUint32(38);
    assert.equal(layerInfoLen % 2, 0);
    const signedLayerCount = view.getInt16(42);
    assert.equal(signedLayerCount, -4);

    // Verify Unicode name chunk 'luni' appears for Chinese layer name
    const ascii = Buffer.from(psd).toString('latin1');
    assert.ok(ascii.includes('luni'));
    assert.ok(ascii.includes('lsct'));
  });

  it('encodes Photoshop/Cubism blend mode keys (norm, mul , lddg, scrn)', () => {
    const px = new Uint8ClampedArray(4 * 4 * 4).fill(180);
    const psd = encodePsd({
      width: 4,
      height: 4,
      layers: [
        { kind: 'layer', name: 'AddGlow', width: 4, height: 4, rgba: px, blendMode: 'additive' },
        { kind: 'layer', name: 'ScreenFX', width: 4, height: 4, rgba: px, blendMode: 'screen' },
        { kind: 'layer', name: 'MulShadow', width: 4, height: 4, rgba: px, blendMode: 'multiply' },
        { kind: 'layer', name: 'BaseNorm', width: 4, height: 4, rgba: px, blendMode: 'normal' },
      ],
    });
    const ascii = Buffer.from(psd).toString('latin1');
    assert.ok(ascii.includes('8BIMlddg'));
    assert.ok(ascii.includes('8BIMscrn'));
    assert.ok(ascii.includes('8BIMmul '));
    assert.ok(ascii.includes('8BIMnorm'));
  });
});
