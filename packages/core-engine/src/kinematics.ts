import { clamp, lerp, smootherstep } from './math.ts';
import type { PhysicsWorld } from './physics.ts';
import type { AnatomicalRig, AvatarParams } from './types.ts';

function smoothRange(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge0 ? 1 : 0;
  return smootherstep(clamp((x - edge0) / denom, 0, 1));
}

export interface LiveSkeletonPose {
  spine: [number, number][]; // [collar, chest, waist, pelvis]
  clavicleL: [number, number];
  clavicleR: [number, number];
  armL: [number, number][]; // [shoulder, elbow, wrist, hand]
  armR: [number, number][]; // [shoulder, elbow, wrist, hand]
  neckTop: [number, number];
  chin: [number, number];
  skullCenter: [number, number];
  crown: [number, number];
  eyeLineL: [number, number];
  eyeLineR: [number, number];
}

export interface RigEvaluationFrame {
  rig: AnatomicalRig;
  idleBreath: number;
  bodyRoll: number;
  bodyTurn: number;
  yawRad: number;
  pitchRad: number;
  headRollRad: number;
  cosY: number;
  sinY: number;
  cosP: number;
  sinP: number;
  cosHR: number;
  sinHR: number;
  headTurnX: number;
  headTurnY: number;
  orthoBlend: number;
  zMaxFace: number;
  fLens: number;
  liveShL: [number, number];
  liveShR: [number, number];
  armThetaL: number;
  armThetaR: number;
  liveCollar: [number, number];
  liveNeckTop: [number, number];
  liveCollar2D: [number, number];
  liveNeckTop2D: [number, number];
  anchorDx: number;
  anchorDy: number;
  spinAngle: number;
  spinCos: number;
  spinSin: number;
  twirlDipY: number;
}

/**
 * Derive an articulated AnatomicalRig from flat portrait landmarks so both preset
 * models and arbitrary user-uploaded characters share cohesive bone kinematics.
 */
export function buildRigFromAnatomy(anatomy?: {
  crownY: number;
  chinY: number;
  waistY: number;
  headHalfWidth: number;
  cx?: number;
  eyeY?: number;
  eyeL?: [number, number];
  eyeR?: [number, number];
  mouth?: [number, number];
}): AnatomicalRig {
  const crownY = anatomy?.crownY ?? 0.055;
  const chinY = anatomy?.chinY ?? 0.352;
  const waistY = anatomy?.waistY ?? 0.625;
  const hw = anatomy?.headHalfWidth ?? 0.105;
  const cx = anatomy?.cx ?? 0.5;
  const eyeY = anatomy?.eyeY ?? 0.273;
  const collarY = chinY + 0.05;
  const pelvisY = Math.min(0.94, waistY + 0.14);

  return {
    spine: {
      pelvis: [cx, pelvisY],
      waist: [cx, waistY],
      chest: [cx, lerp(collarY, waistY, 0.45)],
      collar: [cx, collarY],
    },
    head: {
      neckTop: [cx, chinY - 0.004],
      chin: [cx, chinY],
      skullCenter: [cx, eyeY],
      crown: [cx, crownY + 0.03],
      headHalfWidth: hw,
      eyeL: anatomy?.eyeL ?? [cx - hw * 0.54, eyeY],
      eyeR: anatomy?.eyeR ?? [cx + hw * 0.54, eyeY],
      mouth: anatomy?.mouth ?? [cx, lerp(eyeY, chinY, 0.68)],
    },
    arms: {
      left: {
        shoulder: [cx - hw * 1.48, collarY + 0.032],
        elbow: [cx - hw * 2.15, collarY + 0.145],
        wrist: [cx - hw * 2.58, waistY + 0.07],
        hand: [cx - hw * 3.15, waistY + 0.195],
      },
      right: {
        shoulder: [cx + hw * 1.48, collarY + 0.032],
        elbow: [cx + hw * 2.15, collarY + 0.145],
        wrist: [cx + hw * 2.58, waistY + 0.07],
        hand: [cx + hw * 3.15, waistY + 0.195],
      },
    },
  };
}

function rotate2D(
  x: number,
  y: number,
  ox: number,
  oy: number,
  cosA: number,
  sinA: number,
  out: [number, number]
): void {
  const dx = x - ox;
  const dy = y - oy;
  out[0] = ox + dx * cosA - dy * sinA;
  out[1] = oy + dx * sinA + dy * cosA;
}

