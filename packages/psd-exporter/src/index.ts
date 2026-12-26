export type PsdBlendMode = 'normal' | 'multiply' | 'additive' | 'screen';

const PSD_BLEND_KEY: Record<PsdBlendMode, string> = {
  normal: 'norm',
  multiply: 'mul ',
  additive: 'lddg',
  screen: 'scrn',
};

export type PsdLayerNode =
  | {
      kind: 'layer';
      name: string;
      width: number;
      height: number;
      /** Full RGBA buffer of size width * height * 4 (or already trimmed to bounds). */
      rgba: Uint8ClampedArray | Uint8Array;
      /** Offset in document canvas space; defaults to (0, 0). */
      left?: number;
      top?: number;
      visible?: boolean;
      opacity?: number;
      clipping?: boolean;
      /** Photoshop/Cubism blend mode key ('norm' / 'mul ' / 'lddg' / 'scrn'). */
      blendMode?: PsdBlendMode;
      /** Automatically trim fully transparent borders to reduce PSD size. Default: true. */
      autoTrim?: boolean;
    }
  | {
      kind: 'group';
      name: string;
      visible?: boolean;
      opened?: boolean;
      /** Children ordered top-to-bottom as displayed in Photoshop / Live2D Cubism. */
      children: PsdLayerNode[];
    };

export interface PsdDocument {
  width: number;
  height: number;
  /** Layers ordered top-to-bottom (index 0 = topmost layer in Photoshop / Cubism). */
  layers: PsdLayerNode[];
  /** Optional pre-composited RGBA buffer (width * height * 4). If omitted, composed automatically. */
  compositeRgba?: Uint8ClampedArray | Uint8Array;
}

class BinaryWriter {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
  }

  get position(): number {
    return this.len;
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  u16(v: number): void {
    this.ensure(2);
    this.buf[this.len++] = (v >>> 8) & 0xff;
    this.buf[this.len++] = v & 0xff;
  }

  i16(v: number): void {
    this.u16(v < 0 ? 0x10000 + v : v);
  }

  u32(v: number): void {
    this.ensure(4);
    this.buf[this.len++] = (v >>> 24) & 0xff;
    this.buf[this.len++] = (v >>> 16) & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
    this.buf[this.len++] = v & 0xff;
  }

  i32(v: number): void {
    this.u32(v >>> 0);
  }

  patchU32(offset: number, v: number): void {
    this.buf[offset] = (v >>> 24) & 0xff;
    this.buf[offset + 1] = (v >>> 16) & 0xff;
    this.buf[offset + 2] = (v >>> 8) & 0xff;
    this.buf[offset + 3] = v & 0xff;
  }

  ascii(str: string): void {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      this.buf[this.len++] = str.charCodeAt(i) & 0x7f;
    }
  }

  bytes(data: Uint8Array): void {
    this.ensure(data.length);
    this.buf.set(data, this.len);
    this.len += data.length;
  }

  zeros(count: number): void {
    this.ensure(count);
    this.buf.fill(0, this.len, this.len + count);
    this.len += count;
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

/** Encode a single scanline using Macintosh PackBits RLE. */
export function encodePackBitsRow(row: Uint8Array): Uint8Array {
  const n = row.length;
  const out: number[] = [];
  let i = 0;

  while (i < n) {
    // Check for run of identical bytes (min length 3, or 2 at end).
    let runLen = 1;
    while (i + runLen < n && runLen < 128 && row[i + runLen] === row[i]) {
      runLen++;
    }

    if (runLen >= 3) {
      out.push((257 - runLen) & 0xff);
      out.push(row[i]);
      i += runLen;
      continue;
    }

    // Literal run until a 3+ identical byte run starts or 128 bytes reached.
    const litStart = i;
    let litLen = 0;
    while (i < n && litLen < 128) {
      if (
        i + 2 < n &&
        row[i] === row[i + 1] &&
        row[i] === row[i + 2]
      ) {
        break;
      }
      i++;
      litLen++;
    }
    if (litLen > 0) {
      out.push(litLen - 1);
      for (let k = 0; k < litLen; k++) {
        out.push(row[litStart + k]);
      }
    }
  }

  return Uint8Array.from(out);
}

interface FlatPsdRecord {
  name: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  rgba: Uint8Array;
  visible: boolean;
  opacity: number;
  clipping: boolean;
  blendMode: PsdBlendMode;
  dividerType?: 1 | 2 | 3; // 1 = open folder, 2 = closed folder, 3 = bounding divider
}

function trimRgbaBounds(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  offsetLeft: number,
  offsetTop: number
): { left: number; top: number; right: number; bottom: number; cropped: Uint8Array } {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowBase = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgba[rowBase + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { left: 0, top: 0, right: 0, bottom: 0, cropped: new Uint8Array(0) };
  }

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const cropped = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcOffset = ((minY + y) * width + minX) * 4;
    cropped.set(rgba.subarray(srcOffset, srcOffset + cw * 4), y * cw * 4);
  }

  return {
    left: offsetLeft + minX,
    top: offsetTop + minY,
    right: offsetLeft + minX + cw,
    bottom: offsetTop + minY + ch,
    cropped,
  };
}

