import type { PortraitLandmarks } from './types.ts';

export interface LocalWorkerHealth {
  ok: boolean;
  device?: string;
  capabilities?: {
    device: string;
    birefnet_rembg: boolean;
    lama_inpaint: boolean;
    neural_depth: boolean;
    see_through_23layer?: boolean;
    qwen_image_layered?: boolean;
    opencv_fallback: boolean;
  };
  message: string;
}

export interface LocalWorkerSemanticLayer {
  id: string;
  name: string;
  width?: number;
  height?: number;
  bbox?: [number, number, number, number];
  zOrder?: number;
  depthMedian?: number | null;
  png: string;
}

export interface LocalWorkerOutput {
  backendUsed?: string;
  cutoutPng: string;
  depthPng: string;
  normalPng: string;
  clayPng: string;
  inpaintedFacePng?: string;
  semanticLayers?: LocalWorkerSemanticLayer[];
}

export async function probeLocalGpuWorker(
  baseUrl = 'http://127.0.0.1:8787'
): Promise<LocalWorkerHealth> {
  const clean = baseUrl.replace(/\/+$/, '');
  try {
    const resp = await fetch(`${clean}/api/health`, { method: 'GET' });
    if (!resp.ok) {
      return { ok: false, message: `本地服务返回 HTTP ${resp.status}` };
    }
    const data = (await resp.json()) as {
      ok?: boolean;
      capabilities?: LocalWorkerHealth['capabilities'];
    };
    const caps = data.capabilities;
    const features: string[] = [];
    if (caps?.see_through_23layer) features.push('See-through 精拆');
    if (caps?.birefnet_rembg) features.push('BiRefNet');
    if (caps?.lama_inpaint) features.push('LaMa');
    if (caps?.neural_depth) features.push('NeuralDepth');
    if (features.length === 0) features.push('OpenCV Fallback');
    return {
      ok: Boolean(data.ok),
      device: caps?.device ?? 'cpu',
      capabilities: caps,
      message: `已连接 [${(caps?.device ?? 'cpu').toUpperCase()}] · ${features.join(' + ')}`,
    };
  } catch (err) {
    return {
      ok: false,
      message: `未检测到本地 GPU 服务 (${(err as Error).message})`,
    };
  }
}

export async function requestLocalGpuWorker(
  baseUrl: string,
  imageBase64Png: string,
  landmarks?: PortraitLandmarks,
  preferredBackend: 'auto' | 'see_through' | 'opencv' = 'auto'
): Promise<LocalWorkerOutput> {
  const clean = baseUrl.replace(/\/+$/, '');
  const resp = await fetch(`${clean}/api/decompose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: imageBase64Png,
      landmarks,
      preferredBackend,
    }),
  });
  if (!resp.ok) {
    throw new Error(`本地 GPU 服务拆层失败: HTTP ${resp.status}`);
  }
  return (await resp.json()) as LocalWorkerOutput;
}

/**
 * Call Gemini Image Editing (BYOK) to synthesize true amodal layers
 * (e.g., eyes-closed blink sheet or bangs/eyes-removed skin under-layer).
 */
export async function requestByokGeminiImageEdit(
  imageBase64Png: string,
  apiKey: string,
  instruction: string,
  imageModel = 'gemini-2.5-flash-image'
): Promise<string | null> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    imageModel
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: instruction },
            { inlineData: { mimeType: 'image/png', data: imageBase64Png } },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
      },
    }),
  });

  if (!resp.ok) return null;
  const json = (await resp.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
      };
    }>;
  };
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  for (const p of parts) {
    if (p.inlineData?.data) return p.inlineData.data;
  }
  return null;
}

export async function decodePngBase64ToRgba(
  base64Png: string,
  targetW: number,
  targetH: number
): Promise<Uint8ClampedArray> {
  if (typeof document === 'undefined') {
    throw new Error('decodePngBase64ToRgba requires browser DOM');
  }
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('无法解码后端返回图像'));
    img.src = `data:image/png;base64,${base64Png}`;
  });
  const c = document.createElement('canvas');
  c.width = targetW;
  c.height = targetH;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return ctx.getImageData(0, 0, targetW, targetH).data;
}
