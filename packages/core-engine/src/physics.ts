import type {
  AvatarParams,
  GrabPin,
  MaterialPhysicsSettings,
  MaterialPresetId,
  PhysicsChainSpec,
} from './types.ts';
import { clamp, perlin1D, smootherstep } from './math.ts';

export const MATERIAL_PRESETS: Record<MaterialPresetId, MaterialPhysicsSettings> = {
  silk: { preset: 'silk', stiffness: 28, mass: 22, flexibility: 88, damping: 32 },
  standard: { preset: 'standard', stiffness: 56, mass: 48, flexibility: 62, damping: 55 },
  heavy: { preset: 'heavy', stiffness: 70, mass: 78, flexibility: 44, damping: 68 },
  stiff: { preset: 'stiff', stiffness: 90, mass: 65, flexibility: 20, damping: 78 },
};

export interface ChainRuntimeState {
  spec: PhysicsChainSpec;
  /** Displacements per node in normalized canvas coordinates [dx, dy] */
  nodeOffsets: [number, number][];
  nodeVelocities: [number, number][];
}

export interface ActingDirectorState {
  /** Physiological 4.2s breath wave [0..1] */
  breathWave: number;
  /** Subtle chest/hair rebound */
  breathRebound: number;
  /** Natural micro-saccade offsets [-0.08..0.08] */
  saccadeX: number;
  saccadeY: number;
  /** Subtle idle curiosity head/gaze micro-life */
  idleYaw: number;
  idlePitch: number;
  idleRoll: number;
  idleBrowY: number;
  /** Damped "eye-jelly" corneal highlight wobble */
  eyeJellyX: number;
  eyeJellyY: number;
  /** Coordinated full-body twirl choreography signals */
  twirlProgress: number;
  twirlBodyX: number;
  twirlYaw: number;
  twirlRoll: number;
  twirlDipY: number;
  twirlArmFlare: number;
  twirlHeadSmile: number;
  twirlSpinAngle: number;
  twirlSpinVel: number;
}

function breathCurve01(phase01: number): number {
  const u = ((phase01 % 1) + 1) % 1;
  // 32% smooth inhale -> 10% calm hold -> 46% relaxed exhale -> 12% quiet pause
  if (u < 0.32) return smootherstep(u / 0.32);
  if (u < 0.42) return 1 - 0.03 * ((u - 0.32) / 0.10);
  if (u < 0.88) return 0.97 * (1 - smootherstep((u - 0.42) / 0.46));
  return 0;
}

export class PhysicsWorld {
  readonly chains = new Map<string, ChainRuntimeState>();
  pins: GrabPin[] = [];
  keepOnRelease = true;
  showPins = true;
  activeGrabChainId: string | null = null;
  activeGrabPinId: string | null = null;
  spinAngleRad = 0;
  activeSpinFactor = 0;
  private singleTurnDuration = 1.9;
  private singleTurnElapsed = -1;
  private time = 0;
  private prevHeadX = 0;
  private prevHeadY = 0;
  private prevBodyX = 0;
  private prevEyeOpen = 1;

  // Acting director micro-saccade & eye-jelly state
  private saccNextAt = 1.4;
  private saccTargetX = 0;
  private saccTargetY = 0;
  private saccX = 0;
  private saccY = 0;
  private jellyX = 0;
  private jellyVX = 0;
  private jellyY = 0;
  private jellyVY = 0;

  readonly director: ActingDirectorState = {
    breathWave: 0.5,
    breathRebound: 0,
    saccadeX: 0,
    saccadeY: 0,
    idleYaw: 0,
    idlePitch: 0,
    idleRoll: 0,
    idleBrowY: 0,
    eyeJellyX: 0,
    eyeJellyY: 0,
    twirlProgress: 0,
    twirlBodyX: 0,
    twirlYaw: 0,
    twirlRoll: 0,
    twirlDipY: 0,
    twirlArmFlare: 0,
    twirlHeadSmile: 0,
    twirlSpinAngle: 0,
    twirlSpinVel: 0,
  };