/** Flatten top-to-bottom tree into PSD bottom-to-top record list. */
function flattenToPsdOrder(nodes: PsdLayerNode[]): FlatPsdRecord[] {
  const result: FlatPsdRecord[] = [];

  // Process bottom-to-top so PSD order matches visual stacking.
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node.kind === 'group') {
      result.push({
        name: '</Layer group>',
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        rgba: new Uint8Array(0),
        visible: node.visible ?? true,
        opacity: 255,
        clipping: false,
        blendMode: 'normal',
        dividerType: 3,
      });

      result.push(...flattenToPsdOrder(node.children));

      result.push({
        name: node.name,
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        rgba: new Uint8Array(0),
        visible: node.visible ?? true,
        opacity: 255,
        clipping: false,
        blendMode: 'normal',
        dividerType: node.opened === false ? 2 : 1,
      });
    } else {
      const left = node.left ?? 0;
      const top = node.top ?? 0;
      if (node.autoTrim !== false) {
        const trimmed = trimRgbaBounds(node.rgba, node.width, node.height, left, top);
        result.push({
          name: node.name,
          left: trimmed.left,
          top: trimmed.top,
          right: trimmed.right,
          bottom: trimmed.bottom,
          rgba: trimmed.cropped,
          visible: node.visible ?? true,
          opacity: Math.max(0, Math.min(255, Math.round(node.opacity ?? 255))),
          clipping: node.clipping ?? false,
          blendMode: node.blendMode ?? 'normal',
        });
      } else {
        result.push({
          name: node.name,
          left,
          top,
          right: left + node.width,
          bottom: top + node.height,
          rgba: new Uint8Array(node.rgba),
          visible: node.visible ?? true,
          opacity: Math.max(0, Math.min(255, Math.round(node.opacity ?? 255))),
          clipping: node.clipping ?? false,
          blendMode: node.blendMode ?? 'normal',
        });
      }
    }
  }

  return result;
}

function compositeLayers(
  width: number,
  height: number,
  recordsBottomToTop: FlatPsdRecord[]
): Uint8Array {
  const out = new Uint8Array(width * height * 4);

  for (const rec of recordsBottomToTop) {
    if (!rec.visible || rec.dividerType !== undefined) continue;
    const rw = rec.right - rec.left;
    const rh = rec.bottom - rec.top;
    if (rw <= 0 || rh <= 0) continue;

    const layerAlphaScale = rec.opacity / 255;
    for (let y = 0; y < rh; y++) {
      const dy = rec.top + y;
      if (dy < 0 || dy >= height) continue;
      for (let x = 0; x < rw; x++) {
        const dx = rec.left + x;
        if (dx < 0 || dx >= width) continue;
        const si = (y * rw + x) * 4;
        const sa = (rec.rgba[si + 3] / 255) * layerAlphaScale;
        if (sa <= 0) continue;

        const di = (dy * width + dx) * 4;
        const da = out[di + 3] / 255;
        const outA = sa + da * (1 - sa);
        if (outA <= 0) continue;

        out[di] = Math.round((rec.rgba[si] * sa + out[di] * da * (1 - sa)) / outA);
        out[di + 1] = Math.round((rec.rgba[si + 1] * sa + out[di + 1] * da * (1 - sa)) / outA);
        out[di + 2] = Math.round((rec.rgba[si + 2] * sa + out[di + 2] * da * (1 - sa)) / outA);
        out[di + 3] = Math.round(outA * 255);
      }
    }
  }

  return out;
}

