export type BackendPreference = 'auto' | 'webgpu' | 'webgl2';
export type ActiveBackend = 'webgpu' | 'webgl2';

export type ArtStyleId =
  | 'clear'
  | 'cel'
  | 'acrylic'
  | 'goldleaf'
  | 'halftone'
  | 'holographic'
  | 'watercolor';

export type RelightPresetId = 'albedo' | 'twilight' | 'candle' | 'moonlight';

export type ScenePresetId =
  | 'atelier'
  | 'rainy_study'
  | 'observatory'
  | 'greenhouse'
  | 'moon_terrace'
  | 'white_studio';

export type MaterialPresetId = 'silk' | 'standard' | 'heavy' | 'stiff';

export type LayerGroupId = 'all' | 'hair' | 'face' | 'body' | 'skirt' | 'accessories';

export type LayerRole =
  | 'body_unified'
  | 'hair_back'
  | 'hair_back_wing_l'
  | 'hair_back_wing_r'
  | 'hair_crown'
  | 'arm_l'
  | 'arm_r'
  | 'legs'
  | 'skirt'
  | 'torso'
  | 'neck'
  | 'head_base'
  | 'face_blush'
  | 'face_nose'
  | 'face_forehead_shadow'
  | 'mouth_cavity'
  | 'mouth_tongue'
  | 'mouth_teeth'
  | 'mouth_lip'
  | 'eye_sclera_l'
  | 'eye_sclera_r'
  | 'eye_iris_l'
  | 'eye_iris_r'
  | 'eye_pupil_l'
  | 'eye_pupil_r'
  | 'eye_highlight_l'
  | 'eye_highlight_r'
  | 'eye_lash_l'
  | 'eye_lash_r'
  | 'eye_lid_closed_l'
  | 'eye_lid_closed_r'
  | 'brow_l'
  | 'brow_r'
  | 'bangs'
  | 'side_hair_l'
  | 'side_hair_r'
  | 'ahoge'
  | 'accessory';

export interface PhysicsChainSpec {
  id: string;
  label: string;
  /** Anchor point in normalized [0..1] canvas coordinates */
  anchor: [number, number];
  /** Tip point in normalized [0..1] canvas coordinates */
  tip: [number, number];
  /** Number of simulated nodes (default 4 for S-wave chain) */
  nodes: number;
  /** Sensitivity to head X/Y motion, wind, and skirt spin */
  gravityScale: number;
  windScale: number;
  spinScale: number;
  /** Semantic category for interactive grab/pin handles */
  category: 'hair' | 'skirt' | 'accessory';
}

export interface AvatarLayerSpec {
  id: string;
  name: string;
  psdGroup: string;
  groupCategory: Exclude<LayerGroupId, 'all'>;
  role: LayerRole;
  /** Z-order from back (0) to front */
  zOrder: number;
  /** Depth bias [0..1] used for 3D skull pseudo-projection & explode fanning */
  depthBias: number;
  /** Normalized rotation pivot [0..1, 0..1] in avatar coordinate space */
  pivot: [number, number];
  /** Localized center [0..1, 0..1] for eye/mouth morphing (defaults to pivot) */
  featureCenter?: [number, number];
  /** Mesh grid density [cols, rows] */
  meshGrid: [number, number];
  /** Optional layer ID used as stencil mask (e.g. eye_sclera_l) */
  clipTo?: string;
  /** Physics chain driving secondary motion on this layer */
  physicsChainId?: string;
  /** Controls visibility across normal live stage vs explode/PSD view */
  renderMode?: 'all' | 'live-only' | 'explode-only';
  /** Optional blend mode for dynamic cast shadows (multiply) or optical glow (additive/screen) */
  blendMode?: 'normal' | 'multiply' | 'additive' | 'screen';
  /** Optional anatomical landmarks for seamless continuous body deformation */
  anatomy?: { crownY: number; chinY: number; waistY: number; headHalfWidth: number };
  /** Metallic / PBR accent factor [0..1] */
  metalness?: number;
  /** Full canvas RGBA pixels (width * height * 4) */
  rgba: Uint8ClampedArray;
  /** Optional RGB normal map pixels (width * height * 4) */
  normalRgba?: Uint8ClampedArray;
}