/** Smooth soft-ellipsoid depth of the face surface (natural 2.5D curvature without paper-tube pinching). */
export function evalFaceDepth3D(rig: AnatomicalRig, x: number, y: number): number {
  const { skullCenter, headHalfWidth, crown, chin } = rig.head;
  const rSkull = Math.max(0.05, headHalfWidth * 1.42);
  const hHalf = Math.max(0.06, (chin[1] - crown[1]) * 0.68);
  const u = clamp((x - skullCenter[0]) / rSkull, -1, 1);
  const v = clamp((y - skullCenter[1]) / hHalf, -1, 1);
  const horiz = 0.25 + 0.75 * Math.cos(Math.PI * 0.5 * u);
  const vert = 0.78 + 0.22 * Math.cos(Math.PI * 0.5 * v);
  return headHalfWidth * 0.36 * horiz * vert;
}

function evalTorsoVolDepth(frame: RigEvaluationFrame, x: number): number {
  const cx = frame.rig.spine.pelvis[0];
  const hw = frame.rig.head.headHalfWidth;
  const u = clamp((x - cx) / Math.max(0.05, hw * 1.48), -1, 1);
  return hw * 0.56 * Math.cos(Math.PI * 0.5 * u);
}

function projectSpin3D(
  frame: RigEvaluationFrame,
  x2d: number,
  y2d: number,
  zVol: number,
  out: [number, number]
): void {
  if (Math.abs(frame.spinSin) < 1e-5 && frame.spinCos > 0.9999) {
    out[0] = x2d;
    out[1] = y2d;
    return;
  }
  const axisX = frame.rig.spine.pelvis[0];
  const dx = x2d - axisX;
  out[0] = axisX + dx * frame.spinCos + zVol * frame.spinSin;
  out[1] = y2d;
}

/** Internal 2D pelvis-pivoted torso transform before 360-deg spin projection. */
function evalBodyPoint2D(
  frame: RigEvaluationFrame,
  x: number,
  y: number,
  out: [number, number]
): void {
  const { pelvis, collar } = frame.rig.spine;
  const upperSpan = Math.max(0.08, pelvis[1] - collar[1]);
  const k = clamp((pelvis[1] - y) / upperSpan, 0, 1.18);
  const k1 = Math.min(k, 1);
  const s = smoothRange(0, 1, k1);

  const angle = frame.bodyRoll * (0.28 + 0.72 * s);
  const cr = Math.cos(angle);
  const sr = Math.sin(angle);
  rotate2D(x, y, pelvis[0], pelvis[1], cr, sr, out);

  // Subtle balanced upper-body sway, ribcage breathing & coordinated whole-body plie/relevé bounce
  out[0] += frame.bodyTurn * 0.011 * s;
  out[1] -= (frame.idleBreath - 0.5) * 0.0052 * Math.sin(k1 * Math.PI * 0.85);
  out[1] += frame.twirlDipY * (0.55 + 0.45 * s);
}

/** Rigid pelvis-pivoted torso transform with graceful twirl poise & natural ribcage breathing. */
export function evalBodyPoint(
  frame: RigEvaluationFrame,
  x: number,
  y: number,
  out: [number, number],
  zBiasOffset = 0
): void {
  evalBodyPoint2D(frame, x, y, out);
  projectSpin3D(frame, out[0], out[1], evalTorsoVolDepth(frame, x) + zBiasOffset, out);
}

/** Raw 3D spherical projection around skullCenter before head roll & neck seating. */
function project3DRaw(
  frame: RigEvaluationFrame,
  x: number,
  y: number,
  z0: number,
  out: [number, number]
): void {
  const [hx, py] = frame.rig.head.skullCenter;
  const x0 = x - hx;
  const y0 = y - py;
  const x1 = x0 * frame.cosY + z0 * frame.sinY;
  const z1 = -x0 * frame.sinY + z0 * frame.cosY;
  const y2 = y0 * frame.cosP - z1 * frame.sinP;
  const z2 = y0 * frame.sinP + z1 * frame.cosP;
  const persp =
    frame.orthoBlend > 0
      ? frame.fLens / Math.max(frame.fLens * 0.45, frame.fLens - (z2 - z0) * frame.orthoBlend)
      : 1;
  out[0] = hx + x1 * persp;
  out[1] = py + y2 * persp;
}