interface EncodedChannel {
  channelId: number; // 0, 1, 2, -1
  rowCounts: number[];
  encodedRows: Uint8Array[];
  totalSize: number; // 2 (compression) + 2*h (row counts) + compressed bytes
}

function encodePlanarChannelRle(
  rgba: Uint8Array,
  width: number,
  height: number,
  channelOffset: number,
  channelId: number
): EncodedChannel {
  if (width <= 0 || height <= 0) {
    return {
      channelId,
      rowCounts: [],
      encodedRows: [],
      totalSize: 2, // Raw compression=0 with zero pixel bytes
    };
  }

  const rowBuf = new Uint8Array(width);
  const rowCounts: number[] = [];
  const encodedRows: Uint8Array[] = [];
  let payloadSize = 0;

  for (let y = 0; y < height; y++) {
    const base = y * width * 4 + channelOffset;
    for (let x = 0; x < width; x++) {
      rowBuf[x] = rgba[base + x * 4];
    }
    const rle = encodePackBitsRow(rowBuf);
    rowCounts.push(rle.length);
    encodedRows.push(rle);
    payloadSize += rle.length;
  }

  return {
    channelId,
    rowCounts,
    encodedRows,
    totalSize: 2 + height * 2 + payloadSize,
  };
}

function sanitizeAsciiName(name: string): string {
  let ascii = '';
  for (let i = 0; i < name.length && ascii.length < 250; i++) {
    const code = name.charCodeAt(i);
    ascii += code >= 32 && code <= 126 ? name[i] : '_';
  }
  return ascii || 'Layer';
}

function writePascalNamePadded4(w: BinaryWriter, name: string): void {
  const safe = sanitizeAsciiName(name);
  w.u8(safe.length);
  w.ascii(safe);
  const total = 1 + safe.length;
  const pad = (4 - (total % 4)) % 4;
  w.zeros(pad);
}

function writeUnicodeNameChunk(w: BinaryWriter, name: string): void {
  w.ascii('8BIM');
  w.ascii('luni');
  const charCount = name.length;
  const rawLen = 4 + charCount * 2;
  const paddedLen = Math.ceil(rawLen / 4) * 4;
  w.u32(paddedLen);
  w.u32(charCount);
  for (let i = 0; i < charCount; i++) {
    w.u16(name.charCodeAt(i));
  }
  w.zeros(paddedLen - rawLen);
}

function writeSectionDividerChunk(w: BinaryWriter, dividerType: 1 | 2 | 3): void {
  w.ascii('8BIM');
  w.ascii('lsct');
  w.u32(4);
  w.u32(dividerType);
}

/**
 * Encode a layered RGBA document into a valid binary Adobe Photoshop (.psd) file
 * compatible with Adobe Photoshop, Photopea, and Live2D Cubism Editor.
 */
