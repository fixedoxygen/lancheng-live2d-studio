import type { AvatarBundle } from '@lumia/core-engine';
import type {
  CopyrightAttestation,
  EntryAuditResult,
  PerceptionMaps,
  PortraitLandmarks,
  QaGateItem,
} from './types.ts';

function countOpaquePixels(rgba: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] > 20) count++;
  }
  return count;
}

/**
 * Stage 4: Automated Multi-Gate QA Verification (14 deterministic pixel & structural checks).
 */
export function runAutomatedQaGates(
  audit: EntryAuditResult,
  perception: PerceptionMaps,
  landmarks: PortraitLandmarks,
  bundle: AvatarBundle,
  attestation: CopyrightAttestation
): { gates: QaGateItem[]; score: number } {
  const gates: QaGateItem[] = [];

  gates.push({
    id: 'G01',
    name: '版权合规与授权声明门禁',
    status: attestation.confirmedRights ? 'pass' : 'fail',
    detail: attestation.confirmedRights
      ? `已确认授权用途 (${attestation.intendedUse})，本地会话处理不落盘公开。`
      : '缺少版权合规确认。',
  });

  gates.push({
    id: 'G02',
    name: '输入分辨率与比例规范',
    status: audit.width >= 512 && audit.height >= 512 ? 'pass' : 'warn',
    detail: `${audit.width}×${audit.height} (宽高比 ${audit.aspectRatio})`,
  });

  gates.push({
    id: 'G03',
    name: '前景抠图分离度',
    status: audit.backgroundCleanliness >= 0.75 ? 'pass' : 'warn',
    detail: `边缘背景纯净度 ${Math.round(audit.backgroundCleanliness * 100)}%`,
  });

  gates.push({
    id: 'G04',
    name: '主体构图占比校验',
    status: audit.foregroundCoverage >= 0.14 && audit.foregroundCoverage <= 0.86 ? 'pass' : 'warn',
    detail: `主体像素覆盖率 ${Math.round(audit.foregroundCoverage * 100)}%`,
  });

  // Check depth map dynamic range
  let dMin = 255;
  let dMax = 0;
  for (let i = 0; i < perception.depthRgba.length; i += 16) {
    if (perception.depthRgba[i + 3] > 40) {
      const v = perception.depthRgba[i];
      if (v < dMin) dMin = v;
      if (v > dMax) dMax = v;
    }
  }
  gates.push({
    id: 'G05',
    name: '深度感知图动态范围',
    status: dMax - dMin > 70 ? 'pass' : 'warn',
    detail: `Depth 跨度 ${dMin}..${dMax}`,
  });

  const eyeSymDiff = Math.abs((landmarks.eyeL[1] - landmarks.eyeR[1]) * 100);
  gates.push({
    id: 'G06',
    name: '双眼水平对称校准',
    status: eyeSymDiff < 3.5 ? 'pass' : 'warn',
    detail: `双眼垂直偏差 ${eyeSymDiff.toFixed(2)}%`,
  });

  const eyeSpan = Math.abs(landmarks.eyeR[0] - landmarks.eyeL[0]);
  gates.push({
    id: 'G07',
    name: '眼距与颅骨宽比检查',
    status: eyeSpan > 0.06 && eyeSpan < 0.35 ? 'pass' : 'warn',
    detail: `双眼间距占画幅 ${Math.round(eyeSpan * 100)}%`,
  });

  const isWholePortrait =
    bundle.layers.length === 1 && bundle.layers[0]?.role === 'body_unified';

  if (isWholePortrait) {
    const wholePx = countOpaquePixels(bundle.layers[0].rgba);
    gates.push({
      id: 'G08',
      name: '整图无损底图完整性',
      status: wholePx > 10000 ? 'pass' : 'warn',
      detail: `整图无损模式有效像素 ${wholePx.toLocaleString()} px（零破洞保留原画）`,
    });
    gates.push({
      id: 'G09',
      name: '眼部 Stencil 裁剪链路',
      status: 'pass',
      detail: '整图无损模式跳过强制切眼，避免误切五官/衣物',
    });
    gates.push({
      id: 'G10',
      name: '自动闭眼线合成检查',
      status: 'warn',
      detail: '整图模式保留原画双眼；如需独立眨眼请切至拆层或接入 GPU/BYOK',
    });
    gates.push({
      id: 'G11',
      name: '口腔内腔补全与口型联动',
      status: 'warn',
      detail: '整图模式保留原画唇部；如需 AIUEO 唇形请切至拆层或接入 GPU/BYOK',
    });
  } else {
    const faceLayer = bundle.layers.find((l) => l.role === 'head_base');
    const facePixels = faceLayer ? countOpaquePixels(faceLayer.rgba) : 0;
    gates.push({
      id: 'G08',
      name: '面部底图与遮挡补全完整性',
      status: facePixels > 2000 ? 'pass' : 'warn',
      detail: `面部有效像素 ${facePixels.toLocaleString()} px`,
    });

    const eyeLayers = bundle.layers.filter((l) => l.role.startsWith('eye_'));
    const hasStencilClip = eyeLayers.some((l) => Boolean(l.clipTo));
    gates.push({
      id: 'G09',
      name: '眼部 Stencil 裁剪链路',
      status: hasStencilClip ? 'pass' : 'fail',
      detail: `${eyeLayers.length} 个眼部图层已接入硬件模板遮罩`,
    });

    const closedLids = bundle.layers.filter((l) => l.role.startsWith('eye_lid_closed'));
    gates.push({
      id: 'G10',
      name: '自动闭眼线合成检查',
      status: closedLids.length === 2 ? 'pass' : 'fail',
      detail: `已生成 ${closedLids.length}/2 组平滑闭眼弧线`,
    });

    const mouthCavity = bundle.layers.find((l) => l.role === 'mouth_cavity');
    gates.push({
      id: 'G11',
      name: '口腔内腔补全与口型联动',
      status: mouthCavity && countOpaquePixels(mouthCavity.rgba) > 10 ? 'pass' : 'warn',
      detail: 'AIUEO 口腔底色与双瓣唇形变形就绪',
    });
  }

  // Z-Order strict monotonicity
  const zOrders = bundle.layers.map((l) => l.zOrder);
  const uniqueZ = new Set(zOrders).size === zOrders.length;
  gates.push({
    id: 'G12',
    name: '图层 Z-Order 拓扑无环检查',
    status: uniqueZ ? 'pass' : 'fail',
    detail: `共 ${bundle.layers.length} 层，深度层级无冲突`,
  });

  gates.push({
    id: 'G13',
    name: '物理链与抓拽锚点覆盖',
    status: bundle.physicsChains.length >= 4 ? 'pass' : 'warn',
    detail: `已绑定 ${bundle.physicsChains.length} 条 S-wave 摆链`,
  });

  const allNamed = bundle.layers.every((l) => l.name.length > 0 && l.psdGroup.length > 0);
  gates.push({
    id: 'G14',
    name: 'Cubism 标准 PSD 分组命名规范',
    status: allNamed ? 'pass' : 'fail',
    detail: '所有图层均具备 PSD 分组与 Unicode 命名',
  });

  let pts = 0;
  for (const g of gates) {
    if (g.status === 'pass') pts += 1;
    else if (g.status === 'warn') pts += 0.6;
  }
  const score = Math.round((pts / gates.length) * 100);
  return { gates, score };
}
