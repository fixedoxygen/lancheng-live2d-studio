import type { AvatarBundle } from './types.ts';

/**
 * Generate a Live2D Cubism Physics3 (`physics3.json`) mapping exported directly
 * from the studio's physics chains so riggers can import spring-pendulum tuning
 * straight into Cubism Editor after loading the layered PSD.
 */
export function buildCubismPhysics3Json(bundle: AvatarBundle): Record<string, unknown> {
  const groups = bundle.physicsChains.map((ch, idx) => {
    const isHair = ch.category === 'hair';
    const isSkirt = ch.category === 'skirt';
    const lenPx = Math.max(
      12,
      Math.hypot(
        (ch.tip[0] - ch.anchor[0]) * bundle.width,
        (ch.tip[1] - ch.anchor[1]) * bundle.height
      )
    );
    const segCount = Math.max(2, ch.nodes - 1);
    const segLen = Math.round((lenPx / segCount) * 10) / 10;

    return {
      Id: `PhysicsSetting_${idx + 1}_${ch.id}`,
      Input: [
        {
          Source: { Target: 'Parameter', Id: 'ParamAngleX' },
          Weight: isHair ? 60 : isSkirt ? 30 : 45,
          Type: 'X',
          Reflect: false,
        },
        {
          Source: { Target: 'Parameter', Id: 'ParamAngleZ' },
          Weight: isHair ? 40 : 25,
          Type: 'Angle',
          Reflect: false,
        },
        {
          Source: { Target: 'Parameter', Id: 'ParamBodyAngleX' },
          Weight: isSkirt ? 70 : 35,
          Type: 'X',
          Reflect: false,
        },
      ],
      Output: [
        {
          Destination: { Target: 'Parameter', Id: `Param_${ch.id}` },
          VertexIndex: segCount,
          Scale: Math.round((ch.windScale * 10) * 10) / 10,
          Weight: 100,
          Type: 'Angle',
          Reflect: false,
        },
      ],
      Vertices: Array.from({ length: ch.nodes }, (_, vIdx) => ({
        Position: { X: 0, Y: vIdx * segLen },
        Mobility: vIdx === 0 ? 1 : Number(Math.max(0.75, 0.96 - vIdx * 0.04).toFixed(2)),
        Delay: Number((0.72 + vIdx * 0.06).toFixed(2)),
        Acceleration: Number((1.1 + ch.gravityScale * 0.6).toFixed(2)),
        Radius: vIdx === 0 ? 0 : segLen,
      })),
      Normalization: {
        Position: { Minimum: -10, Default: 0, Maximum: 10 },
        Angle: { Minimum: -10, Default: 0, Maximum: 10 },
      },
    };
  });

  return {
    Version: 3,
    Meta: {
      PhysicsSettingCount: groups.length,
      TotalInputCount: groups.length * 3,
      TotalOutputCount: groups.length,
      VertexCount: bundle.physicsChains.reduce((s, c) => s + c.nodes, 0),
      Fps: 60,
      EffectiveForces: {
        Gravity: { X: 0, Y: -1 },
        Wind: { X: 0, Y: 0 },
      },
      PhysicsDictionary: bundle.physicsChains.map((ch, idx) => ({
        Id: `PhysicsSetting_${idx + 1}_${ch.id}`,
        Name: ch.label,
      })),
    },
    PhysicsSettings: groups,
  };
}

/**
 * Generate a reference Cubism `model3.json` manifest sidecar pairing the PSD/rig
 * metadata, physics3.json path, and standard parameter bindings.
 * Note: official `.moc3` binaries must still be exported via Live2D Cubism Editor.
 */
export function buildCubismModel3Manifest(bundle: AvatarBundle): Record<string, unknown> {
  return {
    Version: 3,
    Name: bundle.name,
    Notice:
      'Reference manifest only. Import the exported .psd into Live2D Cubism Editor to export an official compliant .moc3 for VTube Studio.',
    FileReferences: {
      Moc: `${bundle.id}.moc3`,
      PsdSource: `${bundle.id}_cubism_layers.psd`,
      Physics: `${bundle.id}.physics3.json`,
      Textures: [],
    },
    Groups: [
      {
        Target: 'Parameter',
        Name: 'EyeBlink',
        Ids: ['ParamEyeLOpen', 'ParamEyeROpen'],
      },
      {
        Target: 'Parameter',
        Name: 'LipSync',
        Ids: ['ParamMouthOpenY', 'ParamMouthForm'],
      },
    ],
    StandardParameters: [
      'ParamAngleX',
      'ParamAngleY',
      'ParamAngleZ',
      'ParamBodyAngleX',
      'ParamBreath',
      'ParamEyeLOpen',
      'ParamEyeROpen',
      'ParamEyeBallX',
      'ParamEyeBallY',
      'ParamBrowLY',
      'ParamBrowRY',
      'ParamMouthOpenY',
      'ParamMouthForm',
    ],
  };
}

/**
 * Generate an Inochi2D-compatible open puppet JSON manifest (`.inx.json`) describing
 * the semantic part tree, z-sort order, blend modes, and clipping masks.
 */
export function buildInochi2DManifest(bundle: AvatarBundle): Record<string, unknown> {
  const sorted = [...bundle.layers].filter((l) => l.renderMode !== 'live-only').sort((a, b) => a.zOrder - b.zOrder);
  const blendMap: Record<string, string> = {
    normal: 'Normal',
    multiply: 'Multiply',
    additive: 'LinearDodge',
    screen: 'Screen',
  };

  return {
    format: 'inochi2d-puppet-manifest/v1',
    meta: {
      name: bundle.name,
      author: 'Lancheng Live2D Studio',
      license: 'Original OC — User Controlled',
      canvasSize: [bundle.width, bundle.height],
      layerCount: sorted.length,
    },
    puppet: {
      type: 'Node',
      name: bundle.id,
      enabled: true,
      children: sorted.map((l, idx) => ({
        uuid: idx + 1,
        name: l.id,
        displayName: l.name,
        type: 'Part',
        group: l.psdGroup,
        zsort: -l.zOrder,
        blend_mode: blendMap[l.blendMode ?? 'normal'] ?? 'Normal',
        mask_mode: l.clipTo ? 'Mask' : 'None',
        masks: l.clipTo ? [{ source: l.clipTo, mode: 'Mask' }] : [],
        pivot: [
          Math.round((l.pivot[0] - 0.5) * bundle.width),
          Math.round((l.pivot[1] - 0.5) * bundle.height),
        ],
        physicsChainId: l.physicsChainId ?? null,
      })),
    },
    params: [
      { name: 'Head:: Yaw-Pitch', axis: '2D', min: [-1, -1], max: [1, 1] },
      { name: 'Head:: Roll', axis: '1D', min: [-1], max: [1] },
      { name: 'Eye:: Left:: Blink', axis: '1D', min: [0], max: [1] },
      { name: 'Eye:: Right:: Blink', axis: '1D', min: [0], max: [1] },
      { name: 'Mouth:: Open', axis: '1D', min: [0], max: [1] },
      { name: 'Mouth:: Form', axis: '1D', min: [-1], max: [1] },
    ],
  };
}