  material: MaterialPhysicsSettings = { ...MATERIAL_PRESETS.standard };

  loadSpecs(specs: PhysicsChainSpec[]): void {
    this.chains.clear();
    this.pins = [];
    this.activeGrabChainId = null;
    this.activeGrabPinId = null;

    for (const spec of specs) {
      const count = Math.max(2, spec.nodes);
      const nodeOffsets: [number, number][] = [];
      const nodeVelocities: [number, number][] = [];
      for (let i = 0; i < count; i++) {
        nodeOffsets.push([0, 0]);
        nodeVelocities.push([0, 0]);
      }
      this.chains.set(spec.id, { spec, nodeOffsets, nodeVelocities });
    }
  }

  setMaterialPreset(preset: MaterialPresetId): void {
    this.material = { ...MATERIAL_PRESETS[preset] };
  }

  triggerSingleTurn(): void {
    this.singleTurnElapsed = 0;
  }

  resetShape(): void {
    this.pins = [];
    this.activeGrabChainId = null;
    this.activeGrabPinId = null;
    this.spinAngleRad = 0;
    this.activeSpinFactor = 0;
    this.singleTurnElapsed = -1;
    this.director.twirlProgress = 0;
    this.director.twirlSpinAngle = 0;
    this.director.twirlSpinVel = 0;
    for (const st of this.chains.values()) {
      for (let i = 0; i < st.nodeOffsets.length; i++) {
        st.nodeOffsets[i][0] = 0;
        st.nodeOffsets[i][1] = 0;
        st.nodeVelocities[i][0] = 0;
        st.nodeVelocities[i][1] = 0;
      }
    }
  }

  removePin(pinId: string): void {
    this.pins = this.pins.filter((p) => p.id !== pinId);
  }

  clearAllPins(): void {
    this.pins = [];
  }

  /** Nearest point-to-segment distance from (nx, ny) to physics chain segment [anchor -> liveTip]. */
  pickChainAt(nx: number, ny: number, maxDist = 0.24): PhysicsChainSpec | null {
    let best: PhysicsChainSpec | null = null;
    let bestDist = maxDist;

    for (const st of this.chains.values()) {
      const tipIdx = st.nodeOffsets.length - 1;
      const off = st.nodeOffsets[tipIdx];
      const ax = st.spec.anchor[0];
      const ay = st.spec.anchor[1];
      const tx = st.spec.tip[0] + off[0];
      const ty = st.spec.tip[1] + off[1];
      const vx = tx - ax;
      const vy = ty - ay;
      const len2 = vx * vx + vy * vy;
      const proj = len2 > 1e-6 ? clamp(((nx - ax) * vx + (ny - ay) * vy) / len2, 0.15, 1) : 1;
      const px = ax + vx * proj;
      const py = ay + vy * proj;
      const d = Math.hypot(nx - px, ny - py);
      if (d < bestDist) {
        bestDist = d;
        best = st.spec;
      }
    }
    return best;
  }

  startGrab(nx: number, ny: number): GrabPin | null {
    const spec = this.pickChainAt(nx, ny);
    if (!spec) return null;

    this.activeGrabChainId = spec.id;
    let existing = this.pins.find((p) => p.chainId === spec.id);
    const radius = spec.category === 'skirt' ? 0.19 : spec.id.includes('ahoge') ? 0.11 : 0.15;
    if (!existing) {
      const idx = this.pins.length + 1;
      existing = {
        id: `pin_${Date.now()}_${idx}`,
        chainId: spec.id,
        label: `固定点 ${idx} (${spec.label})`,
        anchor: [nx, ny],
        dx: 0,
        dy: 0,
        radius,
        depthOffset: 0,
      };
      this.pins.push(existing);
    } else {
      // Grab smoothly from current point with existing anchor retained so pin updates continuously
      existing.anchor = [nx - existing.dx, ny - existing.dy];
    }
    this.activeGrabPinId = existing.id;
    return existing;
  }

