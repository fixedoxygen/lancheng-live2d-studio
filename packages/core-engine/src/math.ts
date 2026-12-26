/** 1D Cubic Bézier evaluation for eyelashes, eyebrows, and mouth curves. */
export function evalCubicBezier1D(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  t: number
): number {
  const u = 1 - t;
  return (
    u * u * u * p0 +
    3 * u * u * t * p1 +
    3 * u * t * t * p2 +
    t * t * t * p3
  );
}

const BERNSTEIN_BUF_U = new Float64Array(4);
const BERNSTEIN_BUF_V = new Float64Array(4);

function fillBernstein3(t: number, out: Float64Array): void {
  const u = 1 - t;
  out[0] = u * u * u;
  out[1] = 3 * u * u * t;
  out[2] = 3 * u * t * t;
  out[3] = t * t * t;
}

/**
 * Evaluate a 4x4 Cubic Bézier Surface Free-Form Deformation (FFD) lattice.
 * `offsets` contains 16 [dx, dy] control-point offsets in row-major order (4 rows of 4).
 */
export function evalBezierFFD4x4(
  offsets: ReadonlyArray<readonly [number, number]>,
  u: number,
  v: number,
  out: [number, number]
): void {
  fillBernstein3(u, BERNSTEIN_BUF_U);
  fillBernstein3(v, BERNSTEIN_BUF_V);

  let dx = 0;
  let dy = 0;
  for (let j = 0; j < 4; j++) {
    const bv = BERNSTEIN_BUF_V[j];
    const rowBase = j * 4;
    for (let i = 0; i < 4; i++) {
      const w = BERNSTEIN_BUF_U[i] * bv;
      const pt = offsets[rowBase + i];
      dx += pt[0] * w;
      dy += pt[1] * w;
    }
  }
  out[0] = dx;
  out[1] = dy;
}

/** C2 continuous Ken Perlin (2002) smootherstep interpolation. */
export function smootherstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** Deterministic 1D Perlin-style smooth gradient noise in [-1, 1] for idle organic motion. */
export function perlin1D(x: number, seed = 1337): number {
  const i0 = Math.floor(x);
  const i1 = i0 + 1;
  const f = x - i0;

  const grad = (idx: number): number => {
    let h = (idx * 374761393 + seed * 668265263) | 0;
    h = ((h ^ (h >> 13)) * 1274126177) | 0;
    h = h ^ (h >> 16);
    return ((h & 0xffff) / 32767.5) - 1;
  };

  const g0 = grad(i0) * f;
  const g1 = grad(i1) * (f - 1);
  const w = smootherstep(f);
  return g0 * (1 - w) + g1 * w;
}

/**
 * Adaptive One-Euro Filter (Casiez et al.) for webcam ARKit/face landmarks:
 * suppresses micro-jitter at rest while keeping fast movements responsive.
 */
export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private xPrev: number | null = null;
  private dxPrev = 0;

  constructor(minCutoff = 1.1, beta = 0.25, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(dt, 1e-4));
  }

  filter(value: number, dt: number): number {
    if (this.xPrev === null) {
      this.xPrev = value;
      this.dxPrev = 0;
      return value;
    }

    const dx = (value - this.xPrev) / Math.max(dt, 1e-4);
    const aD = this.alpha(this.dCutoff, dt);
    const edx = aD * dx + (1 - aD) * this.dxPrev;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const aX = this.alpha(cutoff, dt);
    const filtered = aX * value + (1 - aX) * this.xPrev;

    this.xPrev = filtered;
    this.dxPrev = edx;
    return filtered;
  }

  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }
}

export class OneEuroFilterBank<K extends string> {
  private filters = new Map<K, OneEuroFilter>();
  private minCutoff: number;
  private beta: number;

  constructor(minCutoff = 1.15, beta = 0.28) {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  filter(key: K, value: number, dt: number): number {
    let f = this.filters.get(key);
    if (!f) {
      f = new OneEuroFilter(this.minCutoff, this.beta);
      this.filters.set(key, f);
    }
    return f.filter(value, dt);
  }

  resetAll(): void {
    for (const f of this.filters.values()) f.reset();
  }
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
