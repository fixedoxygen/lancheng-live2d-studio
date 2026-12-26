import {
  buildRigFromAnatomy,
  createRigFrame,
  evalBodyPoint,
  evalHeadPoint,
  evaluateLiveRigSkeleton,
  type AvatarBundle,
  type AvatarParams,
  type PhysicsWorld,
} from '@lumia/core-engine';

export function normToCanvasPx(
  nx: number,
  ny: number,
  params: AvatarParams,
  bundle: AvatarBundle,
  width: number,
  height: number
): [number, number] {
  const aspect = (width / Math.max(1, height)) * (bundle.height / bundle.width);
  const clipX = ((nx - 0.5) * 2 * params.cameraZoom) / Math.max(aspect, 0.4);
  const clipY = (0.5 - ny) * 2 * params.cameraZoom;
  return [(clipX * 0.5 + 0.5) * width, (0.5 - clipY * 0.5) * height];
}

export function canvasPxToNorm(
  px: number,
  py: number,
  params: AvatarParams,
  bundle: AvatarBundle,
  width: number,
  height: number
): [number, number] {
  const aspect = (width / Math.max(1, height)) * (bundle.height / bundle.width);
  const clipX = (px / Math.max(1, width)) * 2 - 1;
  const clipY = 1 - (py / Math.max(1, height)) * 2;
  const nx = (clipX * Math.max(aspect, 0.4)) / (2 * params.cameraZoom) + 0.5;
  const ny = 0.5 - clipY / (2 * params.cameraZoom);
  return [nx, ny];
}

function drawBadgeLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  color: string,
  maxWidth: number
): void {
  ctx.save();
  ctx.font = '600 11px "PingFang SC", "Microsoft YaHei", sans-serif';
  const w = ctx.measureText(text).width;
  const lx = Math.max(8, Math.min(maxWidth - w - 12, x));
  ctx.fillStyle = 'rgba(13, 16, 24, 0.82)';
  ctx.fillRect(lx - 4, y - 11, w + 8, 16);
  ctx.fillStyle = color;
  ctx.fillText(text, lx, y + 1);
  ctx.restore();
}