  moveGrab(nx: number, ny: number): void {
    if (!this.activeGrabPinId) return;
    const pin = this.pins.find((p) => p.id === this.activeGrabPinId);
    if (!pin) return;
    const st = this.chains.get(pin.chainId);
    if (!st) return;

    const baseAnchor = pin.anchor ?? st.spec.tip;
    pin.dx = clamp(nx - baseAnchor[0], -0.22, 0.22);
    pin.dy = clamp(ny - baseAnchor[1], -0.20, 0.20);
  }

  endGrab(): void {
    if (!this.keepOnRelease && this.activeGrabPinId) {
      this.removePin(this.activeGrabPinId);
    }
    this.activeGrabChainId = null;
    this.activeGrabPinId = null;
  }

  step(dtRaw: number, params: AvatarParams): void {
    const dt = Math.min(dtRaw, 0.04);
    this.time += dt;

    // Update Acting Director signals cleanly even at rest
    const d = this.director;
    const breathPhase = this.time / 4.2;
    d.breathWave = breathCurve01(breathPhase);
    d.breathRebound = -Math.cos(Math.PI * 4 * breathPhase);

    if (this.time >= this.saccNextAt) {
      const r1 = Math.sin(this.time * 17.31 + 1.1) * 0.5 + 0.5;
      const r2 = Math.sin(this.time * 29.17 + 3.7) * 0.5 + 0.5;
      this.saccTargetX = r1 < 0.65 ? 0 : (r1 - 0.82) * 0.35;
      this.saccTargetY = r2 < 0.72 ? 0 : (r2 - 0.86) * 0.22;
      this.saccNextAt = this.time + 1.8 + r1 * 2.1;
    }
    const kSacc = 1 - Math.exp(-22 * dt);
    this.saccX += (this.saccTargetX - this.saccX) * kSacc;
    this.saccY += (this.saccTargetY - this.saccY) * kSacc;
    d.saccadeX = this.saccX;
    d.saccadeY = this.saccY;

    // Subtle serene curiosity micro-motion (never robotic static statue)
    d.idleYaw = perlin1D(this.time * 0.26, 19) * 0.055;
    d.idlePitch = perlin1D(this.time * 0.21, 53) * 0.035 + (d.breathWave - 0.5) * 0.025;
    d.idleRoll = perlin1D(this.time * 0.18, 89) * 0.035;
    d.idleBrowY = Math.max(0, d.breathWave - 0.4) * 0.08 + clamp(-this.saccY * 0.8, -0.05, 0.06);

    const vxHead = (params.headX - this.prevHeadX) / Math.max(dt, 1e-3);
    const vyHead = (params.headY - this.prevHeadY) / Math.max(dt, 1e-3);
    const vxBody = (params.bodyX - this.prevBodyX) / Math.max(dt, 1e-3);
    const avgEyeOpen = (params.eyeOpenL + params.eyeOpenR) * 0.5;
    const eyeImpact = Math.max(0, this.prevEyeOpen - avgEyeOpen) / Math.max(dt, 1e-3);
    this.prevHeadX = params.headX;
    this.prevHeadY = params.headY;
    this.prevBodyX = params.bodyX;
    this.prevEyeOpen = avgEyeOpen;

    // Eye-jelly micro-oscillator on corneal highlight (wets eyes smoothly on blinks & fast glances)
    const jAx = (-vxHead * 0.0024 - 115 * this.jellyX - 7.8 * this.jellyVX);
    const jAy = (-vyHead * 0.002 + eyeImpact * 0.0005 - 115 * this.jellyY - 7.8 * this.jellyVY);
    this.jellyVX += jAx * dt;
    this.jellyVY += jAy * dt;
    this.jellyX = clamp(this.jellyX + this.jellyVX * dt, -0.0045, 0.0045);
    this.jellyY = clamp(this.jellyY + this.jellyVY * dt, -0.0045, 0.0045);
    d.eyeJellyX = this.jellyX;
    d.eyeJellyY = this.jellyY;

    if (!params.physicsEnabled) return;

    // Coordinated full-body Twirl Choreography ("轻盈转身摆裙") + continuous Dance Sway
    const rpmRad = (params.skirtSpinSpeed * Math.PI * 2) / 60;
    let effectiveSpin = 0;
    const dir = params.skirtSpinDir;
    d.twirlProgress = 0;
    d.twirlBodyX = 0;
    d.twirlYaw = 0;
    d.twirlRoll = 0;
    d.twirlDipY = 0;
    d.twirlArmFlare = 0;
    d.twirlHeadSmile = 0;
    d.twirlSpinAngle = 0;
    d.twirlSpinVel = 0;

    if (this.singleTurnElapsed >= 0) {
      this.singleTurnElapsed += dt;
      const p = clamp(this.singleTurnElapsed / this.singleTurnDuration, 0, 1);
      d.twirlProgress = p;
      // 2.5D Anti-Paper-Flat Dance Twirl:
      // Stays strictly inside volumetric 3/4 oblique sweet spot (never collapses 2D planes edge-on at 90 deg!)
      // while driving high-momentum centrifugal skirt flare, trailing hair swirl, arm lift & poised bounce.
      const swayEnv = Math.sin(Math.PI * p);
      const prepWave = Math.sin(clamp(p / 0.12, 0, 1) * Math.PI);
      const settleWave = Math.sin(clamp((p - 0.84) / 0.16, 0, 1) * Math.PI);
      const arcPhase = Math.PI * 2 * Math.pow(p, 0.88);
      const whipWave = Math.sin(arcPhase);

      d.twirlSpinAngle = 0;
      d.twirlSpinVel = whipWave * swayEnv * dir;

      this.spinAngleRad += (dt / this.singleTurnDuration) * dir * (2.2 + 8.6 * Math.pow(swayEnv, 0.85));
      effectiveSpin = clamp(Math.pow(swayEnv, 0.65) * 1.0, 0, 1.0);

      d.twirlBodyX = (whipWave * 0.44 + swayEnv * 0.14) * dir;
      // Zero-start / zero-end enveloped S-curve yaw (no frame-1 head snap)
      d.twirlYaw = Math.sin(Math.PI * 2 * Math.pow(p, 0.92)) * Math.pow(swayEnv, 0.45) * 0.72 * dir;
      d.twirlRoll = -whipWave * 0.24 * dir;
      d.twirlDipY = prepWave * 0.0075 - Math.sin(Math.PI * swayEnv * 0.85) * 0.0065 + settleWave * 0.0055;
      d.twirlArmFlare = clamp(0.28 * swayEnv + Math.pow(swayEnv, 0.72) * 0.72, 0, 1.0);
      d.twirlHeadSmile = swayEnv;

      if (p >= 1) {
        this.singleTurnElapsed = -1;
        d.twirlSpinAngle = 0;
        d.twirlSpinVel = 0;
      }
    } else if (params.skirtSpinSpeed > 0) {
      this.spinAngleRad += rpmRad * dt * dir;
      effectiveSpin = clamp(params.skirtSpinSpeed / 48, 0, 1);
      d.twirlBodyX = Math.sin(this.spinAngleRad * 0.5) * 0.22 * effectiveSpin * dir;
      d.twirlYaw = Math.sin(this.spinAngleRad * 0.5 + 0.35) * 0.26 * effectiveSpin * dir;
      d.twirlRoll = -Math.sin(this.spinAngleRad * 0.5) * 0.12 * effectiveSpin * dir;
      d.twirlDipY = Math.abs(Math.sin(this.spinAngleRad * 0.5)) * 0.005 * effectiveSpin;
      d.twirlArmFlare = effectiveSpin * 0.55;
      d.twirlHeadSmile = effectiveSpin * 0.45;
    } else {
      const mod = ((this.spinAngleRad % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
      this.spinAngleRad -= mod * Math.min(1, dt * 4.5);
    }
    this.activeSpinFactor = effectiveSpin;

    const windRad = (params.windAngleDeg * Math.PI) / 180;
    const windX = Math.cos(windRad) * params.windStrength;
    const windY = Math.sin(windRad) * params.windStrength * 0.45;

    const stiffnessK = 28 + (this.material.stiffness / 100) * 140;
    const massFactor = 0.65 + (this.material.mass / 100) * 1.1;
    const flexGain = 0.35 + (this.material.flexibility / 100) * 1.25;
    const dampingC = 2.4 + (this.material.damping / 100) * 10.5;

    for (const st of this.chains.values()) {
      const { spec, nodeOffsets, nodeVelocities } = st;
      const pin = this.pins.find((p) => p.chainId === spec.id);
      const count = nodeOffsets.length;

      for (let i = 1; i < count; i++) {
        const frac = i / (count - 1);
        const parentX = nodeOffsets[i - 1][0];
        const parentY = nodeOffsets[i - 1][1];

        const gust = perlin1D(this.time * 2.1 + i * 0.45, spec.id.length * 97);
        const breathWave = (d.breathWave - 0.5) * 0.0032 * (0.4 + params.breath) * Math.sin(frac * Math.PI * 0.7);

        const sideSign = spec.tip[0] < 0.48 ? -1 : spec.tip[0] > 0.52 ? 1 : 0;
        const isAhoge = spec.id.includes('ahoge') || spec.tip[1] < spec.anchor[1];
        const chainTwirlMult = isAhoge ? 0.22 : 1.0;
        const twirlTorqueX =
          (-d.twirlBodyX * 0.042 * spec.gravityScale - d.twirlSpinVel * 0.028 * spec.spinScale) *
          frac *
          chainTwirlMult;
        const centrifugalX =
          (sideSign * 0.036 * effectiveSpin +
            Math.sin(this.spinAngleRad + frac * 1.65) * 0.020 * effectiveSpin) *
            spec.spinScale *
            chainTwirlMult +
          twirlTorqueX;
        const centrifugalY = -0.015 * effectiveSpin * spec.spinScale * chainTwirlMult;

        let targetX =
          parentX * 0.68 +
          (-vxHead * 0.015 * spec.gravityScale - vxBody * 0.012) * flexGain * frac +
          (windX * 0.088 * spec.windScale + gust * 0.014 * (0.25 + params.windStrength)) *
            flexGain *
            frac +
          centrifugalX +
          params.headZ * 0.026 * spec.gravityScale * frac;

        let targetY =
          parentY * 0.68 +
          (-vyHead * 0.008 * spec.gravityScale + breathWave) * flexGain * frac +
          (windY * 0.055 * spec.windScale - Math.abs(windX) * 0.016 * spec.windScale) *
            flexGain *
            frac +
          centrifugalY +
          0.006 * (this.material.mass / 100) * frac;

        if (pin) {
          targetX = pin.dx * Math.pow(frac, 0.85);
          targetY = pin.dy * Math.pow(frac, 0.85);
        }

        const maxOffX = pin
          ? 0.24
          : spec.category === 'skirt'
            ? 0.085
            : isAhoge
              ? 0.032
              : spec.id.includes('bangs')
                ? 0.020
                : spec.category === 'accessory'
                  ? 0.055
                  : 0.135;
        const maxOffY = pin
          ? 0.22
          : spec.category === 'skirt'
            ? 0.036
            : isAhoge
              ? 0.024
              : spec.id.includes('bangs')
                ? 0.016
                : spec.category === 'accessory'
                  ? 0.035
                  : 0.065;

        const off = nodeOffsets[i];
        const vel = nodeVelocities[i];
        const springMult = pin ? stiffnessK * 2.4 : stiffnessK * (1.12 - 0.32 * frac);
        const ax = (springMult * (targetX - off[0]) - dampingC * vel[0]) / massFactor;
        const ay = (springMult * (targetY - off[1]) - dampingC * vel[1]) / massFactor;

        vel[0] += ax * dt;
        vel[1] += ay * dt;
        off[0] = clamp(off[0] + vel[0] * dt, -maxOffX, maxOffX);
        off[1] = clamp(off[1] + vel[1] * dt, -maxOffY, maxOffY);
      }
    }
  }
}
