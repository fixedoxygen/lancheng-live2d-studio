import type { PsdLayerNode } from '@lumia/psd-exporter';
import type { AvatarBundle, AvatarParams } from './types.ts';

export * from './types.ts';
export * from './math.ts';
export * from './kinematics.ts';
export * from './physics.ts';
export * from './deformer.ts';
export * from './renderer.ts';
export * from './sampleLumia.ts';
export * from './faceTracker.ts';
export * from './openExports.ts';
export * from './expressions.ts';

export function createDefaultParams(): AvatarParams {
  return {
    headX: 0,
    headY: 0,
    headZ: 0,
    eyeOpenL: 1,
    eyeOpenR: 1,
    eyeBallX: 0,
    eyeBallY: 0,
    mouthOpen: 0,
    mouthForm: 0.25,
    browY: 0,
    breath: 0.5,
    bodyX: 0,
    windStrength: 0.15,
    windAngleDeg: 15,
    skirtSpinSpeed: 0,
    skirtSpinDir: 1,
    lightAzimuthDeg: -35,
    lightElevationDeg: 45,
    relightPreset: 'albedo',
    artStyle: 'clear',
    scenePreset: 'atelier',
    whiteClayMode: false,
    orthoMode: false,
    explodeAmount: 0,
    layerSolo: 'all',
    singleLayerSoloId: null,
    showSkeleton: false,
    showMeshWireframe: false,
    physicsEnabled: true,
    cameraAzimuthDeg: 0,
    cameraElevationDeg: 0,
    cameraZoom: 1.0,
  };
}

/**
 * Convert any AvatarBundle into a Cubism-ready grouped PSD layer tree
 * ordered top-to-bottom for @lumia/psd-exporter.
 */
export function bundleToPsdLayers(bundle: AvatarBundle): PsdLayerNode[] {
  const groups = new Map<string, PsdLayerNode[]>();
  const sortedDesc = [...bundle.layers].sort((a, b) => b.zOrder - a.zOrder);

  for (const layer of sortedDesc) {
    if (layer.renderMode === 'live-only') continue;
    const arr = groups.get(layer.psdGroup) ?? [];
    arr.push({
      kind: 'layer',
      name: layer.name,
      width: bundle.width,
      height: bundle.height,
      rgba: layer.rgba,
      clipping: Boolean(layer.clipTo),
      blendMode: layer.blendMode ?? 'normal',
      visible: !layer.role.startsWith('eye_lid_closed'),
    });
    groups.set(layer.psdGroup, arr);
  }

  return Array.from(groups.entries()).map(([groupName, children]) => ({
    kind: 'group',
    name: groupName,
    opened: true,
    children,
  }));
}