export interface AnatomicalRig {
  spine: {
    pelvis: [number, number];
    waist: [number, number];
    chest: [number, number];
    collar: [number, number];
  };
  head: {
    neckTop: [number, number];
    chin: [number, number];
    skullCenter: [number, number];
    crown: [number, number];
    headHalfWidth: number;
    eyeL: [number, number];
    eyeR: [number, number];
    mouth: [number, number];
  };
  arms: {
    left: {
      shoulder: [number, number];
      elbow: [number, number];
      wrist: [number, number];
      hand: [number, number];
    };
    right: {
      shoulder: [number, number];
      elbow: [number, number];
      wrist: [number, number];
      hand: [number, number];
    };
  };
}

export interface AvatarBundle {
  id: string;
  name: string;
  subtitle: string;
  origin: 'built-in-oc' | 'ai-generated';
  width: number;
  height: number;
  layers: AvatarLayerSpec[];
  physicsChains: PhysicsChainSpec[];
  /** Shared hierarchical skeleton landmarks driving mesh deformation & Rig overlay */
  rig?: AnatomicalRig;
  /** Optional QA metrics if produced by the AI generator */
  qaScore?: number;
}

export interface MaterialPhysicsSettings {
  preset: MaterialPresetId | 'custom';
  stiffness: number; // 0..100
  mass: number; // 0..100
  flexibility: number; // 0..100
  damping: number; // 0..100
}

export interface GrabPin {
  id: string;
  chainId: string;
  label: string;
  /** Initial grabbed coordinate in normalized [0..1] canvas space */
  anchor?: [number, number];
  /** Target displacement in normalized canvas coordinates */
  dx: number;
  dy: number;
  /** Soft cloth influence radius in normalized canvas coordinates */
  radius?: number;
  /** Depth offset [-44..44] inspired by aki-maron.site */
  depthOffset: number;
}

export interface AvatarParams {
  headX: number; // -1..1
  headY: number; // -1..1
  headZ: number; // -1..1 (tilt)
  eyeOpenL: number; // 0..1
  eyeOpenR: number; // 0..1
  eyeBallX: number; // -1..1
  eyeBallY: number; // -1..1
  mouthOpen: number; // 0..1
  mouthForm: number; // -1 (U/O) .. 0 (neutral) .. 1 (smile/A/I)
  browY: number; // -1..1
  breath: number; // 0..1
  bodyX: number; // -1..1
  windStrength: number; // 0..1
  windAngleDeg: number; // -180..180
  skirtSpinSpeed: number; // rotations per minute (0..48)
  skirtSpinDir: 1 | -1;
  lightAzimuthDeg: number; // -180..180
  lightElevationDeg: number; // -80..90
  relightPreset: RelightPresetId;
  artStyle: ArtStyleId;
  scenePreset: ScenePresetId;
  whiteClayMode: boolean;
  orthoMode: boolean;
  explodeAmount: number; // 0..1
  layerSolo: LayerGroupId;
  singleLayerSoloId?: string | null;
  showSkeleton: boolean;
  showMeshWireframe?: boolean;
  physicsEnabled: boolean;
  /** Optional per-group offscreen opacity [0..1] (Cubism 5.3 style offscreen composite, zero overlap seams) */
  groupOpacity?: Partial<Record<Exclude<LayerGroupId, 'all'>, number>>;
  /** Optional procedural Blend Shapes expression weights [0..1] */
  expressions?: {
    starEyes?: number;
    heartEyes?: number;
    heavyBlush?: number;
    sweatDrop?: number;
    gloomShadow?: number;
  };
  cameraAzimuthDeg: number; // -45..45
  cameraElevationDeg: number; // -35..35
  cameraZoom: number; // 0.6..2.2
}

export interface RendererStats {
  backend: ActiveBackend;
  fps: number;
  frameMs: number;
  layerCount: number;
  triangleCount: number;
}