function drawDot(
  ctx: CanvasRenderingContext2D,
  pt: [number, number],
  r: number,
  fill: string,
  stroke?: string
): void {
  ctx.beginPath();
  ctx.arc(pt[0], pt[1], r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

export function drawSkeletonAndPinsOverlay(
  canvas: HTMLCanvasElement,
  bundle: AvatarBundle,
  params: AvatarParams,
  physics: PhysicsWorld,
  grabMode: boolean,
  timeSec = 0
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  ctx.clearRect(0, 0, w, h);
  if (!params.showSkeleton && !grabMode && (!physics.showPins || physics.pins.length === 0)) {
    return;
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  const toPx = (nx: number, ny: number): [number, number] =>
    normToCanvasPx(nx, ny, params, bundle, cw, ch);

  const rig = bundle.rig ?? buildRigFromAnatomy();
  const rigFrame = createRigFrame(rig, params, physics, timeSec);
  const sk = evaluateLiveRigSkeleton(rig, params, physics, timeSec);

  if (params.showSkeleton) {
    // 1. Clavicle zero-drift anchor (dashed lines from collar to live L/R shoulders)
    const pCollar = toPx(sk.spine[0][0], sk.spine[0][1]);
    const pClavL = toPx(sk.clavicleL[0], sk.clavicleL[1]);
    const pClavR = toPx(sk.clavicleR[0], sk.clavicleR[1]);
    ctx.save();
    ctx.strokeStyle = 'rgba(143, 224, 168, 0.85)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(pClavL[0], pClavL[1]);
    ctx.lineTo(pCollar[0], pCollar[1]);
    ctx.lineTo(pClavR[0], pClavR[1]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
    drawBadgeLabel(ctx, pClavR[0] + 8, pClavR[1] - 6, '锁骨零漂移锚定', '#8fe0a8', cw);

    // 2. Spine & Waist/Pelvis Fixed Pivot
    const spinePx = sk.spine.map(([x, y]) => toPx(x, y));
    ctx.save();
    ctx.strokeStyle = '#f2efe7';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    spinePx.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.stroke();
    const pWaist = spinePx[2];
    ctx.fillStyle = '#e5553e';
    ctx.fillRect(pWaist[0] - 38, pWaist[1] - 1.5, 76, 3);
    spinePx.forEach((pt, idx) =>
      drawDot(ctx, pt, idx === 2 ? 4.8 : 3.6, idx === 2 ? '#e5553e' : '#f2efe7', '#1a2030')
    );
    ctx.restore();
    drawBadgeLabel(ctx, pWaist[0] + 44, pWaist[1] + 4, '腰胯固定支点 · 脊椎', '#e5553e', cw);

    // 3. 3-Stage Arm Chains (Shoulder -> Elbow -> Wrist -> Hand)
    for (const arm of [sk.armL, sk.armR]) {
      const armPx = arm.map(([x, y]) => toPx(x, y));
      ctx.save();
      ctx.strokeStyle = 'rgba(120, 200, 255, 0.92)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      armPx.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();
      armPx.forEach((pt, idx) =>
        drawDot(ctx, pt, idx === 0 ? 4.8 : idx === 3 ? 3.2 : 3.8, idx === 0 ? '#f2efe7' : '#78c8ff', '#24587a')
      );
      ctx.restore();
    }
    const rElbowPx = toPx(sk.armR[1][0], sk.armR[1][1]);
    drawBadgeLabel(ctx, rElbowPx[0] + 10, rElbowPx[1] + 4, '手臂三段链（肩·肘·腕）', '#78c8ff', cw);

    // 4. Cervical Neck & 3D Spherical Skull Rig (Collar -> NeckTop -> Chin -> Skull -> Crown + Eye Line)
    const pNeck = toPx(sk.neckTop[0], sk.neckTop[1]);
    const pChin = toPx(sk.chin[0], sk.chin[1]);
    const pSkull = toPx(sk.skullCenter[0], sk.skullCenter[1]);
    const pCrown = toPx(sk.crown[0], sk.crown[1]);
    const pEyeL = toPx(sk.eyeLineL[0], sk.eyeLineL[1]);
    const pEyeR = toPx(sk.eyeLineR[0], sk.eyeLineR[1]);
    ctx.save();
    ctx.strokeStyle = '#6ee7c8';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(pCollar[0], pCollar[1]);
    ctx.lineTo(pNeck[0], pNeck[1]);
    ctx.lineTo(pChin[0], pChin[1]);
    ctx.lineTo(pSkull[0], pSkull[1]);
    ctx.lineTo(pCrown[0], pCrown[1]);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(110, 231, 200, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(pEyeL[0], pEyeL[1]);
    ctx.lineTo(pEyeR[0], pEyeR[1]);
    ctx.stroke();
    ctx.setLineDash([]);

    drawDot(ctx, pNeck, 4.4, '#6ee7c8', '#145245');
    drawDot(ctx, pChin, 3.8, '#6ee7c8', '#145245');
    drawDot(ctx, pSkull, 3.6, '#6ee7c8', '#145245');
    drawDot(ctx, pCrown, 3.0, '#f2efe7', '#145245');
    drawDot(ctx, pEyeL, 2.8, '#bae6fd');
    drawDot(ctx, pEyeR, 2.8, '#bae6fd');
    ctx.strokeStyle = '#f2a65a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(pNeck[0], pNeck[1], 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    drawBadgeLabel(ctx, pNeck[0] + 12, pNeck[1] + 5, '颈椎 · 3D 球颅枢轴', '#6ee7c8', cw);
  }

  // 5. Physics Chains transformed synchronously through the exact live skeleton frame
  const tmpW: [number, number] = [0, 0];
  let firstHairRootPx: [number, number] | null = null;
  for (const st of physics.chains.values()) {
    const { spec, nodeOffsets } = st;
    const isHeadChain =
      spec.id.includes('ahoge') || spec.id.includes('bangs') || spec.id.includes('side');
    const pts: [number, number][] = [];
    for (let i = 0; i < nodeOffsets.length; i++) {
      const frac = i / Math.max(1, nodeOffsets.length - 1);
      const nx = spec.anchor[0] + (spec.tip[0] - spec.anchor[0]) * frac + nodeOffsets[i][0];
      const ny = spec.anchor[1] + (spec.tip[1] - spec.anchor[1]) * frac + nodeOffsets[i][1];
      if (isHeadChain) {
        evalHeadPoint(rigFrame, nx, ny, 0.12, tmpW);
      } else {
        evalBodyPoint(rigFrame, nx, ny, tmpW);
      }
      pts.push(toPx(tmpW[0], tmpW[1]));
    }

    if (params.showSkeleton || grabMode) {
      ctx.save();
      ctx.strokeStyle =
        spec.category === 'skirt'
          ? 'rgba(240, 184, 101, 0.90)'
          : 'rgba(229, 85, 62, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach(([px, py], idx) => {
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        drawDot(
          ctx,
          pt,
          i === 0 ? 4.0 : i === pts.length - 1 && grabMode ? 6.5 : 2.8,
          i === 0 ? '#f2efe7' : spec.category === 'skirt' ? '#f0b865' : '#e5553e',
          i === pts.length - 1 && grabMode ? '#ffffff' : undefined
        );
      }
      ctx.restore();
      if (spec.category === 'hair' && (!firstHairRootPx || pts[0][1] < firstHairRootPx[1])) {
        firstHairRootPx = pts[0];
      }
    }
  }
  if (params.showSkeleton && firstHairRootPx) {
    drawBadgeLabel(
      ctx,
      firstHairRootPx[0] + 10,
      firstHairRootPx[1] - 6,
      '发根固定 · 4节行波链',
      '#e5553e',
      cw
    );
  }

  // 6. Active Grab Pins & Soft Cloth Drape Halos
  if (grabMode) {
    for (const st of physics.chains.values()) {
      const tipNx = st.spec.tip[0];
      const tipNy = st.spec.tip[1];
      const isHeadChain =
        st.spec.id.includes('ahoge') || st.spec.id.includes('bangs') || st.spec.id.includes('side');
      if (isHeadChain) evalHeadPoint(rigFrame, tipNx, tipNy, 0.09, tmpW);
      else evalBodyPoint(rigFrame, tipNx, tipNy, tmpW);
      const hp = toPx(tmpW[0], tmpW[1]);
      ctx.save();
      ctx.strokeStyle = 'rgba(240, 184, 101, 0.45)';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(hp[0], hp[1], st.spec.category === 'skirt' ? 22 : 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  if (physics.showPins) {
    for (const pin of physics.pins) {
      const st = physics.chains.get(pin.chainId);
      if (!st) continue;
      const ax = pin.anchor?.[0] ?? st.spec.tip[0];
      const ay = pin.anchor?.[1] ?? st.spec.tip[1];
      const liveX = ax + pin.dx;
      const liveY = ay + pin.dy;
      const isHeadChain =
        st.spec.id.includes('ahoge') || st.spec.id.includes('bangs') || st.spec.id.includes('side');
      if (isHeadChain) evalHeadPoint(rigFrame, ax, ay, 0.09, tmpW);
      else evalBodyPoint(rigFrame, ax, ay, tmpW);
      const pAnchor = toPx(tmpW[0], tmpW[1]);

      if (isHeadChain) evalHeadPoint(rigFrame, liveX, liveY, 0.09, tmpW);
      else evalBodyPoint(rigFrame, liveX, liveY, tmpW);
      const pLive = toPx(tmpW[0], tmpW[1]);

      ctx.save();
      ctx.strokeStyle = 'rgba(255, 138, 61, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(pAnchor[0], pAnchor[1]);
      ctx.lineTo(pLive[0], pLive[1]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      drawDot(ctx, pAnchor, 3.2, 'rgba(255,214,184,0.7)');
      drawDot(ctx, pLive, 7.2, '#ff8a3d', '#ffffff');
      ctx.font = '11px sans-serif';
      ctx.fillStyle = '#ffd6b8';
      ctx.fillText(pin.label, pLive[0] + 10, pLive[1] + 4);
    }
  }

  ctx.restore();
}