/** Compute the unified skeletal & 3D head state once per frame. */
export function createRigFrame(
  rig: AnatomicalRig,
  params: AvatarParams,
  physics: PhysicsWorld,
  _timeSec: number
): RigEvaluationFrame {
  const dir = physics.director;
  const idleBreath = clamp(params.breath * 0.35 + dir.breathWave * 0.65, 0, 1);

  // Dynamic whole-body breeze posture reaction (so character leans, sways & swings sleeves organically with wind!)
  const windRad = (params.windAngleDeg * Math.PI) / 180;
  const windGust = 0.72 + 0.28 * Math.sin(_timeSec * 1.85 + Math.sin(_timeSec * 0.73));
  const windEff = params.physicsEnabled ? Math.cos(windRad) * params.windStrength * windGust : 0;

  const headTurnX = clamp(params.headX * 0.75 + params.cameraAzimuthDeg / 60 + dir.idleYaw + dir.twirlYaw - windEff * 0.08, -0.95, 0.95);
  const headTurnY = clamp(params.headY * 0.75 + params.cameraElevationDeg / 48 + dir.idlePitch + Math.abs(windEff) * 0.03, -0.90, 0.90);

  const bodyTurn = clamp(headTurnX * 0.20 + params.bodyX * 0.42 + dir.twirlBodyX + windEff * 0.14, -0.68, 0.68);
  const bodyRoll = clamp(
    params.headZ * 0.038 + headTurnX * 0.022 + params.bodyX * 0.040 + dir.twirlRoll * 0.16 + windEff * 0.036,
    -0.11,
    0.11
  );

  // Sweet-spot 2.5D head envelope (~17.8 deg yaw, ~11.5 deg pitch) keeping solid single-portrait volume without paper-edge collapse
  const yawRad = clamp(headTurnX * 0.28, -0.31, 0.31);
  const pitchRad = clamp(headTurnY * 0.19, -0.20, 0.20);
  const headRollRad = clamp(
    params.headZ * 0.16 - bodyRoll * 0.28 + headTurnX * 0.04 + dir.idleRoll - windEff * 0.048,
    -0.24,
    0.24
  );

  const hw = rig.head.headHalfWidth;
  const fLens = Math.max(0.45, hw * 14.5);
  const orthoBlend = params.orthoMode ? 0 : 1;

  const spinAngle = dir.twirlSpinAngle;
  const tempFrame: RigEvaluationFrame = {
    rig,
    idleBreath,
    bodyRoll,
    bodyTurn,
    yawRad,
    pitchRad,
    headRollRad,
    cosY: Math.cos(yawRad),
    sinY: Math.sin(yawRad),
    cosP: Math.cos(pitchRad),
    sinP: Math.sin(pitchRad),
    cosHR: Math.cos(headRollRad),
    sinHR: Math.sin(headRollRad),
    headTurnX,
    headTurnY,
    orthoBlend,
    zMaxFace: hw * 0.36,
    fLens,
    liveShL: [0, 0],
    liveShR: [0, 0],
    armThetaL: 0,
    armThetaR: 0,
    liveCollar: [0, 0],
    liveNeckTop: [0, 0],
    liveCollar2D: [0, 0],
    liveNeckTop2D: [0, 0],
    anchorDx: 0,
    anchorDy: 0,
    spinAngle,
    spinCos: Math.cos(spinAngle),
    spinSin: Math.sin(spinAngle),
    twirlDipY: dir.twirlDipY,
  };

  evalBodyPoint(tempFrame, rig.arms.left.shoulder[0], rig.arms.left.shoulder[1], tempFrame.liveShL);
  evalBodyPoint(tempFrame, rig.arms.right.shoulder[0], rig.arms.right.shoulder[1], tempFrame.liveShR);
  evalBodyPoint2D(tempFrame, rig.spine.collar[0], rig.spine.collar[1], tempFrame.liveCollar2D);
  projectSpin3D(
    tempFrame,
    tempFrame.liveCollar2D[0],
    tempFrame.liveCollar2D[1],
    evalTorsoVolDepth(tempFrame, rig.spine.collar[0]),
    tempFrame.liveCollar
  );

  // Rigid cervical neck vector (invariant length so neck NEVER stretches like rubber during twirl!)
  const neckVecX = rig.head.neckTop[0] - rig.spine.collar[0];
  const neckVecY = rig.head.neckTop[1] - rig.spine.collar[1];
  const neckRot = bodyRoll * 0.15 + headRollRad * 0.24;
  rotate2D(
    tempFrame.liveCollar2D[0] + neckVecX,
    tempFrame.liveCollar2D[1] + neckVecY,
    tempFrame.liveCollar2D[0],
    tempFrame.liveCollar2D[1],
    Math.cos(neckRot),
    Math.sin(neckRot),
    tempFrame.liveNeckTop2D
  );
  projectSpin3D(
    tempFrame,
    tempFrame.liveNeckTop2D[0],
    tempFrame.liveNeckTop2D[1],
    evalTorsoVolDepth(tempFrame, rig.head.neckTop[0]),
    tempFrame.liveNeckTop
  );

  // Keep jaw/neckTop centered on liveNeckTop even during 3D skull yaw/pitch
  const [ntx, nty] = rig.head.neckTop;
  const zNeck = evalFaceDepth3D(rig, ntx, nty) * 0.45;
  const projNeck: [number, number] = [0, 0];
  project3DRaw(tempFrame, ntx, nty, zNeck, projNeck);
  tempFrame.anchorDx = (projNeck[0] - ntx) * 0.48;
  tempFrame.anchorDy = (projNeck[1] - nty) * 0.48;

  // Articulated arm balance swing driven by breath, breeze & twirl flair (positive L / negative R opens arms OUT & UP!)
  const windArmSway = params.physicsEnabled
    ? (windEff * 0.088 + params.windStrength * Math.sin(windRad + _timeSec * 1.65) * 0.026)
    : 0;
  const twirlLift = params.physicsEnabled ? dir.twirlArmFlare * 0.21 : 0;
  const spinDrag = params.physicsEnabled ? physics.activeSpinFactor * params.skirtSpinDir * 0.025 : 0;
  const breathArm = (idleBreath - 0.5) * 0.024;
  tempFrame.armThetaL = clamp(-bodyRoll * 0.50 - breathArm - bodyTurn * 0.022 + windArmSway + twirlLift + spinDrag, -0.26, 0.26);
  tempFrame.armThetaR = clamp(-bodyRoll * 0.50 + breathArm - bodyTurn * 0.022 + windArmSway - twirlLift + spinDrag, -0.26, 0.26);

  return tempFrame;
}

