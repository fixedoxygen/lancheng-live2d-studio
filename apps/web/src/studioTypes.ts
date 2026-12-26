import type {
  ArtStyleId,
  LayerGroupId,
  MaterialPresetId,
  RelightPresetId,
  ScenePresetId,
} from '@lumia/core-engine';

export type TabId = 'stage' | 'generator' | 'physics' | 'export';
export type PerceptionView = 'cutout' | 'depth' | 'normal' | 'clay' | 'metalness';

export interface LoadedSourceImage {
  name: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  base64Png: string;
}

export const SCENE_LABELS: Array<{ id: ScenePresetId; label: string }> = [
  { id: 'atelier', label: '岚澄画室' },
  { id: 'rainy_study', label: '雨夜书房' },
  { id: 'observatory', label: '观星台' },
  { id: 'greenhouse', label: '玻璃花房' },
  { id: 'moon_terrace', label: '月夜露台' },
  { id: 'white_studio', label: '纯白摄影棚' },
];

export const RELIGHT_LABELS: Array<{ id: RelightPresetId; label: string }> = [
  { id: 'albedo', label: '原画' },
  { id: 'twilight', label: '暮光' },
  { id: 'candle', label: '烛火' },
  { id: 'moonlight', label: '月夜提灯' },
];

export const ART_STYLE_LABELS: Array<{ id: ArtStyleId; label: string }> = [
  { id: 'clear', label: '清透' },
  { id: 'cel', label: '赛璐璐' },
  { id: 'acrylic', label: '丙烯笔触' },
  { id: 'goldleaf', label: '岩彩金箔' },
  { id: 'halftone', label: '网点漫画' },
  { id: 'holographic', label: '全息镭射' },
  { id: 'watercolor', label: '水彩' },
];

export const SOLO_LABELS: Array<{ id: LayerGroupId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'hair', label: '头发' },
  { id: 'face', label: '五官' },
  { id: 'body', label: '身体' },
  { id: 'skirt', label: '裙摆' },
  { id: 'accessories', label: '饰品' },
];

export const MATERIAL_LABELS: Array<{ id: MaterialPresetId; label: string }> = [
  { id: 'silk', label: '轻盈丝绸' },
  { id: 'standard', label: '标准布料' },
  { id: 'heavy', label: '厚重织物' },
  { id: 'stiff', label: '硬质材质' },
];

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function rgbaToImageData(rgba: Uint8ClampedArray, w: number, h: number): ImageData {
  return new ImageData(new Uint8ClampedArray(rgba), w, h);
}

export async function decodeImageFileToRgba(
  src: string | File,
  maxEdge = 1536
): Promise<LoadedSourceImage> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  const url = typeof src === 'string' ? src : URL.createObjectURL(src);

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('图片加载失败'));
      img.src = url;
    });
  } finally {
    if (typeof src !== 'string') URL.revokeObjectURL(url);
  }

  const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const dataUrl = c.toDataURL('image/png');
  const base64Png = dataUrl.split(',')[1] ?? '';
  const name = typeof src === 'string' ? src.split('/').pop() ?? 'sample.png' : src.name;
  return { name, width: w, height: h, rgba, base64Png };
}
