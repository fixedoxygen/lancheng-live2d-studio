import { buildRigFromAnatomy } from './kinematics.ts';
import type { AvatarBundle, AvatarLayerSpec, PhysicsChainSpec } from './types.ts';

const W = 768;
const H = 960;

type PaintFn = (ctx: CanvasRenderingContext2D, w: number, h: number) => void;

function makeLayerRgba(paint: PaintFn): Uint8ClampedArray {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  paint(ctx, W, H);
  return ctx.getImageData(0, 0, W, H).data;
}

/** Generate smooth spherical + alpha-bevel normal map for White Clay & PBR Relighting. */
function computeLayerNormalMap(rgba: Uint8ClampedArray, pivot: [number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  const px = pivot[0] * W;
  const py = pivot[1] * H;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const a = rgba[i + 3];
      if (a === 0) continue;

      const aL = x > 0 ? rgba[(y * W + x - 1) * 4 + 3] : 0;
      const aR = x < W - 1 ? rgba[(y * W + x + 1) * 4 + 3] : 0;
      const aU = y > 0 ? rgba[((y - 1) * W + x) * 4 + 3] : 0;
      const aD = y < H - 1 ? rgba[((y + 1) * W + x) * 4 + 3] : 0;

      // Combine alpha edge gradient + gentle macro surface curvature around pivot
      const edgeDx = (aL - aR) / 255;
      const edgeDy = (aU - aD) / 255;
      const macroDx = (x - px) / (W * 0.42);
      const macroDy = -(y - py) / (H * 0.45);

      let nx = edgeDx * 0.85 + macroDx * 0.45;
      let ny = -edgeDy * 0.85 + macroDy * 0.35;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      out[i] = Math.round((nx * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[i + 3] = a;
    }
  }
  return out;
}

const LINE = '#2e3449';

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerR: number,
  innerR: number
): void {
  let rot = -Math.PI / 2;
  const step = Math.PI / spikes;
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const x = cx + Math.cos(rot) * r;
    const y = cy + Math.sin(rot) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
    rot += step;
  }
  ctx.closePath();
}

function paintHairGradient(ctx: CanvasRenderingContext2D, topY: number, botY: number): CanvasGradient {
  const g = ctx.createLinearGradient(0, topY, 0, botY);
  g.addColorStop(0, '#f7f9fd');
  g.addColorStop(0.52, '#e3ebf5');
  g.addColorStop(0.8, '#8ec9d4');
  g.addColorStop(1, '#58a6ba');
  return g;
}