function evalHeadPoint2D(
  frame: RigEvaluationFrame,
  x: number,
  y: number,
  zBiasOffset: number,
  out: [number, number]
): void {
  const z0 = evalFaceDepth3D(frame.rig, x, y) + zBiasOffset * frame.rig.head.headHalfWidth;
  project3DRaw(frame, x, y, z0, out);
  out[0] -= frame.anchorDx;
  out[1] -= frame.anchorDy;

  const [ntx, nty] = frame.rig.head.neckTop;
  const rx = out[0] - ntx;
  const ry = out[1] - nty;
  out[0] = frame.liveNeckTop2D[0] + rx * frame.cosHR - ry * frame.sinHR;
  out[1] = frame.liveNeckTop2D[1] + rx * frame.sinHR + ry * frame.cosHR;
}

function evalHeadVolDepth(frame: RigEvaluationFrame, x: number, y: number, zBiasOffset: number): number {
  const hw = frame.rig.head.headHalfWidth;
  return evalFaceDepth3D(frame.rig, x, y) * 1.38 + zBiasOffset * hw * 0.92;
}

/** 3D spherical head transform seated flush onto the cervical neck pivot. */
export function evalHeadPoint(
  frame: RigEvaluationFrame,
  x: number,
  y: number,
  zBiasOffset: number,
  out: [number, number]
): void {
  evalHeadPoint2D(frame, x, y, zBiasOffset, out);
  projectSpin3D(frame, out[0], out[1], evalHeadVolDepth(frame, x, y, zBiasOffset), out);
}

