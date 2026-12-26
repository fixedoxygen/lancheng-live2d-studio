export * from './types.ts';
export * from './entryAudit.ts';
export * from './perception.ts';
export * from './decomposer.ts';
export * from './seeThroughAdapter.ts';
export * from './qaGates.ts';
export * from './backends.ts';

import { runEntryAudit } from './entryAudit.ts';
import { generatePerceptionMaps } from './perception.ts';
import {
  buildWholePortraitBundle,
  decomposePortraitToBundle,
  detectPortraitLandmarks,
  requestByokGeminiGuidance,
} from './decomposer.ts';
import { buildSeeThroughBundle } from './seeThroughAdapter.ts';
import {
  decodePngBase64ToRgba,
  requestByokGeminiImageEdit,
  requestLocalGpuWorker,
} from './backends.ts';
import { runAutomatedQaGates } from './qaGates.ts';
import type {
  ExternalLayerOverrides,
  PipelineOptions,
  PipelineResult,
  PortraitLandmarks,
} from './types.ts';

export async function runOneClickPipeline(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  opts: PipelineOptions,
  imageBase64ForBackend?: string
): Promise<PipelineResult> {
  const audit = runEntryAudit(srcRgba, width, height, opts.attestation);
  if (!opts.attestation.confirmedRights) {
    throw new Error('未完成风控合规确认，已阻止处理。');
  }

  let perception = generatePerceptionMaps(srcRgba, width, height);
  let landmarks: PortraitLandmarks =
    opts.landmarks ?? detectPortraitLandmarks(perception.cutoutRgba, width, height);
  let vlmCritique: string | undefined;
  let seeThroughBundle: PipelineResult['bundle'] | null = null;
  const overrides: ExternalLayerOverrides = { ...(opts.externalOverrides ?? {}) };

  if (opts.backend === 'local-gpu-worker') {
    if (!imageBase64ForBackend) {
      throw new Error('缺少 Base64 图像数据，无法调用本地 GPU 服务。');
    }
    const url = opts.localWorkerUrl || 'http://127.0.0.1:8787';
    const workerRes = await requestLocalGpuWorker(
      url,
      imageBase64ForBackend,
      landmarks,
      opts.preferredLocalBackend ?? 'see_through'
    );
    const [cutoutRgba, depthRgba, normalRgba, clayRgba] = await Promise.all([
      decodePngBase64ToRgba(workerRes.cutoutPng, width, height),
      decodePngBase64ToRgba(workerRes.depthPng, width, height),
      decodePngBase64ToRgba(workerRes.normalPng, width, height),
      decodePngBase64ToRgba(workerRes.clayPng, width, height),
    ]);
    perception = {
      ...perception,
      cutoutRgba,
      depthRgba,
      normalRgba,
      clayRgba,
    };
    if (workerRes.inpaintedFacePng) {
      overrides.inpaintedFaceRgba = await decodePngBase64ToRgba(
        workerRes.inpaintedFacePng,
        width,
        height
      );
    }
    if (workerRes.semanticLayers && workerRes.semanticLayers.length > 0) {
      const targetW = workerRes.semanticLayers[0].width ?? width;
      const targetH = workerRes.semanticLayers[0].height ?? height;
      const decoded = await Promise.all(
        workerRes.semanticLayers.map(async (item) => ({
          id: item.id,
          name: item.name,
          zOrder: item.zOrder,
          depthMedian: item.depthMedian,
          bbox: item.bbox,
          rgba: await decodePngBase64ToRgba(item.png, targetW, targetH),
        }))
      );
      const built = buildSeeThroughBundle(
        decoded,
        targetW,
        targetH,
        opts.characterName ?? 'See-through 精拆数字人'
      );
      seeThroughBundle = built.bundle;
      landmarks = built.landmarks;
      vlmCritique = `已通过本地 See-through 引擎完成 ${workerRes.semanticLayers.length} 层语义精拆，并自动绑定双眼模板裁剪、闭眼弧线、口腔口型与发丝/裙摆物理链。`;
    } else {
      if (!opts.landmarks) {
        landmarks = detectPortraitLandmarks(perception.cutoutRgba, width, height);
      }
      vlmCritique = '已使用本地 Python GPU 服务完成抠图、法线估计与局部遮挡修补。';
    }
  } else if (opts.backend === 'byok-gemini-nb3' && opts.byokApiKey && imageBase64ForBackend) {
    const res = await requestByokGeminiGuidance(
      imageBase64ForBackend,
      opts.byokApiKey,
      opts.byokModel
    );
    if (res.landmarks) {
      landmarks = {
        ...landmarks,
        ...res.landmarks,
      };
    }
    vlmCritique = res.critique;

    if (opts.enableByokImageEdit) {
      try {
        const [closedB64, amodalB64] = await Promise.all([
          requestByokGeminiImageEdit(
            imageBase64ForBackend,
            opts.byokApiKey,
            'Keep the exact same character identity, pose, proportions, lighting, and solid white background. Only change both eyes to gently smiling closed eyelids for Live2D blinking.'
          ),
          requestByokGeminiImageEdit(
            imageBase64ForBackend,
            opts.byokApiKey,
            'Keep the exact same character identity, head shape, pose, lighting, and hair. Cleanly remove only the eyes, eyelashes, and mouth to reveal smooth matching skin underneath for Live2D under-layer rigging.'
          ),
        ]);
        if (closedB64) {
          overrides.closedEyesRgba = await decodePngBase64ToRgba(closedB64, width, height);
        }
        if (amodalB64) {
          overrides.inpaintedFaceRgba = await decodePngBase64ToRgba(amodalB64, width, height);
        }
        if (closedB64 || amodalB64) {
          vlmCritique = `${vlmCritique}（已合成云端闭眼/底脸图层）`;
        }
      } catch {
        vlmCritique = `${vlmCritique}（云端图像编辑不可用，已自动回退本地语义拆层）`;
      }
    }
  }

  const hasExternalPlates = Boolean(
    overrides.backHairRgba ||
      overrides.inpaintedFaceRgba ||
      overrides.frontHairCleanRgba ||
      overrides.torsoCleanRgba
  );
  const useWholePortrait =
    !seeThroughBundle &&
    (opts.rigMode === 'whole-portrait' ||
      ((opts.rigMode === undefined || opts.rigMode === 'auto') &&
        opts.backend === 'local-zero-gpu' &&
        !hasExternalPlates));

  const bundle =
    seeThroughBundle ??
    (useWholePortrait
      ? buildWholePortraitBundle(
          perception,
          landmarks,
          opts.characterName ?? 'AI 整图 2.5D 角色',
          opts.backend
        )
      : decomposePortraitToBundle(
          perception,
          landmarks,
          opts.characterName ?? 'AI 生成数字人',
          opts.backend,
          overrides
        ));

  if (useWholePortrait && !vlmCritique) {
    vlmCritique =
      '已启用「整图无损 2.5D 模式」：零破洞保留原画全部细节，驱动转头、呼吸、侧发与裙摆物理。若需眼皮眨眼/嘴部独立分层，可先校准关键点再切到「实验性自动拆层」或接入本地 GPU / BYOK 分割服务。';
  }

  const { gates, score } = runAutomatedQaGates(
    audit,
    perception,
    landmarks,
    bundle,
    opts.attestation
  );
  bundle.qaScore = score;

  return {
    audit,
    perception,
    landmarks,
    bundle,
    qaGates: gates,
    overallScore: score,
    backendUsed: opts.backend,
    vlmCritique,
  };
}
