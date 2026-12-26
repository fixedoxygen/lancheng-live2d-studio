import type {
  AnatomicalRig,
  AvatarBundle,
  AvatarLayerSpec,
  PhysicsChainSpec,
} from '@lumia/core-engine';
import type {
  DecompositionBackend,
  PerceptionMaps,
  PortraitLandmarks,
} from './types.ts';
import { applySubpixelEdgeAA, dilateTransparentRgb } from './imageOps.ts';

/**
 * Non-destructive Whole-Portrait 2.5D Rig builder for arbitrary uploaded illustrations.
 * Keeps 100% original art fidelity (zero rectangular holes, zero fake eyes stuck on cleavage)
 * while attaching anatomical head/body tilting, breathing, hair-wing sway, skirt flare, and grab pins.
 */
export function buildWholePortraitBundle(
  perception: PerceptionMaps,
  landmarks: PortraitLandmarks,
  characterName: string,
  backendUsed: DecompositionBackend
): AvatarBundle {
  const { width: w, height: h, cutoutRgba, normalRgba } = perception;
  const rgba = new Uint8ClampedArray(cutoutRgba);
  applySubpixelEdgeAA(rgba, w, h);
  dilateTransparentRgb(rgba, w, h, 3);

  const cx = (landmarks.eyeL[0] + landmarks.eyeR[0]) * 0.5;
  const eyeYAvg = (landmarks.eyeL[1] + landmarks.eyeR[1]) * 0.5;
  const hw = landmarks.headHalfWidth;
  const collarY = Math.min(landmarks.waistY - 0.08, landmarks.chinY + 0.045);
  const pelvisY = Math.min(0.94, landmarks.waistY + 0.14);
  const chestY = collarY + (landmarks.waistY - collarY) * 0.45;

  const rig: AnatomicalRig = {
    spine: {
      pelvis: [cx, pelvisY],
      waist: [cx, landmarks.waistY],
      chest: [cx, chestY],
      collar: [cx, collarY],
    },
    head: {
      neckTop: [cx, landmarks.chinY - 0.004],
      chin: [cx, landmarks.chinY],
      skullCenter: [cx, eyeYAvg],
      crown: [cx, landmarks.crownY],
      headHalfWidth: hw,
      eyeL: [landmarks.eyeL[0], landmarks.eyeL[1]],
      eyeR: [landmarks.eyeR[0], landmarks.eyeR[1]],
      mouth: [landmarks.mouth[0], landmarks.mouth[1]],
    },
    arms: {
      left: {
        shoulder: [cx - hw * 1.48, collarY + 0.032],
        elbow: [cx - hw * 2.15, collarY + 0.145],
        wrist: [cx - hw * 2.58, landmarks.waistY + 0.07],
        hand: [cx - hw * 3.15, landmarks.waistY + 0.195],
      },
      right: {
        shoulder: [cx + hw * 1.48, collarY + 0.032],
        elbow: [cx + hw * 2.15, collarY + 0.145],
        wrist: [cx + hw * 2.58, landmarks.waistY + 0.07],
        hand: [cx + hw * 3.15, landmarks.waistY + 0.195],
      },
    },
  };

  const physicsChains: PhysicsChainSpec[] = [
    {
      id: 'ai_chain_back_l',
      label: '左外侧长发',
      anchor: [Math.max(0.06, cx - hw * 1.05), eyeYAvg + 0.02],
      tip: [Math.max(0.04, cx - hw * 1.85), Math.min(0.92, landmarks.waistY + 0.04)],
      nodes: 4,
      gravityScale: 0.9,
      windScale: 1.25,
      spinScale: 0.95,
      category: 'hair',
    },
    {
      id: 'ai_chain_back_r',
      label: '右外侧长发',
      anchor: [Math.min(0.94, cx + hw * 1.05), eyeYAvg + 0.02],
      tip: [Math.min(0.96, cx + hw * 1.85), Math.min(0.92, landmarks.waistY + 0.04)],
      nodes: 4,
      gravityScale: 0.9,
      windScale: 1.25,
      spinScale: 0.95,
      category: 'hair',
    },
    {
      id: 'ai_chain_skirt_c',
      label: '下摆 / 衣摆微动',
      anchor: [cx, landmarks.waistY],
      tip: [cx, Math.min(0.96, landmarks.waistY + 0.28)],
      nodes: 4,
      gravityScale: 0.25,
      windScale: 0.65,
      spinScale: 0.42,
      category: 'skirt',
    },
  ];

  const layer: AvatarLayerSpec = {
    id: 'ai_portrait_whole',
    name: 'Portrait_Whole_整图无损2.5D',
    psdGroup: '01_Whole_Portrait',
    groupCategory: 'body',
    role: 'body_unified',
    zOrder: 10,
    depthBias: 0.5,
    pivot: [cx, eyeYAvg],
    meshGrid: [36, 48],
    renderMode: 'all',
    anatomy: {
      crownY: landmarks.crownY,
      chinY: landmarks.chinY,
      waistY: landmarks.waistY,
      headHalfWidth: hw,
    },
    rgba,
    normalRgba,
  };

  return {
    id: `ai_whole_${Date.now()}`,
    name: characterName || 'AI 整图 2.5D 角色',
    subtitle:
      backendUsed === 'local-gpu-worker'
        ? '本地 GPU 整图无损 2.5D 绑定 · 零破洞'
        : '整图无损 2.5D 绑定 · 零破洞呼吸与头发/裙摆联动',
    origin: 'ai-generated',
    width: w,
    height: h,
    layers: [layer],
    physicsChains,
    rig,
  };
}
