import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';
import type { ExternalFaceTrackerProvider, TrackingReading } from '@lumia/core-engine';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Local privacy-first MediaPipe Face Landmarker (478 landmarks + ARKit 52 blendshapes).
 * Runs 100% locally using WASM + task model served from ./mediapipe/ (zero network uploads).
 */
export class MediaPipeArkitTracker implements ExternalFaceTrackerProvider {
  readonly label = 'MediaPipe ARKit 52';
  private landmarker: FaceLandmarker | null = null;
  private lastVideoTime = -1;
  private initPromise: Promise<void> | null = null;
  private ready = false;

  get isReady(): boolean {
    return this.ready;
  }

  async init(): Promise<void> {
    if (this.ready) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks('./mediapipe/wasm');
      const baseOptions = {
        modelAssetPath: './mediapipe/face_landmarker.task',
      };
      try {
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { ...baseOptions, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      } catch {
        this.landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { ...baseOptions, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      }
      this.ready = true;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  detect(video: HTMLVideoElement, timestampMs: number): Partial<TrackingReading> | null {
    if (!this.ready || !this.landmarker || video.readyState < 2) return null;
    if (video.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = video.currentTime;

    const result = this.landmarker.detectForVideo(video, timestampMs);
    const categories = result.faceBlendshapes?.[0]?.categories;
    if (!categories || categories.length === 0) return null;

    const bs = new Map<string, number>();
    for (const c of categories) {
      bs.set(c.categoryName, c.score);
    }
    const g = (name: string): number => bs.get(name) ?? 0;

    // Head pose rotation matrix (4x4 column-major) -> normalized yaw/pitch/roll
    let headX = 0;
    let headY = 0;
    let headZ = 0;
    const mat = result.facialTransformationMatrixes?.[0]?.data;
    if (mat && mat.length >= 11) {
      const m00 = mat[0];
      const m10 = mat[1];
      const m20 = mat[2];
      const m21 = mat[6];
      const m22 = mat[10];
      const sy = Math.hypot(m00, m10);
      const pitch = Math.atan2(-m20, sy);
      const yaw = Math.atan2(m21, m22);
      const roll = Math.atan2(m10, m00);
      // Use classic matrix Euler extraction matching mirrored webcam intuition
      const yawRad = Math.atan2(mat[8], mat[10]);
      const pitchRad = Math.atan2(-mat[9], Math.hypot(mat[8], mat[10]));
      headX = clamp(-yawRad * 1.9, -1, 1);
      headY = clamp(pitchRad * 2.1, -1, 1);
      headZ = clamp(-roll * 1.8, -1, 1);
      if (!Number.isFinite(headX) || !Number.isFinite(headY) || !Number.isFinite(headZ)) {
        headX = clamp(-yaw * 1.4, -1, 1);
        headY = clamp(pitch * 1.4, -1, 1);
        headZ = 0;
      }
    }

    // Mirrored webcam feel: user's right eye drives avatar's left eye for natural mirror sync
    const blinkL = g('eyeBlinkRight');
    const blinkR = g('eyeBlinkLeft');
    const squintL = g('eyeSquintRight') * 0.28;
    const squintR = g('eyeSquintLeft') * 0.28;
    const eyeOpenL = clamp(1 - blinkL * 1.18 - squintL, 0, 1);
    const eyeOpenR = clamp(1 - blinkR * 1.18 - squintR, 0, 1);

    const eyeBallX = clamp((g('eyeLookOutLeft') + g('eyeLookInRight') - g('eyeLookInLeft') - g('eyeLookOutRight')) * 0.85, -1, 1);
    const eyeBallY = clamp((g('eyeLookUpLeft') + g('eyeLookUpRight') - g('eyeLookDownLeft') - g('eyeLookDownRight')) * 0.85, -1, 1);

    const browY = clamp(
      g('browInnerUp') * 0.9 + (g('browOuterUpLeft') + g('browOuterUpRight')) * 0.4 - (g('browDownLeft') + g('browDownRight')) * 0.55,
      -1,
      1
    );

    const mouthOpen = clamp(g('jawOpen') * 1.35, 0, 1);
    const smile = (g('mouthSmileLeft') + g('mouthSmileRight')) * 0.58;
    const round = (g('mouthPucker') + g('mouthFunnel')) * 0.72;
    const frown = (g('mouthFrownLeft') + g('mouthFrownRight')) * 0.25;
    const mouthForm = clamp(smile - round - frown, -1, 1);

    return {
      headX,
      headY,
      headZ,
      eyeOpenL,
      eyeOpenR,
      eyeBallX,
      eyeBallY,
      browY,
      mouthOpen,
      mouthForm,
    };
  }

  dispose(): void {
    this.ready = false;
    this.initPromise = null;
    try {
      this.landmarker?.close();
    } catch {
      // ignore close errors
    }
    this.landmarker = null;
  }
}

export interface StaticFaceDetectionResult {
  eyeL: [number, number];
  eyeR: [number, number];
  mouth: [number, number];
  chinY: number;
  headHalfWidth: number;
}

/**
 * One-shot local MediaPipe Face Landmarker in IMAGE mode for accurate eye/mouth/chin
 * alignment on uploaded illustrations (100% local WASM + task model, zero CDN uploads).
 */
export async function detectStaticPortraitLandmarks(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<StaticFaceDetectionResult | null> {
  if (typeof document === 'undefined' || width < 32 || height < 32) return null;
  let imageLandmarker: FaceLandmarker | null = null;
  try {
    const vision = await FilesetResolver.forVisionTasks('./mediapipe/wasm');
    imageLandmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: './mediapipe/face_landmarker.task', delegate: 'CPU' },
      runningMode: 'IMAGE',
      numFaces: 1,
      minFaceDetectionConfidence: 0.25,
      minFacePresenceConfidence: 0.25,
    });
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d')!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    const res = imageLandmarker.detect(c);
    const pts = res.faceLandmarks?.[0];
    if (!pts || pts.length < 400) return null;

    const avg = (indices: number[]): [number, number] => {
      let sx = 0, sy = 0;
      for (const idx of indices) {
        sx += pts[idx].x;
        sy += pts[idx].y;
      }
      return [sx / indices.length, sy / indices.length];
    };
    const eyeA = pts.length > 473 ? [pts[468].x, pts[468].y] as [number, number] : avg([33, 133, 159, 145]);
    const eyeB = pts.length > 473 ? [pts[473].x, pts[473].y] as [number, number] : avg([362, 263, 386, 374]);
    const eyeL: [number, number] = eyeA[0] <= eyeB[0] ? eyeA : eyeB;
    const eyeR: [number, number] = eyeA[0] <= eyeB[0] ? eyeB : eyeA;
    const mouth = avg([13, 14, 61, 291]);
    const chinY = pts[152].y;
    const cheekSpan = Math.abs(pts[454].x - pts[234].x);
    const headHalfWidth = clamp(cheekSpan * 0.56, 0.055, 0.22);

    const eyeMidY = (eyeL[1] + eyeR[1]) * 0.5;
    if (
      eyeR[0] - eyeL[0] < 0.03 ||
      mouth[1] <= eyeMidY + 0.015 ||
      chinY <= mouth[1] + 0.01 ||
      chinY - eyeMidY < 0.035
    ) {
      return null;
    }
    return { eyeL, eyeR, mouth, chinY, headHalfWidth };
  } catch {
    return null;
  } finally {
    try {
      imageLandmarker?.close();
    } catch {
      // ignore close errors
    }
  }
}