/** Paint symmetrical left/right multi-strand back hair wing with cel shading, strand splits, and specular shine. */
function paintBackHairWing(ctx: CanvasRenderingContext2D, side: 'l' | 'r'): void {
  ctx.save();
  if (side === 'r') {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }

  const traceWing = () => {
    ctx.beginPath();
    ctx.moveTo(286, 218);
    ctx.bezierCurveTo(214, 322, 168, 492, 136, 656);
    ctx.quadraticCurveTo(164, 636, 178, 598);
    ctx.quadraticCurveTo(180, 650, 198, 678);
    ctx.quadraticCurveTo(212, 628, 218, 586);
    ctx.quadraticCurveTo(222, 656, 240, 698);
    ctx.bezierCurveTo(268, 616, 294, 484, 318, 336);
    ctx.closePath();
  };

  traceWing();
  ctx.fillStyle = paintHairGradient(ctx, 210, 698);
  ctx.fill();

  ctx.save();
  traceWing();
  ctx.clip();

  // Inner cast occlusion from neck/shoulders
  const shadowGrad = ctx.createLinearGradient(318, 260, 160, 560);
  shadowGrad.addColorStop(0, 'rgba(92, 114, 154, 0.42)');
  shadowGrad.addColorStop(0.55, 'rgba(116, 144, 184, 0.14)');
  shadowGrad.addColorStop(1, 'rgba(116, 144, 184, 0)');
  ctx.fillStyle = shadowGrad;
  ctx.fillRect(125, 210, 210, 500);

  // Flowing alternating cel-shadow & silver-sheen strand ribbons
  ctx.fillStyle = 'rgba(118, 140, 180, 0.28)';
  ctx.beginPath();
  ctx.moveTo(276, 232);
  ctx.bezierCurveTo(222, 342, 194, 496, 196, 668);
  ctx.bezierCurveTo(210, 535, 236, 378, 290, 250);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(298, 264);
  ctx.bezierCurveTo(258, 386, 242, 534, 240, 690);
  ctx.bezierCurveTo(262, 568, 282, 424, 314, 312);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
  ctx.beginPath();
  ctx.moveTo(262, 246);
  ctx.bezierCurveTo(206, 360, 174, 492, 156, 620);
  ctx.bezierCurveTo(176, 494, 208, 370, 268, 256);
  ctx.closePath();
  ctx.fill();

  // Delicate anime interior hair parting ink lines
  ctx.strokeStyle = 'rgba(54, 67, 94, 0.5)';
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  for (const [sx, sy, cx1, cy1, cx2, cy2, ex, ey] of [
    [264, 258, 214, 366, 188, 490, 178, 602],
    [280, 276, 244, 396, 224, 518, 218, 594],
    [296, 302, 270, 426, 254, 540, 244, 666],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(cx1, cy1, cx2, cy2, ex, ey);
    ctx.stroke();
  }

  // Glossy hair curve highlight band
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(206, 368);
  ctx.quadraticCurveTo(234, 354, 274, 366);
  ctx.stroke();
  ctx.restore();

  traceWing();
  ctx.lineWidth = 2.9;
  ctx.strokeStyle = LINE;
  ctx.stroke();
  ctx.restore();
}

/** Paint symmetrical left/right face-framing side lock with feathered root, 3D ridge, and strand ink lines. */
function paintSideHairLock(ctx: CanvasRenderingContext2D, side: 'l' | 'r'): void {
  ctx.save();
  if (side === 'r') {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }

  const traceSide = () => {
    ctx.beginPath();
    ctx.moveTo(295, 174);
    ctx.bezierCurveTo(260, 246, 252, 368, 290, 454);
    ctx.quadraticCurveTo(295, 412, 296, 376);
    ctx.quadraticCurveTo(301, 414, 307, 434);
    ctx.bezierCurveTo(308, 362, 310, 292, 322, 226);
    ctx.closePath();
  };

  traceSide();
  ctx.fillStyle = paintHairGradient(ctx, 174, 454);
  ctx.fill();

  ctx.save();
  traceSide();
  ctx.clip();

  // Inner face-facing shadow trough for cylindrical lock depth
  const trough = ctx.createLinearGradient(324, 240, 268, 340);
  trough.addColorStop(0, 'rgba(98, 122, 166, 0.36)');
  trough.addColorStop(0.58, 'rgba(130, 156, 198, 0.08)');
  trough.addColorStop(1, 'rgba(255, 255, 255, 0.16)');
  ctx.fillStyle = trough;
  ctx.fillRect(250, 170, 80, 290);

  // Specular outer crest + cheek diamond sheen
  ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
  ctx.beginPath();
  ctx.moveTo(286, 198);
  ctx.bezierCurveTo(266, 258, 264, 336, 282, 414);
  ctx.bezierCurveTo(278, 336, 280, 264, 294, 206);
  ctx.closePath();
  ctx.fill();

  // Delicate strand split lines
  ctx.strokeStyle = 'rgba(54, 67, 94, 0.48)';
  ctx.lineWidth = 1.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(296, 216);
  ctx.bezierCurveTo(284, 286, 286, 354, 296, 384);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(307, 238);
  ctx.bezierCurveTo(300, 306, 300, 366, 304, 416);
  ctx.stroke();

  // Crisp glossy highlight pill around cheek level
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(268, 278);
  ctx.quadraticCurveTo(278, 272, 290, 279);
  ctx.stroke();
  ctx.restore();

  traceSide();
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 2.6;
  ctx.stroke();
  ctx.restore();
}

function paintEyeLayers(side: 'l' | 'r', zBase: number): AvatarLayerSpec[] {
  const isLeft = side === 'l';
  const sign = isLeft ? -1 : 1;
  const cx = W * 0.5 + sign * 58;
  const cy = H * 0.275;
  const roleSuffix = isLeft ? '_l' : '_r';
  const group = isLeft ? '02_Eyes_L' : '03_Eyes_R';
  const label = isLeft ? 'L' : 'R';

  const make = (
    id: string,
    name: string,
    role: AvatarLayerSpec['role'],
    zOrder: number,
    depthBias: number,
    paint: PaintFn,
    clipTo?: string
  ): AvatarLayerSpec => {
    const rgba = makeLayerRgba(paint);
    return {
      id,
      name,
      psdGroup: group,
      groupCategory: 'face',
      role,
      zOrder,
      depthBias,
      pivot: [0.5, 0.28],
      featureCenter: [cx / W, cy / H],
      meshGrid: [12, 12],
      clipTo,
      rgba,
      normalRgba: computeLayerNormalMap(rgba, [cx / W, cy / H]),
    };
  };

  return [
    make(`eye_sclera_${side}`, `Eye${label}_Sclera_眼白`, `eye_sclera${roleSuffix}` as AvatarLayerSpec['role'], zBase, 0.72, (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, 31, 24, sign * -0.05, 0, Math.PI * 2);
      ctx.fillStyle = '#fefeff';
      ctx.fill();
      // Soft upper sclera shadow
      const g = ctx.createLinearGradient(0, cy - 24, 0, cy + 8);
      g.addColorStop(0, 'rgba(142, 166, 206, 0.42)');
      g.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.restore();
    }),
    make(`eye_iris_${side}`, `Eye${label}_Iris_星海虹膜`, `eye_iris${roleSuffix}` as AvatarLayerSpec['role'], zBase + 1, 0.73, (ctx) => {
      ctx.save();
      const ig = ctx.createLinearGradient(cx, cy - 22, cx, cy + 22);
      ig.addColorStop(0, '#133d57');
      ig.addColorStop(0.42, '#22879e');
      ig.addColorStop(0.75, '#4fc7bd');
      ig.addColorStop(1, '#f4bc58');
      ctx.beginPath();
      ctx.ellipse(cx, cy + 1, 19, 21, 0, 0, Math.PI * 2);
      ctx.fillStyle = ig;
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = '#183047';
      ctx.stroke();

      // Pupil
      ctx.beginPath();
      ctx.ellipse(cx, cy + 1, 8, 9.5, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#122238';
      ctx.fill();

      // Luminous inner crescent glow
      ctx.beginPath();
      ctx.arc(cx, cy + 7, 13, 0.25, Math.PI - 0.25);
      ctx.strokeStyle = 'rgba(255, 238, 165, 0.8)';
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.restore();
    }, `eye_sclera_${side}`),
    make(`eye_highlight_${side}`, `Eye${label}_Highlights_果冻高光`, `eye_highlight${roleSuffix}` as AvatarLayerSpec['role'], zBase + 2, 0.74, (ctx) => {
      ctx.save();
      // Main top-left specular
      ctx.beginPath();
      ctx.ellipse(cx - 8, cy - 9, 6.2, 5.2, -0.35, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();

      // Secondary bottom-right sparkle
      ctx.beginPath();
      ctx.arc(cx + 8, cy + 8, 3.1, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 250, 224, 0.94)';
      ctx.fill();

      // Star sparkle inside pupil
      drawStar(ctx, cx + 6, cy - 6, 4, 4.5, 1.7);
      ctx.fillStyle = 'rgba(255, 245, 196, 0.95)';
      ctx.fill();
      ctx.restore();
    }, `eye_sclera_${side}`),
    make(`eye_lash_${side}`, `Eye${label}_Eyelash_上下睫毛`, `eye_lash${roleSuffix}` as AvatarLayerSpec['role'], zBase + 3, 0.76, (ctx) => {
      ctx.save();
      // Upper thick lash curve
      ctx.beginPath();
      ctx.moveTo(cx - 33 * sign, cy + 4);
      ctx.quadraticCurveTo(cx - 8 * sign, cy - 29, cx + 34 * sign, cy - 8);
      ctx.quadraticCurveTo(cx - 6 * sign, cy - 21, cx - 31 * sign, cy + 6);
      ctx.closePath();
      ctx.fillStyle = '#21273d';
      ctx.fill();

      // Outer lash wing
      ctx.beginPath();
      ctx.moveTo(cx + 28 * sign, cy - 11);
      ctx.lineTo(cx + 39 * sign, cy - 16);
      ctx.lineTo(cx + 31 * sign, cy - 6);
      ctx.closePath();
      ctx.fill();

      // Double eyelid crease
      ctx.beginPath();
      ctx.moveTo(cx - 21 * sign, cy - 21);
      ctx.quadraticCurveTo(cx, cy - 31, cx + 24 * sign, cy - 19);
      ctx.strokeStyle = 'rgba(130, 98, 92, 0.58)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Lower subtle lash line
      ctx.beginPath();
      ctx.moveTo(cx - 18 * sign, cy + 21);
      ctx.quadraticCurveTo(cx, cy + 25, cx + 21 * sign, cy + 19);
      ctx.strokeStyle = 'rgba(62, 54, 72, 0.6)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }),
    make(`eye_lid_closed_${side}`, `Eye${label}_ClosedLid_笑眼闭睑`, `eye_lid_closed${roleSuffix}` as AvatarLayerSpec['role'], zBase + 4, 0.77, (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx - 32 * sign, cy + 4);
      ctx.quadraticCurveTo(cx, cy - 9, cx + 32 * sign, cy + 2);
      ctx.strokeStyle = '#21273d';
      ctx.lineWidth = 5.2;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }),
  ];
}

/**
 * Create the complete built-in original OC Digital Human bundle:
 * "Lancheng / 岚澄" (100% clean-room procedurally painted multi-layer avatar).
 */
export function createBuiltInLumiaBundle(): AvatarBundle {
  const physicsChains: PhysicsChainSpec[] = [
    {
      id: 'chain_ahoge',
      label: '星光呆毛',
      anchor: [0.5, 0.09],
      tip: [0.52, 0.03],
      nodes: 4,
      gravityScale: 1.3,
      windScale: 1.4,
      spinScale: 0.4,
      category: 'hair',
    },
    {
      id: 'chain_bangs',
      label: '前发刘海',
      anchor: [0.5, 0.14],
      tip: [0.5, 0.25],
      nodes: 4,
      gravityScale: 0.55,
      windScale: 0.65,
      spinScale: 0.2,
      category: 'hair',
    },
    {
      id: 'chain_side_l',
      label: '左鬓垂发',
      anchor: [0.35, 0.23],
      tip: [0.34, 0.48],
      nodes: 4,
      gravityScale: 1.15,
      windScale: 1.2,
      spinScale: 0.7,
      category: 'hair',
    },
    {
      id: 'chain_side_r',
      label: '右鬓垂发',
      anchor: [0.65, 0.23],
      tip: [0.66, 0.48],
      nodes: 4,
      gravityScale: 1.15,
      windScale: 1.2,
      spinScale: 0.7,
      category: 'hair',
    },
    {
      id: 'chain_back_l',
      label: '左后长发',
      anchor: [0.31, 0.3],
      tip: [0.22, 0.67],
      nodes: 4,
      gravityScale: 1.0,
      windScale: 1.35,
      spinScale: 1.1,
      category: 'hair',
    },
    {
      id: 'chain_back_r',
      label: '右后长发',
      anchor: [0.69, 0.3],
      tip: [0.78, 0.67],
      nodes: 4,
      gravityScale: 1.0,
      windScale: 1.35,
      spinScale: 1.1,
      category: 'hair',
    },
    {
      id: 'chain_ribbon',
      label: '胸口蝴蝶结',
      anchor: [0.5, 0.42],
      tip: [0.5, 0.5],
      nodes: 3,
      gravityScale: 0.6,
      windScale: 0.9,
      spinScale: 0.5,
      category: 'accessory',
    },
    {
      id: 'chain_skirt_l',
      label: '裙摆左侧',
      anchor: [0.4, 0.63],
      tip: [0.27, 0.87],
      nodes: 4,
      gravityScale: 0.45,
      windScale: 1.45,
      spinScale: 1.5,
      category: 'skirt',
    },
    {
      id: 'chain_skirt_c',
      label: '裙摆中央',
      anchor: [0.5, 0.63],
      tip: [0.5, 0.88],
      nodes: 4,
      gravityScale: 0.35,
      windScale: 1.35,
      spinScale: 1.3,
      category: 'skirt',
    },
    {
      id: 'chain_skirt_r',
      label: '裙摆右侧',
      anchor: [0.6, 0.63],
      tip: [0.73, 0.87],
      nodes: 4,
      gravityScale: 0.45,
      windScale: 1.45,
      spinScale: 1.5,
      category: 'skirt',
    },
  ];

  const layer = (
    id: string,
    name: string,
    psdGroup: string,
    groupCategory: AvatarLayerSpec['groupCategory'],
    role: AvatarLayerSpec['role'],
    zOrder: number,
    depthBias: number,
    pivot: [number, number],
    meshGrid: [number, number],
    paint: PaintFn,
    opts?: { physicsChainId?: string; metalness?: number; featureCenter?: [number, number] }
  ): AvatarLayerSpec => {
    const rgba = makeLayerRgba(paint);
    return {
      id,
      name,
      psdGroup,
      groupCategory,
      role,
      zOrder,
      depthBias,
      pivot,
      featureCenter: opts?.featureCenter,
      meshGrid,
      physicsChainId: opts?.physicsChainId,
      metalness: opts?.metalness,
      rgba,
      normalRgba: computeLayerNormalMap(rgba, pivot),
    };
  };

  const layers: AvatarLayerSpec[] = [
    // 1. Back hair (left, right, center)
    layer('hair_back_l', 'HairBack_L_左后发', '08_Hair_Back', 'hair', 'hair_back', 1, 0.14, [0.35, 0.25], [14, 20], (ctx) => {
      paintBackHairWing(ctx, 'l');
    }, { physicsChainId: 'chain_back_l' }),

    layer('hair_back_r', 'HairBack_R_右后发', '08_Hair_Back', 'hair', 'hair_back', 2, 0.14, [0.65, 0.25], [14, 20], (ctx) => {
      paintBackHairWing(ctx, 'r');
    }, { physicsChainId: 'chain_back_r' }),

    layer('hair_back_center', 'HairBack_Shadow_后发暗影', '08_Hair_Back', 'hair', 'hair_back', 3, 0.16, [0.5, 0.28], [12, 16], (ctx) => {
      ctx.save();
      const traceBackShell = () => {
        ctx.beginPath();
        ctx.moveTo(270, 230);
        ctx.quadraticCurveTo(244, 442, 248, 616);
        ctx.quadraticCurveTo(278, 636, 304, 612);
        ctx.quadraticCurveTo(334, 646, 362, 624);
        ctx.quadraticCurveTo(384, 650, 408, 624);
        ctx.quadraticCurveTo(436, 646, 464, 612);
        ctx.quadraticCurveTo(492, 636, 520, 616);
        ctx.quadraticCurveTo(524, 442, 498, 230);
        ctx.closePath();
      };

      traceBackShell();
      const bg = ctx.createLinearGradient(0, 230, 0, 648);
      bg.addColorStop(0, '#859bba');
      bg.addColorStop(0.45, '#a2b7d4');
      bg.addColorStop(0.8, '#8ec2cf');
      bg.addColorStop(1, '#6aa9ba');
      ctx.fillStyle = bg;
      ctx.fill();

      ctx.save();
      traceBackShell();
      ctx.clip();

      // Nape depth shadow under head/collar
      const nape = ctx.createRadialGradient(384, 308, 24, 384, 340, 175);
      nape.addColorStop(0, 'rgba(66, 82, 118, 0.56)');
      nape.addColorStop(0.6, 'rgba(84, 104, 146, 0.24)');
      nape.addColorStop(1, 'rgba(84, 104, 146, 0)');
      ctx.fillStyle = nape;
      ctx.fillRect(240, 225, 290, 430);

      // Vertical sculpted strand grooves & soft light ridges
      for (const offset of [-102, -62, -24, 24, 62, 102]) {
        const x = 384 + offset;
        ctx.strokeStyle = 'rgba(72, 92, 130, 0.26)';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(x * 0.94 + 384 * 0.06, 242);
        ctx.quadraticCurveTo(x * 1.02 - 384 * 0.02, 440, x, 636);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(232, 242, 255, 0.24)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(x + 7, 256);
        ctx.quadraticCurveTo(x + 9, 448, x + 6, 628);
        ctx.stroke();
      }
      ctx.restore();

      traceBackShell();
      ctx.strokeStyle = 'rgba(54, 67, 94, 0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }),

    // 2. Legs & A-pose Arms
    layer('legs', 'Body_Legs_双腿', '07_Body_Outfit', 'body', 'legs', 4, 0.34, [0.5, 0.85], [10, 12], (ctx) => {
      ctx.save();
      const fillLeg = (x: number) => {
        ctx.beginPath();
        ctx.moveTo(x - 30, 810);
        ctx.lineTo(x - 24, 948);
        ctx.lineTo(x + 24, 948);
        ctx.lineTo(x + 30, 810);
        ctx.closePath();
        ctx.fillStyle = '#fde6d9';
        ctx.fill();
        ctx.strokeStyle = LINE;
        ctx.lineWidth = 2.6;
        ctx.stroke();
      };
      fillLeg(330);
      fillLeg(438);
      ctx.restore();
    }),

    layer('arm_l', 'Body_ArmL_左臂手', '07_Body_Outfit', 'body', 'arm_l', 5, 0.36, [0.38, 0.42], [12, 18], (ctx) => {
      ctx.save();
      // Left arm sleeve (slight A-pose clear of torso)
      ctx.beginPath();
      ctx.moveTo(295, 405);
      ctx.bezierCurveTo(252, 495, 224, 600, 196, 682);
      ctx.lineTo(240, 696);
      ctx.bezierCurveTo(265, 610, 290, 520, 322, 445);
      ctx.closePath();
      ctx.fillStyle = '#f8f5ef';
      ctx.fill();
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = LINE;
      ctx.stroke();

      // Indigo cuff
      ctx.beginPath();
      ctx.moveTo(195, 672);
      ctx.lineTo(242, 686);
      ctx.lineTo(234, 712);
      ctx.lineTo(187, 698);
      ctx.closePath();
      ctx.fillStyle = '#333f68';
      ctx.fill();
      ctx.stroke();

      // Hand
      ctx.beginPath();
      ctx.moveTo(192, 702);
      ctx.quadraticCurveTo(162, 745, 144, 772);
      ctx.lineTo(156, 778);
      ctx.lineTo(176, 750);
      ctx.lineTo(168, 785);
      ctx.lineTo(182, 785);
      ctx.lineTo(196, 752);
      ctx.lineTo(212, 770);
      ctx.quadraticCurveTo(226, 735, 226, 710);
      ctx.closePath();
      ctx.fillStyle = '#fee9dc';
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }),

    layer('arm_r', 'Body_ArmR_右臂手', '07_Body_Outfit', 'body', 'arm_r', 6, 0.36, [0.62, 0.42], [12, 18], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(473, 405);
      ctx.bezierCurveTo(516, 495, 544, 600, 572, 682);
      ctx.lineTo(528, 696);
      ctx.bezierCurveTo(503, 610, 478, 520, 446, 445);
      ctx.closePath();
      ctx.fillStyle = '#f8f5ef';
      ctx.fill();
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = LINE;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(573, 672);
      ctx.lineTo(526, 686);
      ctx.lineTo(534, 712);
      ctx.lineTo(581, 698);
      ctx.closePath();
      ctx.fillStyle = '#333f68';
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(576, 702);
      ctx.quadraticCurveTo(606, 745, 624, 772);
      ctx.lineTo(612, 778);
      ctx.lineTo(592, 750);
      ctx.lineTo(600, 785);
      ctx.lineTo(586, 785);
      ctx.lineTo(572, 752);
      ctx.lineTo(556, 770);
      ctx.quadraticCurveTo(542, 735, 542, 710);
      ctx.closePath();
      ctx.fillStyle = '#fee9dc';
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }),

    // 3. Pleated Skirt (3 dynamic physics panels + waistband)
    layer('skirt_l', 'Skirt_PleatsL_左裙褶', '06_Skirt_Cloth', 'skirt', 'skirt', 7, 0.43, [0.42, 0.62], [14, 18], (ctx) => {
      ctx.save();
      const pleats = [
        [298, 605, 222, 835, 265, 845, 325, 605],
        [325, 605, 265, 845, 312, 852, 355, 605],
      ];
      pleats.forEach((p, idx) => {
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(p[2], p[3]);
        ctx.lineTo(p[4], p[5]);
        ctx.lineTo(p[6], p[7]);
        ctx.closePath();
        ctx.fillStyle = idx % 2 === 0 ? '#323f6b' : '#283359';
        ctx.fill();
        ctx.strokeStyle = LINE;
        ctx.lineWidth = 2.4;
        ctx.stroke();

        // Twin silver-blue hem stripes
        ctx.beginPath();
        ctx.moveTo(p[2] + 5, p[3] - 18);
        ctx.lineTo(p[4] - 2, p[5] - 18);
        ctx.moveTo(p[2] + 3, p[3] - 10);
        ctx.lineTo(p[4] - 1, p[5] - 10);
        ctx.strokeStyle = '#9fc5dc';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      });
      ctx.restore();
    }, { physicsChainId: 'chain_skirt_l' }),

    layer('skirt_r', 'Skirt_PleatsR_右裙褶', '06_Skirt_Cloth', 'skirt', 'skirt', 8, 0.43, [0.58, 0.62], [14, 18], (ctx) => {
      ctx.save();
      const pleats = [
        [443, 605, 456, 852, 503, 845, 470, 605],
        [470, 605, 503, 845, 546, 835, 470, 605],
      ];
      pleats.forEach((p, idx) => {
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(p[2], p[3]);
        ctx.lineTo(p[4], p[5]);
        ctx.lineTo(p[6], p[7]);
        ctx.closePath();
        ctx.fillStyle = idx % 2 === 0 ? '#283359' : '#323f6b';
        ctx.fill();
        ctx.strokeStyle = LINE;
        ctx.lineWidth = 2.4;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(p[2] + 2, p[3] - 18);
        ctx.lineTo(p[4] - 4, p[5] - 18);
        ctx.moveTo(p[2] + 1, p[3] - 10);
        ctx.lineTo(p[4] - 2, p[5] - 10);
        ctx.strokeStyle = '#9fc5dc';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      });
      ctx.restore();
    }, { physicsChainId: 'chain_skirt_r' }),

    layer('skirt_center', 'Skirt_PleatsC_中裙褶', '06_Skirt_Cloth', 'skirt', 'skirt', 9, 0.45, [0.5, 0.62], [14, 18], (ctx) => {
      ctx.save();
      const pleats = [
        [352, 605, 312, 852, 360, 856, 376, 605],
        [376, 605, 360, 856, 408, 856, 392, 605],
        [392, 605, 408, 856, 456, 852, 416, 605],
      ];
      pleats.forEach((p, idx) => {
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(p[2], p[3]);
        ctx.lineTo(p[4], p[5]);
        ctx.lineTo(p[6], p[7]);
        ctx.closePath();
        ctx.fillStyle = idx === 1 ? '#3b4a7b' : '#2e3a64';
        ctx.fill();
        ctx.strokeStyle = LINE;
        ctx.lineWidth = 2.4;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(p[2] + 2, p[3] - 18);
        ctx.lineTo(p[4] - 2, p[5] - 18);
        ctx.moveTo(p[2] + 1, p[3] - 10);
        ctx.lineTo(p[4] - 1, p[5] - 10);
        ctx.strokeStyle = '#9fc5dc';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      });

      // Skirt waistband
      ctx.beginPath();
      ctx.rect(294, 586, 180, 26);
      ctx.fillStyle = '#242e52';
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.restore();
    }, { physicsChainId: 'chain_skirt_c' }),

    // 4. Torso blouse, capelet, ribbon bow, astrolabe brooch
    layer('torso_blouse', 'Body_Blouse_内衬衣', '07_Body_Outfit', 'body', 'torso', 10, 0.48, [0.5, 0.5], [14, 18], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(318, 395);
      ctx.lineTo(450, 395);
      ctx.lineTo(474, 588);
      ctx.lineTo(294, 588);
      ctx.closePath();
      ctx.fillStyle = '#faf7f1';
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.8;
      ctx.stroke();

      // Shirt center placket
      ctx.beginPath();
      ctx.moveTo(384, 395);
      ctx.lineTo(384, 588);
      ctx.strokeStyle = '#d8d2c7';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Collar flaps
      ctx.beginPath();
      ctx.moveTo(352, 372);
      ctx.lineTo(384, 405);
      ctx.lineTo(334, 412);
      ctx.closePath();
      ctx.moveTo(416, 372);
      ctx.lineTo(384, 405);
      ctx.lineTo(434, 412);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }),

    layer('capelet_jacket', 'Body_Capelet_画室短外套', '07_Body_Outfit', 'body', 'torso', 11, 0.52, [0.5, 0.45], [14, 16], (ctx) => {
      ctx.save();
      const drawSide = (dir: -1 | 1) => {
        ctx.beginPath();
        ctx.moveTo(384 + dir * 32, 385);
        ctx.lineTo(384 + dir * 105, 405);
        ctx.bezierCurveTo(384 + dir * 135, 465, 384 + dir * 145, 520, 384 + dir * 148, 542);
        ctx.lineTo(384 + dir * 88, 545);
        ctx.lineTo(384 + dir * 72, 480);
        ctx.lineTo(384 + dir * 34, 420);
        ctx.closePath();
        ctx.fillStyle = '#f6f2ea';
        ctx.fill();
        ctx.strokeStyle = LINE;
        ctx.lineWidth = 2.8;
        ctx.stroke();

        // Indigo sailor-like trim
        ctx.beginPath();
        ctx.moveTo(384 + dir * 33, 387);
        ctx.lineTo(384 + dir * 103, 407);
        ctx.lineTo(384 + dir * 88, 438);
        ctx.lineTo(384 + dir * 40, 422);
        ctx.closePath();
        ctx.fillStyle = '#36436f';
        ctx.fill();
        ctx.stroke();
      };
      drawSide(-1);
      drawSide(1);
      ctx.restore();
    }),

    layer('collar_ribbon', 'Acc_RibbonBow_领结飘带', '07_Body_Outfit', 'accessories', 'accessory', 12, 0.56, [0.5, 0.42], [10, 12], (ctx) => {
      ctx.save();
      // Left & right ribbon tails
      ctx.beginPath();
      ctx.moveTo(378, 420);
      ctx.lineTo(354, 488);
      ctx.lineTo(372, 480);
      ctx.lineTo(384, 425);
      ctx.lineTo(396, 480);
      ctx.lineTo(414, 488);
      ctx.lineTo(390, 420);
      ctx.closePath();
      ctx.fillStyle = '#2a3042';
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Bow wings
      ctx.beginPath();
      ctx.moveTo(380, 418);
      ctx.quadraticCurveTo(342, 405, 344, 434);
      ctx.quadraticCurveTo(364, 436, 382, 422);
      ctx.moveTo(388, 418);
      ctx.quadraticCurveTo(426, 405, 424, 434);
      ctx.quadraticCurveTo(404, 436, 386, 422);
      ctx.fillStyle = '#33394f';
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }, { physicsChainId: 'chain_ribbon' }),

    layer('astrolabe_brooch', 'Acc_AstrolabeBrooch_星盘胸针', '07_Body_Outfit', 'accessories', 'accessory', 13, 0.59, [0.5, 0.42], [8, 8], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(384, 416, 13, 0, Math.PI * 2);
      const bg = ctx.createLinearGradient(372, 404, 396, 428);
      bg.addColorStop(0, '#f3d485');
      bg.addColorStop(0.5, '#c79740');
      bg.addColorStop(1, '#ffe49e');
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = '#624518';
      ctx.lineWidth = 2.2;
      ctx.stroke();

      drawStar(ctx, 384, 416, 4, 8, 3);
      ctx.fillStyle = '#39a3b8';
      ctx.fill();
      ctx.restore();
    }, { physicsChainId: 'chain_ribbon', metalness: 0.92 }),

    // 5. Neck & Face Base (with subtle blush + ambient neck shadow)
    layer('neck', 'Face_Neck_颈部', '05_Face_Base', 'body', 'neck', 14, 0.55, [0.5, 0.37], [10, 10], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(359, 326);
      ctx.lineTo(409, 326);
      ctx.lineTo(414, 405);
      ctx.lineTo(354, 405);
      ctx.closePath();
      ctx.fillStyle = '#fee9dc';
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Chin shadow
      ctx.beginPath();
      ctx.ellipse(384, 344, 24, 14, 0, 0, Math.PI);
      ctx.fillStyle = 'rgba(218, 165, 146, 0.46)';
      ctx.fill();
      ctx.restore();
    }),

    layer('head_base', 'Face_Skin_面部底图', '05_Face_Base', 'face', 'head_base', 15, 0.68, [0.5, 0.28], [18, 18], (ctx) => {
      ctx.save();
      // Left & right ears
      const drawEar = (cx: number) => {
        ctx.beginPath();
        ctx.ellipse(cx, 276, 13, 21, cx < 384 ? -0.15 : 0.15, 0, Math.PI * 2);
        ctx.fillStyle = '#fee5d7';
        ctx.fill();
        ctx.strokeStyle = LINE;
        ctx.lineWidth = 2.3;
        ctx.stroke();
      };
      drawEar(289);
      drawEar(479);

      // Anime face contour
      ctx.beginPath();
      ctx.moveTo(293, 210);
      ctx.bezierCurveTo(291, 290, 315, 326, 384, 346);
      ctx.bezierCurveTo(453, 326, 477, 290, 475, 210);
      ctx.bezierCurveTo(475, 136, 435, 114, 384, 114);
      ctx.bezierCurveTo(333, 114, 293, 136, 293, 210);
      ctx.closePath();
      const sg = ctx.createRadialGradient(384, 250, 20, 384, 245, 120);
      sg.addColorStop(0, '#fff2ea');
      sg.addColorStop(1, '#fce0d0');
      ctx.fillStyle = sg;
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.8;
      ctx.stroke();

      // Soft cheek blush
      const blush = (bx: number) => {
        const bg = ctx.createRadialGradient(bx, 295, 2, bx, 295, 25);
        bg.addColorStop(0, 'rgba(248, 146, 140, 0.44)');
        bg.addColorStop(1, 'rgba(248, 146, 140, 0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.ellipse(bx, 295, 25, 13, 0, 0, Math.PI * 2);
        ctx.fill();
      };
      blush(326);
      blush(442);

      // Tiny anime nose dot
      ctx.beginPath();
      ctx.arc(384, 291, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = '#c98e7b';
      ctx.fill();
      ctx.restore();
    }),

    // 6. Mouth (6-layer AIUEO + Dual-Flap structure)
    layer('mouth_cavity', 'Mouth_Cavity_口腔底', '04_Mouth', 'face', 'mouth_cavity', 16, 0.72, [0.5, 0.28], [10, 10], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(384, 315, 14, 9, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#752f3d';
      ctx.fill();
      ctx.restore();
    }, { featureCenter: [0.5, 0.328] }),
    layer('mouth_tongue', 'Mouth_Tongue_舌头', '04_Mouth', 'face', 'mouth_tongue', 17, 0.73, [0.5, 0.28], [10, 10], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(384, 319, 10, 5, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#e57b88';
      ctx.fill();
      ctx.restore();
    }, { featureCenter: [0.5, 0.328] }),
    layer('mouth_teeth', 'Mouth_Teeth_上齿', '04_Mouth', 'face', 'mouth_teeth', 18, 0.73, [0.5, 0.28], [10, 10], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(384, 310, 10.5, 3, 0, 0, Math.PI);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }, { featureCenter: [0.5, 0.328] }),
    layer('mouth_lip', 'Mouth_Lips_微笑唇线', '04_Mouth', 'face', 'mouth_lip', 19, 0.75, [0.5, 0.28], [12, 10], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(371, 314);
      ctx.quadraticCurveTo(384, 321, 397, 314);
      ctx.strokeStyle = '#72464f';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }, { featureCenter: [0.5, 0.328] }),

    // 7. Left & Right 7-layer Stencil Jelly Eyes (10 layers)
    ...paintEyeLayers('l', 20),
    ...paintEyeLayers('r', 25),

    // 8. Eyebrows
    layer('brow_l', 'Brow_L_左眉', '05_Face_Base', 'face', 'brow_l', 30, 0.78, [0.42, 0.23], [8, 6], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(304, 224);
      ctx.quadraticCurveTo(328, 215, 353, 222);
      ctx.strokeStyle = '#73829e';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }),
    layer('brow_r', 'Brow_R_右眉', '05_Face_Base', 'face', 'brow_r', 31, 0.78, [0.58, 0.23], [8, 6], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(464, 224);
      ctx.quadraticCurveTo(440, 215, 415, 222);
      ctx.strokeStyle = '#73829e';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }),

    // 9. Side hair locks, Bangs, Hairpins, Ahoge
    layer('side_hair_l', 'HairSide_L_左鬓角', '01_Hair_Front', 'hair', 'side_hair_l', 32, 0.82, [0.35, 0.22], [10, 16], (ctx) => {
      paintSideHairLock(ctx, 'l');
    }, { physicsChainId: 'chain_side_l' }),

    layer('side_hair_r', 'HairSide_R_右鬓角', '01_Hair_Front', 'hair', 'side_hair_r', 33, 0.82, [0.65, 0.22], [10, 16], (ctx) => {
      paintSideHairLock(ctx, 'r');
    }, { physicsChainId: 'chain_side_r' }),

    layer('bangs_main', 'HairFront_Bangs_前发刘海', '01_Hair_Front', 'hair', 'bangs', 34, 0.86, [0.5, 0.14], [14, 14], (ctx) => {
      ctx.save();
      const traceBangs = () => {
        ctx.beginPath();
        ctx.moveTo(276, 224);
        ctx.bezierCurveTo(274, 126, 320, 84, 384, 84);
        ctx.bezierCurveTo(448, 84, 494, 126, 492, 224);
        // Sculpted asymmetric multi-strand fringe leaving brows & eyes clear
        ctx.quadraticCurveTo(474, 190, 464, 218);
        ctx.quadraticCurveTo(454, 184, 442, 226);
        ctx.quadraticCurveTo(426, 178, 412, 232);
        ctx.quadraticCurveTo(398, 184, 386, 238);
        ctx.quadraticCurveTo(376, 186, 368, 228);
        ctx.quadraticCurveTo(354, 176, 338, 230);
        ctx.quadraticCurveTo(322, 184, 308, 222);
        ctx.quadraticCurveTo(296, 188, 276, 224);
        ctx.closePath();
      };

      traceBangs();
      const fg = ctx.createLinearGradient(0, 84, 0, 238);
      fg.addColorStop(0, '#f9fbfe');
      fg.addColorStop(0.58, '#ebf1f9');
      fg.addColorStop(0.86, '#cde0ef');
      fg.addColorStop(1, '#b1d3e6');
      ctx.fillStyle = fg;
      ctx.fill();

      ctx.save();
      traceBangs();
      ctx.clip();

      // Soft crown top ambient shadow & warm forehead bounce tint
      const crownShade = ctx.createLinearGradient(0, 84, 0, 148);
      crownShade.addColorStop(0, 'rgba(132, 152, 188, 0.28)');
      crownShade.addColorStop(1, 'rgba(132, 152, 188, 0)');
      ctx.fillStyle = crownShade;
      ctx.fillRect(270, 80, 230, 72);

      // Inter-strand cel shadow wedges & flowing interior ink splits
      ctx.fillStyle = 'rgba(116, 142, 182, 0.34)';
      for (const [vx, vy, topX, w] of [
        [308, 222, 326, 10],
        [338, 230, 350, 12],
        [368, 228, 372, 9],
        [386, 238, 384, 12],
        [412, 232, 404, 11],
        [442, 226, 428, 10],
        [464, 218, 444, 9],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(vx, vy);
        ctx.quadraticCurveTo(vx - w * 0.5, (vy + 128) * 0.5, topX, 118);
        ctx.quadraticCurveTo(vx + w * 0.7, (vy + 132) * 0.5, vx + w * 0.45, vy - 18);
        ctx.closePath();
        ctx.fill();
      }

      ctx.strokeStyle = 'rgba(54, 67, 94, 0.54)';
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      for (const [bx, by, cx, cy, tx, ty] of [
        [324, 118, 314, 160, 306, 198],
        [350, 108, 344, 154, 338, 198],
        [374, 104, 372, 152, 370, 200],
        [394, 104, 396, 154, 398, 202],
        [418, 108, 424, 154, 428, 198],
        [444, 118, 452, 158, 458, 196],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.quadraticCurveTo(cx, cy, tx, ty);
        ctx.stroke();
      }

      // Segmented anime double-halo highlight arc across the crown curve
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineCap = 'round';
      for (const [x0, y0, cx, cy, x1, y1, lw] of [
        [306, 152, 326, 142, 346, 144, 5.2],
        [358, 142, 384, 135, 410, 142, 5.8],
        [422, 144, 442, 142, 462, 152, 5.2],
        [330, 160, 342, 157, 352, 158, 2.2],
        [388, 154, 402, 152, 414, 156, 2.2],
      ] as const) {
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(cx, cy, x1, y1);
        ctx.stroke();
      }
      ctx.restore();

      traceBangs();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.restore();
    }, { physicsChainId: 'chain_bangs' }),

    layer('hairpin_l', 'Acc_HairpinL_左星折纸发卡', '01_Hair_Front', 'accessories', 'accessory', 35, 0.90, [0.38, 0.17], [6, 6], (ctx) => {
      ctx.save();
      drawStar(ctx, 298, 174, 4, 17, 6.5);
      ctx.fillStyle = '#e7edf7';
      ctx.fill();
      ctx.strokeStyle = '#3f5074';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    }, { physicsChainId: 'chain_bangs', metalness: 0.7 }),

    layer('hairpin_r', 'Acc_HairpinR_右星折纸发卡', '01_Hair_Front', 'accessories', 'accessory', 36, 0.90, [0.62, 0.17], [6, 6], (ctx) => {
      ctx.save();
      drawStar(ctx, 470, 174, 4, 17, 6.5);
      ctx.fillStyle = '#e7edf7';
      ctx.fill();
      ctx.strokeStyle = '#3f5074';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    }, { physicsChainId: 'chain_bangs', metalness: 0.7 }),

    layer('ahoge', 'HairFront_Ahoge_星光呆毛', '01_Hair_Front', 'hair', 'ahoge', 37, 0.93, [0.5, 0.09], [8, 10], (ctx) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(384, 88);
      ctx.bezierCurveTo(368, 52, 398, 22, 422, 38);
      ctx.bezierCurveTo(400, 34, 386, 56, 392, 88);
      ctx.closePath();
      ctx.fillStyle = '#dfe8f3';
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.restore();
    }, { physicsChainId: 'chain_ahoge' }),
  ];

  return {
    id: 'lumia_built_in_oc',
    name: '岚澄（内置原创 34 层标准体）',
    subtitle: '100% 原创画室绘灵 OC · 7 层果冻眼 + AIUEO 口型 + 10 条物理摆链',
    origin: 'built-in-oc',
    width: W,
    height: H,
    layers,
    physicsChains,
    rig: buildRigFromAnatomy({
      crownY: 0.08,
      chinY: 0.365,
      waistY: 0.63,
      headHalfWidth: 0.135,
      cx: 0.5,
      eyeY: 0.275,
      eyeL: [0.5 - 58 / W, 0.275],
      eyeR: [0.5 + 58 / W, 0.275],
      mouth: [0.5, 0.338],
    }),
  };
}