/** Smooth cervical neck interpolation connecting torso collar to head jawline. */
export function evalNeckPoint(
  frame: RigEvaluationFrame,
  x: number,
  y: number,
  out: [number, number]
): void {
  const collarY = frame.rig.spine.collar[1];
  const neckTopY = frame.rig.head.neckTop[1];
  const w = smoothRange(collarY + 0.002, neckTopY - 0.006, y);

  const bodyPt: [number, number] = [0, 0];
  evalBodyPoint2D(frame, x, y, bodyPt);
  const zBody = evalTorsoVolDepth(frame, x);
  if (w <= 0.001) {
    projectSpin3D(frame, bodyPt[0], bodyPt[1], zBody, out);
    return;
  }
  const headPt: [number, number] = [0, 0];
  evalHeadPoint2D(frame, x, y, -0.06, headPt);
  const zHead = evalHeadVolDepth(frame, x, y, -0.06);
  const mx = lerp(bodyPt[0], headPt[0], w);
  const my = lerp(bodyPt[1], headPt[1], w);
  const mz = lerp(zBody, zHead, w);
  projectSpin3D(frame, mx, my, mz, out);
}

/** Articulated arm transform locked to cap-sleeve cuff seam, pivoting cleanly at lower elbow/wrist. */
export function evalArmPoint(
  frame: RigEvaluationFrame,
  side: 'left' | 'right',
  x: number,
  y: number,
  out: [number, number]
): void {
  const arm = side === 'left' ? frame.rig.arms.left : frame.rig.arms.right;
  const elbow = arm.elbow;
  const wrist = arm.wrist;
  const theta = side === 'left' ? frame.armThetaL : frame.armThetaR;

  // Strictly 0 weight above cap-sleeve seam (elbow + 0.022) so cap-sleeve cuff NEVER splits!
  const armW = smoothRange(elbow[1] + 0.022, wrist[1] - 0.015, y);
  const hingeY = elbow[1] + 0.022;
  const hingeX = lerp(arm.shoulder[0], elbow[0], 0.9);

  const ca = Math.cos(theta * armW);
  const sa = Math.sin(theta * armW);
  const swung: [number, number] = [0, 0];
  rotate2D(x, y, hingeX, hingeY, ca, sa, swung);
  evalBodyPoint2D(frame, swung[0], swung[1], out);
  const zVol = evalTorsoVolDepth(frame, swung[0]) + (side === 'left' ? -1 : 1) * frame.rig.head.headHalfWidth * 0.14 * armW;
  projectSpin3D(frame, out[0], out[1], zVol, out);
}

/** Compute exact live bone coordinates for the viewport Skeleton & Rig Overlay. */
export function evaluateLiveRigSkeleton(
  rig: AnatomicalRig,
  params: AvatarParams,
  physics: PhysicsWorld,
  timeSec: number
): LiveSkeletonPose {
  const frame = createRigFrame(rig, params, physics, timeSec);
  const evalB = (pt: [number, number]): [number, number] => {
    const out: [number, number] = [0, 0];
    evalBodyPoint(frame, pt[0], pt[1], out);
    return out;
  };
  const evalA = (side: 'left' | 'right', pt: [number, number]): [number, number] => {
    const out: [number, number] = [0, 0];
    evalArmPoint(frame, side, pt[0], pt[1], out);
    return out;
  };
  const evalH = (pt: [number, number], zBias = 0.05): [number, number] => {
    const out: [number, number] = [0, 0];
    evalHeadPoint(frame, pt[0], pt[1], zBias, out);
    return out;
  };

  const { spine, arms, head } = rig;
  return {
    spine: [evalB(spine.collar), evalB(spine.chest), evalB(spine.waist), evalB(spine.pelvis)],
    clavicleL: evalB(arms.left.shoulder),
    clavicleR: evalB(arms.right.shoulder),
    armL: [
      evalA('left', arms.left.shoulder),
      evalA('left', arms.left.elbow),
      evalA('left', arms.left.wrist),
      evalA('left', arms.left.hand),
    ],
    armR: [
      evalA('right', arms.right.shoulder),
      evalA('right', arms.right.elbow),
      evalA('right', arms.right.wrist),
      evalA('right', arms.right.hand),
    ],
    neckTop: [...frame.liveNeckTop],
    chin: evalH(head.chin, 0.02),
    skullCenter: evalH(head.skullCenter, 0.08),
    crown: evalH(head.crown, 0.0),
    eyeLineL: evalH(head.eyeL, 0.04),
    eyeLineR: evalH(head.eyeR, 0.04),
  };
}