export function encodePsd(doc: PsdDocument): Uint8Array {
  const { width, height } = doc;
  if (width <= 0 || height <= 0 || width > 30000 || height > 30000) {
    throw new Error(`Invalid PSD dimensions: ${width}x${height}`);
  }

  const records = flattenToPsdOrder(doc.layers);
  const composite = doc.compositeRgba
    ? new Uint8Array(doc.compositeRgba)
    : compositeLayers(width, height, records);

  const encodedLayers: EncodedChannel[][] = records.map((rec) => {
    const rw = rec.right - rec.left;
    const rh = rec.bottom - rec.top;
    return [
      encodePlanarChannelRle(rec.rgba, rw, rh, 0, 0),
      encodePlanarChannelRle(rec.rgba, rw, rh, 1, 1),
      encodePlanarChannelRle(rec.rgba, rw, rh, 2, 2),
      encodePlanarChannelRle(rec.rgba, rw, rh, 3, -1),
    ];
  });

  const w = new BinaryWriter();

  // 1. Header (26 bytes)
  w.ascii('8BPS');
  w.u16(1); // Version 1
  w.zeros(6); // Reserved
  w.u16(4); // RGBA channels
  w.u32(height);
  w.u32(width);
  w.u16(8); // 8-bit depth
  w.u16(3); // RGB Color Mode

  // 2. Color Mode Data
  w.u32(0);

  // 3. Image Resources
  w.u32(0);

  // 4. Layer and Mask Information
  const layerMaskLenOffset = w.position;
  w.u32(0); // Patched later
  const layerMaskStart = w.position;

  // 4a. Layer Info
  const layerInfoLenOffset = w.position;
  w.u32(0); // Patched later
  const layerInfoStart = w.position;

  // Negative layer count tells Photoshop the merged image alpha channel is transparency.
  w.i16(-records.length);

  // Layer Records
  for (let idx = 0; idx < records.length; idx++) {
    const rec = records[idx];
    const channels = encodedLayers[idx];

    w.i32(rec.top);
    w.i32(rec.left);
    w.i32(rec.bottom);
    w.i32(rec.right);
    w.u16(4);

    for (const ch of channels) {
      w.i16(ch.channelId);
      w.u32(ch.totalSize);
    }

    w.ascii('8BIM');
    w.ascii(PSD_BLEND_KEY[rec.blendMode] ?? 'norm');
    w.u8(rec.opacity);
    w.u8(rec.clipping ? 1 : 0);

    // Bit 1 (2): invisible when 1. Bit 3 (8) & Bit 4 (16): pixel data irrelevant for folder markers.
    let flags = rec.visible ? 0 : 2;
    if (rec.dividerType !== undefined) {
      flags |= 24; // 0x18
    }
    w.u8(flags);
    w.u8(0); // Filler

    const extraLenOffset = w.position;
    w.u32(0); // Patched later
    const extraStart = w.position;

    w.u32(0); // Layer mask data length
    w.u32(0); // Blending ranges length
    writePascalNamePadded4(w, rec.name);
    writeUnicodeNameChunk(w, rec.name);
    if (rec.dividerType !== undefined) {
      writeSectionDividerChunk(w, rec.dividerType);
    }

    w.patchU32(extraLenOffset, w.position - extraStart);
  }

  // Channel Image Data
  for (let idx = 0; idx < records.length; idx++) {
    const channels = encodedLayers[idx];
    for (const ch of channels) {
      if (ch.rowCounts.length === 0) {
        w.u16(0); // Raw compression with 0 bytes
      } else {
        w.u16(1); // RLE PackBits
        for (const cnt of ch.rowCounts) {
          w.u16(cnt);
        }
        for (const row of ch.encodedRows) {
          w.bytes(row);
        }
      }
    }
  }

  // Layer Info must be padded to even byte count.
  if ((w.position - layerInfoStart) % 2 !== 0) {
    w.u8(0);
  }
  w.patchU32(layerInfoLenOffset, w.position - layerInfoStart);

  // Global Layer Mask Info
  w.u32(0);

  w.patchU32(layerMaskLenOffset, w.position - layerMaskStart);

  // 5. Merged Image Data (RLE planar: R, G, B, A)
  const compChannels = [
    encodePlanarChannelRle(composite, width, height, 0, 0),
    encodePlanarChannelRle(composite, width, height, 1, 1),
    encodePlanarChannelRle(composite, width, height, 2, 2),
    encodePlanarChannelRle(composite, width, height, 3, -1),
  ];

  w.u16(1); // PackBits RLE
  for (const ch of compChannels) {
    for (const cnt of ch.rowCounts) {
      w.u16(cnt);
    }
  }
  for (const ch of compChannels) {
    for (const row of ch.encodedRows) {
      w.bytes(row);
    }
  }

  return w.toUint8Array();
}
