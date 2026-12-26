import type { AvatarBundle } from '@lumia/core-engine';

export interface CopyrightAttestation {
  confirmedRights: boolean;
  intendedUse: 'personal' | 'original' | 'licensed';
  confirmedAtIso: string;
}

export interface EntryAuditResult {
  passed: boolean;
  width: number;
  height: number;
  aspectRatio: number;
  foregroundCoverage: number;
  backgroundCleanliness: number;
  hasTransparency: boolean;
  notes: string[];
}

export interface PerceptionMaps {
  width: number;
  height: number;
  cutoutRgba: Uint8ClampedArray;
  depthRgba: Uint8ClampedArray;
  normalRgba: Uint8ClampedArray;
  clayRgba: Uint8ClampedArray;
  metalnessRgba: Uint8ClampedArray;
}

export interface PortraitLandmarks {
  /** Normalized [0..1] coordinates */
  crownY: number;
  eyeL: [number, number];
  eyeR: [number, number];
  mouth: [number, number];
  chinY: number;
  waistY: number;
  headHalfWidth: number;
}

export interface QaGateItem {
  id: string;
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export type DecompositionBackend =
  | 'local-zero-gpu'
  | 'local-gpu-worker'
  | 'byok-gemini-nb3';

export interface ExternalLayerOverrides {
  inpaintedFaceRgba?: Uint8ClampedArray;
  closedEyesRgba?: Uint8ClampedArray;
  backHairRgba?: Uint8ClampedArray;
  frontHairCleanRgba?: Uint8ClampedArray;
  torsoCleanRgba?: Uint8ClampedArray;
}

export type RigMode = 'auto' | 'whole-portrait' | 'layered-auto';
export type PreferredLocalBackend = 'auto' | 'see_through' | 'opencv';

export interface PipelineOptions {
  attestation: CopyrightAttestation;
  backend: DecompositionBackend;
  rigMode?: RigMode;
  localWorkerUrl?: string;
  preferredLocalBackend?: PreferredLocalBackend;
  byokApiKey?: string;
  byokModel?: string;
  enableByokImageEdit?: boolean;
  landmarks?: PortraitLandmarks;
  characterName?: string;
  externalOverrides?: ExternalLayerOverrides;
}

export interface PipelineResult {
  audit: EntryAuditResult;
  perception: PerceptionMaps;
  landmarks: PortraitLandmarks;
  bundle: AvatarBundle;
  qaGates: QaGateItem[];
  overallScore: number;
  backendUsed: DecompositionBackend;
  vlmCritique?: string;
}
