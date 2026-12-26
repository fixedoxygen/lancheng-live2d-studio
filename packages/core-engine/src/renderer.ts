/// <reference types="@webgpu/types" />
import type {
  ActiveBackend,
  ArtStyleId,
  AvatarBundle,
  AvatarLayerSpec,
  AvatarParams,
  BackendPreference,
  RelightPresetId,
  RendererStats,
} from './types.ts';
import type { PhysicsWorld } from './physics.ts';
import { createAdaptiveLayerMesh, updateLayerMesh, type LayerMeshGeometry } from './deformer.ts';
import { createRigFrame } from './kinematics.ts';
import { buildExpressionOverlayLayers } from './expressions.ts';

const ART_STYLE_INDEX: Record<ArtStyleId, number> = {
  clear: 0,
  cel: 1,
  acrylic: 2,
  goldleaf: 3,
  halftone: 4,
  holographic: 5,
  watercolor: 6,
};

const RELIGHT_INDEX: Record<RelightPresetId, number> = {
  albedo: 0,
  twilight: 1,
  candle: 2,
  moonlight: 3,
};

const VERTEX_SHADER_GL = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosDepth;
layout(location = 1) in vec2 aUv;
layout(location = 2) in vec2 aNormXY;

out vec2 vUv;
out vec2 vNormXY;
out float vDepth;
out vec2 vScreenPos;

void main() {
  vUv = aUv;
  vNormXY = aNormXY;
  vDepth = aPosDepth.z;
  vScreenPos = aPosDepth.xy;
  gl_Position = vec4(aPosDepth.xy, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_GL = `#version 300 es
precision highp float;

in vec2 vUv;
in vec2 vNormXY;
in float vDepth;
in vec2 vScreenPos;

uniform sampler2D uTex;
uniform sampler2D uNormalTex;
uniform int uHasNormalTex;
uniform int uArtStyle;
uniform int uRelightPreset;
uniform int uWhiteClay;
uniform int uStencilWriteOnly;
uniform float uAlpha;
uniform float uMetalness;
uniform float uIsHair;
uniform float uIsIris;
uniform float uIsMultiply;
uniform vec3 uLightDir;
uniform float uTime;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec4 tex = texture(uTex, vUv);
  float lum = dot(tex.rgb, vec3(0.299, 0.587, 0.114));
  float dLumX = dFdx(lum);
  float dLumY = dFdy(lum);
  float edgeGrad = clamp(length(vec2(dLumX, dLumY)) * 8.0, 0.0, 1.0);
  if (tex.a < 0.02) discard;

  if (uStencilWriteOnly == 1) {
    fragColor = vec4(tex.rgb, tex.a * uAlpha);
    return;
  }

  vec3 norm = vec3(vNormXY * 1.25, sqrt(max(0.04, 1.0 - dot(vNormXY, vNormXY))));
  if (uHasNormalTex == 1) {
    vec3 tn = texture(uNormalTex, vUv).xyz * 2.0 - 1.0;
    norm = normalize(mix(norm, tn, 0.72));
  } else {
    norm = normalize(norm);
  }
  vec3 litNorm = normalize(norm + vec3(-dLumX * 4.5, dLumY * 4.5, 0.0));

  vec3 lDir = normalize(uLightDir);
  float ndl = dot(litNorm, lDir);
  float halfLambert = clamp(ndl * 0.55 + 0.45, 0.0, 1.0);
  float rim = pow(clamp(1.0 - norm.z, 0.0, 1.0), 1.45);

  vec3 baseRgb = tex.rgb;

  // White clay inspection mode with luminance relief + AO shadows
  if (uWhiteClay == 1) {
    vec3 clayNorm = normalize(norm + vec3(-dLumX * 7.5, dLumY * 7.5, 0.0));
    float clayNdl = dot(clayNorm, lDir) * 0.5 + 0.5;
    float creaseAO = mix(0.36, 1.0, smoothstep(0.08, 0.72, lum));
    float clayShade = mix(0.52, 1.04, clayNdl) * creaseAO + rim * 0.18;
    vec3 clayColor = vec3(0.92, 0.91, 0.89) * clayShade;
    float crispA = smoothstep(0.18, 0.62, tex.a) * uAlpha;
    fragColor = vec4(clamp(clayColor, 0.0, 1.0), crispA);
    return;
  }

  vec3 color = baseRgb;

  // Art Style Shaders (clear visual differentiation)
  if (uArtStyle == 1) {
    // Cel-shaded anime quantization + crisp cool shadow & rim
    float celBand = floor(halfLambert * 3.0 + 0.25) / 3.0;
    vec3 shadowTint = mix(vec3(0.72, 0.76, 0.94), vec3(1.08, 1.06, 1.02), celBand);
    color = floor(baseRgb * 6.0 + 0.3) / 6.0 * shadowTint;
    color += vec3(0.95, 0.98, 1.0) * step(0.45, rim) * 0.22;
  } else if (uArtStyle == 2) {
    // Acrylic impasto canvas weave & palette-knife brush strokes
    float brush = sin(vUv.x * 110.0 + vUv.y * 38.0) * 0.08 + cos(vUv.y * 135.0 - vUv.x * 24.0) * 0.07;
    vec3 satBoost = mix(vec3(lum), baseRgb, 1.24);
    color = satBoost * (0.94 + brush + edgeGrad * 0.18);
  } else if (uArtStyle == 3) {
    // Mineral pigment + Gold-leaf Seigaiha & metallic contour flecks
    float ring = sin(length(fract(vScreenPos * 6.5) - 0.5) * 28.0);
    float goldMask = clamp(edgeGrad * 0.75 + rim * 0.85 + max(0.0, ring) * 0.28, 0.0, 1.0);
    vec3 mineral = mix(baseRgb, baseRgb * vec3(1.08, 0.96, 0.84), 0.55);
    color = mix(mineral, vec3(0.98, 0.78, 0.28), goldMask * 0.62);
  } else if (uArtStyle == 4) {
    // Manga Ink + bold Halftone screen dots
    vec3 ink = mix(vec3(lum), baseRgb, 0.16);
    float contrast = smoothstep(0.18, 0.88, lum);
    vec2 grid = fract(vScreenPos * 32.0) - 0.5;
    float dotDist = length(grid);
    float dotMask = step(dotDist, (1.0 - contrast * 0.85) * 0.48);
    color = mix(vec3(0.96, 0.95, 0.92), vec3(0.14, 0.16, 0.24), dotMask * 0.78) * mix(0.65, 1.05, contrast);
    color = mix(ink * 0.92, color, 0.72);
  } else if (uArtStyle == 5) {
    // Holographic prismatic iridescence
    float phase = vScreenPos.x * 4.5 + vScreenPos.y * 3.2 + uTime * 1.4 + vDepth * 3.0;
    vec3 irid = 0.5 + 0.5 * cos(phase + vec3(0.0, 2.09, 4.18));
    float sweep = 0.5 + 0.5 * sin(vScreenPos.x * 9.0 - vScreenPos.y * 6.0 - uTime * 2.1);
    color = mix(baseRgb, irid, 0.34 + sweep * 0.18 + rim * 0.25);
  } else if (uArtStyle == 6) {
    // Watercolor paper grain + pastel wash + wet pigment edge pooling
    float grain = (hash21(floor(vScreenPos * 190.0)) - 0.5) * 0.12;
    vec3 wash = mix(vec3(lum), baseRgb, 0.82) * 1.06 + grain;
    color = mix(wash, baseRgb * vec3(0.68, 0.64, 0.74), edgeGrad * 0.52);
  }

  // PBR-style Relighting presets
  if (uRelightPreset == 1) {
    // Twilight (Golden hour sunset directional + cool violet shadow)
    vec3 warm = vec3(1.32, 0.92, 0.66);
    vec3 cool = vec3(0.52, 0.58, 0.86);
    color *= mix(cool, warm, halfLambert);
    color += vec3(1.0, 0.66, 0.32) * (rim * 0.36 + edgeGrad * 0.12);
  } else if (uRelightPreset == 2) {
    // Candlelight
    float flicker = 0.94 + 0.06 * sin(uTime * 9.0);
    vec3 candle = vec3(1.42, 0.76, 0.34) * flicker;
    color *= mix(vec3(0.28, 0.20, 0.32), candle, pow(halfLambert, 1.15));
    color += vec3(1.0, 0.54, 0.16) * rim * 0.42 * flicker;
  } else if (uRelightPreset == 3) {
    // Moonlight lantern
    color *= mix(vec3(0.32, 0.42, 0.70), vec3(0.84, 1.02, 1.32), halfLambert);
    color += vec3(0.50, 0.84, 1.0) * (rim * 0.40 + edgeGrad * 0.1);
  } else if (uArtStyle == 0) {
    // Crisp 1:1 original artwork fidelity (zero cylindrical toilet-paper shading gradient!)
    color = baseRgb;
  }

  // Subtle Kajiya-Kay silky anisotropic hair luster (delicate sheen in clear mode, stronger in studio relighting)
  if (uIsHair > 0.5 && uArtStyle == 0) {
    float strandBand = smoothstep(0.34, 0.72, lum) * (1.0 - smoothstep(0.86, 0.98, lum) * 0.65);
    float fresnelRim = pow(clamp(1.0 - norm.z, 0.0, 1.0), 1.35);
    vec3 hairTan = normalize(vec3(norm.x * 0.55 + 0.08, 0.94, norm.z * 0.18));
    vec3 halfV = normalize(lDir + vec3(0.0, 0.0, 1.0));
    float tDotH = dot(hairTan, halfV);
    float sinTH = sqrt(max(0.0, 1.0 - tDotH * tDotH));
    float anisoRibbon = pow(sinTH, 16.0);
    if (uRelightPreset > 0) {
      color += vec3(0.84, 0.94, 1.0) * (fresnelRim * 0.14 + anisoRibbon * 0.09) * strandBand;
    } else {
      // Gentle living silk sheen even on default clear artwork without zebra stripes or blowing out pale highlights
      color += vec3(0.82, 0.92, 1.0) * (anisoRibbon * 0.075 + fresnelRim * 0.035) * strandBand;
    }
  }

  // Crystal lower-iris internal caustic bounce glow (live2d-forge crystalEyeLight style)
  if (uIsIris > 0.5 && uArtStyle == 0) {
    float irisGlow = smoothstep(0.28, 0.76, lum) * (0.45 + 0.55 * clamp(-lDir.y + 0.6, 0.0, 1.0));
    color += vec3(0.18, 0.26, 0.34) * irisGlow * 0.22;
  }

  // Subtle metallic accent specular (prevent pale silver highlights from blowing out to pure white rectangles!)
  if (uMetalness > 0.05) {
    vec3 halfVec = normalize(lDir + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(norm, halfVec), 0.0), 32.0);
    float brightGuard = 1.0 - smoothstep(0.76, 0.96, lum) * 0.72;
    color += vec3(1.0, 0.94, 0.80) * spec * uMetalness * 0.52 * brightGuard;
  }

  if (uIsMultiply > 1.5) {
    // Screen blend (premultiplied alpha so semi-transparent layers never darken destination)
    float scrA = tex.a * uAlpha;
    fragColor = vec4(clamp(color, 0.0, 1.0) * scrA, scrA);
    return;
  }
  if (uIsMultiply > 0.5) {
    float multA = tex.a * uAlpha;
    vec3 multCol = mix(vec3(1.0), clamp(color, 0.0, 1.0), multA);
    fragColor = vec4(multCol, multA);
    return;
  }

  fragColor = vec4(clamp(color, 0.0, 1.0), tex.a * uAlpha);
}
`;

const WGSL_SHADER = `
struct Uniforms {
  artStyle: f32,
  relightPreset: f32,
  whiteClay: f32,
  alpha: f32,
  metalness: f32,
  time: f32,
  lightX: f32,
  lightY: f32,
  lightZ: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_2d<f32>;

struct VsIn {
  @location(0) posDepth: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) normXY: vec2<f32>,
};

struct VsOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) normXY: vec2<f32>,
  @location(2) depth: f32,
  @location(3) screenPos: vec2<f32>,
};

@vertex
fn vs_main(in: VsIn) -> VsOut {
  var out: VsOut;
  out.position = vec4<f32>(in.posDepth.xy, 0.0, 1.0);
  out.uv = in.uv;
  out.normXY = in.normXY;
  out.depth = in.posDepth.z;
  out.screenPos = in.posDepth.xy;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let c = textureSample(tex, samp, in.uv);
  let lum = dot(c.rgb, vec3<f32>(0.299, 0.587, 0.114));
  let dLumX = dpdx(lum);
  let dLumY = dpdy(lum);
  let edgeGrad = clamp(length(vec2<f32>(dLumX, dLumY)) * 8.0, 0.0, 1.0);
  if (c.a < 0.02) {
    discard;
  }

  let nz = sqrt(max(0.04, 1.0 - dot(in.normXY, in.normXY)));
  let norm = normalize(vec3<f32>(in.normXY * 1.25, nz));
  let litNorm = normalize(norm + vec3<f32>(-dLumX * 4.5, dLumY * 4.5, 0.0));
  let lDir = normalize(vec3<f32>(u.lightX, u.lightY, u.lightZ));
  let ndl = dot(litNorm, lDir);
  let halfLambert = clamp(ndl * 0.55 + 0.45, 0.0, 1.0);
  let rim = pow(clamp(1.0 - norm.z, 0.0, 1.0), 1.45);

  if (u.whiteClay > 0.5) {
    let clayNorm = normalize(norm + vec3<f32>(-dLumX * 7.5, dLumY * 7.5, 0.0));
    let clayNdl = dot(clayNorm, lDir) * 0.5 + 0.5;
    let creaseAO = mix(0.36, 1.0, smoothstep(0.08, 0.72, lum));
    let shade = mix(0.52, 1.04, clayNdl) * creaseAO + rim * 0.18;
    let crispA = smoothstep(0.18, 0.62, c.a) * u.alpha;
    return vec4<f32>(clamp(vec3<f32>(0.92, 0.91, 0.89) * shade, vec3<f32>(0.0), vec3<f32>(1.0)), crispA);
  }

  var color = c.rgb;
  let style = i32(u.artStyle + 0.5);
  if (style == 1) {
    let celBand = floor(halfLambert * 3.0 + 0.25) / 3.0;
    let shadowTint = mix(vec3<f32>(0.72, 0.76, 0.94), vec3<f32>(1.08, 1.06, 1.02), celBand);
    color = floor(c.rgb * 6.0 + 0.3) / 6.0 * shadowTint + vec3<f32>(0.95, 0.98, 1.0) * step(0.45, rim) * 0.22;
  } else if (style == 2) {
    let brush = sin(in.uv.x * 110.0 + in.uv.y * 38.0) * 0.08 + cos(in.uv.y * 135.0 - in.uv.x * 24.0) * 0.07;
    let satBoost = mix(vec3<f32>(lum), c.rgb, 1.24);
    color = satBoost * (0.94 + brush + edgeGrad * 0.18);
  } else if (style == 3) {
    let ring = sin(length(fract(in.screenPos * 6.5) - vec2<f32>(0.5)) * 28.0);
    let goldMask = clamp(edgeGrad * 0.75 + rim * 0.85 + max(0.0, ring) * 0.28, 0.0, 1.0);
    let mineral = mix(c.rgb, c.rgb * vec3<f32>(1.08, 0.96, 0.84), 0.55);
    color = mix(mineral, vec3<f32>(0.98, 0.78, 0.28), goldMask * 0.62);
  } else if (style == 4) {
    let ink = mix(vec3<f32>(lum), c.rgb, 0.16);
    let contrast = smoothstep(0.18, 0.88, lum);
    let grid = fract(in.screenPos * 32.0) - vec2<f32>(0.5);
    let dotDist = length(grid);
    let dotMask = step(dotDist, (1.0 - contrast * 0.85) * 0.48);
    let halftone = mix(vec3<f32>(0.96, 0.95, 0.92), vec3<f32>(0.14, 0.16, 0.24), dotMask * 0.78) * mix(0.65, 1.05, contrast);
    color = mix(ink * 0.92, halftone, 0.72);
  } else if (style == 5) {
    let phase = in.screenPos.x * 4.5 + in.screenPos.y * 3.2 + u.time * 1.4 + in.depth * 3.0;
    let irid = vec3<f32>(0.5) + vec3<f32>(0.5) * cos(vec3<f32>(phase) + vec3<f32>(0.0, 2.09, 4.18));
    let sweep = 0.5 + 0.5 * sin(in.screenPos.x * 9.0 - in.screenPos.y * 6.0 - u.time * 2.1);
    color = mix(c.rgb, irid, 0.34 + sweep * 0.18 + rim * 0.25);
  } else if (style == 6) {
    let grain = (fract(sin(dot(floor(in.screenPos * 190.0), vec2<f32>(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.12;
    let wash = mix(vec3<f32>(lum), c.rgb, 0.82) * 1.06 + grain;
    color = mix(wash, c.rgb * vec3<f32>(0.68, 0.64, 0.74), edgeGrad * 0.52);
  }

  let relight = i32(u.relightPreset + 0.5);
  if (relight == 1) {
    color *= mix(vec3<f32>(0.52, 0.58, 0.86), vec3<f32>(1.32, 0.92, 0.66), halfLambert);
    color += vec3<f32>(1.0, 0.66, 0.32) * (rim * 0.36 + edgeGrad * 0.12);
  } else if (relight == 2) {
    let flicker = 0.94 + 0.06 * sin(u.time * 9.0);
    color *= mix(vec3<f32>(0.28, 0.20, 0.32), vec3<f32>(1.42, 0.76, 0.34) * flicker, pow(halfLambert, 1.15));
    color += vec3<f32>(1.0, 0.54, 0.16) * rim * 0.42 * flicker;
  } else if (relight == 3) {
    color *= mix(vec3<f32>(0.32, 0.42, 0.70), vec3<f32>(0.84, 1.02, 1.32), halfLambert);
    color += vec3<f32>(0.50, 0.84, 1.0) * (rim * 0.40 + edgeGrad * 0.1);
  } else if (style == 0) {
    // Crisp 1:1 original artwork fidelity (zero cylindrical shading gradient)
    color = color;
  }

  // Subtle Kajiya-Kay silky anisotropic hair luster (delicate sheen in clear mode, stronger in studio relighting)
  if (u.pad0 > 0.5 && style == 0) {
    let strandBand = smoothstep(0.34, 0.72, lum) * (1.0 - smoothstep(0.86, 0.98, lum) * 0.65);
    let fresnelRim = pow(clamp(1.0 - norm.z, 0.0, 1.0), 1.35);
    let hairTan = normalize(vec3<f32>(norm.x * 0.55 + 0.08, 0.94, norm.z * 0.18));
    let halfV = normalize(lDir + vec3<f32>(0.0, 0.0, 1.0));
    let tDotH = dot(hairTan, halfV);
    let sinTH = sqrt(max(0.0, 1.0 - tDotH * tDotH));
    let anisoRibbon = pow(sinTH, 16.0);
    if (relight > 0) {
      color += vec3<f32>(0.84, 0.94, 1.0) * (fresnelRim * 0.14 + anisoRibbon * 0.09) * strandBand;
    } else {
      color += vec3<f32>(0.82, 0.92, 1.0) * (anisoRibbon * 0.075 + fresnelRim * 0.035) * strandBand;
    }
  }

  // Crystal lower-iris internal caustic bounce glow
  if (u.pad1 > 0.5 && style == 0) {
    let irisGlow = smoothstep(0.28, 0.76, lum) * (0.45 + 0.55 * clamp(-lDir.y + 0.6, 0.0, 1.0));
    color += vec3<f32>(0.18, 0.26, 0.34) * irisGlow * 0.22;
  }

  if (u.metalness > 0.05) {
    let halfVec = normalize(lDir + vec3<f32>(0.0, 0.0, 1.0));
    let spec = pow(max(dot(norm, halfVec), 0.0), 32.0);
    let brightGuard = 1.0 - smoothstep(0.76, 0.96, lum) * 0.72;
    color += vec3<f32>(1.0, 0.94, 0.80) * spec * u.metalness * 0.52 * brightGuard;
  }

  if (u.pad2 > 1.5) {
    let scrA = c.a * u.alpha;
    return vec4<f32>(clamp(color, vec3<f32>(0.0), vec3<f32>(1.0)) * scrA, scrA);
  }
  if (u.pad2 > 0.5) {
    let multA = c.a * u.alpha;
    let multCol = mix(vec3<f32>(1.0), clamp(color, vec3<f32>(0.0), vec3<f32>(1.0)), multA);
    return vec4<f32>(multCol, multA);
  }

  return vec4<f32>(clamp(color, vec3<f32>(0.0), vec3<f32>(1.0)), c.a * u.alpha);
}
`;

interface LayerRuntimeDrawState {
  layer: AvatarLayerSpec;
  mesh: LayerMeshGeometry;
  opacity: number;
  stencilRole:
    | 'none'
    | 'write-l'
    | 'write-r'
    | 'write-mouth'
    | 'write-torso'
    | 'clip-l'
    | 'clip-r'
    | 'clip-mouth'
    | 'clip-torso';
}

export function computeDynamicZOrder(
  layer: Pick<AvatarLayerSpec, 'id' | 'role' | 'zOrder'>,
  headX: number,
  spinCos: number
): number {
  const base = layer.zOrder;
  if (spinCos < 0) {
    if (layer.role === 'hair_back') return base + 120;
    if (layer.role === 'hair_back_wing_l' || layer.role === 'hair_back_wing_r') return base + 121;
    if (layer.role === 'hair_crown') return base + 122;
    if (layer.role === 'ahoge') return base + 123;
    return base;
  }
  // Smooth 3/4 dynamic side-hair & accessory draw-order flip on head turns (preserves stencil pairs!)
  if (Math.abs(headX) > 0.25) {
    const turnDir = headX > 0 ? 1 : -1;
    const isLeftSide =
      layer.role === 'side_hair_l' ||
      layer.role === 'hair_back_wing_l' ||
      layer.id === 'ai_chest_shadow_l' ||
      layer.id === 'ai_acc_star_l';
    const isRightSide =
      layer.role === 'side_hair_r' ||
      layer.role === 'hair_back_wing_r' ||
      layer.id === 'ai_chest_shadow_r' ||
      layer.id === 'ai_acc_star_r';
    if (isLeftSide) return base + turnDir * 2.5;
    if (isRightSide) return base - turnDir * 2.5;
  }
  return base;
}

function spinFrontFade(spinCos: number, startVis: number, endHide: number): number {
  const t = Math.max(0, Math.min(1, (spinCos - endHide) / Math.max(1e-4, startVis - endHide)));
  return t * t * (3 - 2 * t);
}

function computeLayerOpacity(layer: AvatarLayerSpec, params: AvatarParams, spinCos = 1): number {
  if (layer.id.startsWith('bs_')) {
    if (params.singleLayerSoloId || params.explodeAmount > 0.01 || params.layerSolo !== 'all' || spinCos < 0.15) {
      return 0;
    }
    const ex = params.expressions;
    if (!ex) return 0;
    const eyeMin = Math.min(params.eyeOpenL, params.eyeOpenR);
    const eyeFade = eyeMin <= 0.14 ? 0 : Math.min(1, (eyeMin - 0.14) / 0.16);
    const front = spinCos < 0.22 ? spinFrontFade(spinCos, 0.22, 0.06) : 1;
    if (layer.id === 'bs_star_eyes') return (ex.starEyes ?? 0) * eyeFade * front;
    if (layer.id === 'bs_heart_eyes') return (ex.heartEyes ?? 0) * eyeFade * front;
    if (layer.id === 'bs_heavy_blush') return (ex.heavyBlush ?? 0) * front;
    if (layer.id === 'bs_sweat_drop') return (ex.sweatDrop ?? 0) * front;
    if (layer.id === 'bs_gloom_shadow') return (ex.gloomShadow ?? 0) * front;
    return 0;
  }
  if (params.singleLayerSoloId) {
    return layer.id === params.singleLayerSoloId ? 1 : 0;
  }
  const isExplodeOrSolo = params.explodeAmount > 0.01 || params.layerSolo !== 'all';
  if (layer.renderMode === 'live-only' && isExplodeOrSolo) {
    return 0;
  }
  if (layer.renderMode === 'explode-only' && !isExplodeOrSolo) {
    return 0;
  }
  if (params.layerSolo !== 'all' && layer.groupCategory !== params.layerSolo) {
    return 0;
  }

  // Smooth front/back swap visibility during 360-deg pirouette spin (no front eyes showing on back view!)
  if (spinCos < 0.22) {
    if (
      layer.role.startsWith('eye_') ||
      layer.role.startsWith('brow_') ||
      layer.role.startsWith('mouth_') ||
      layer.role === 'face_blush' ||
      layer.role === 'face_nose' ||
      layer.role === 'face_forehead_shadow' ||
      layer.role === 'accessory'
    ) {
      const f = spinFrontFade(spinCos, 0.18, 0.01);
      if (f <= 0.005) return 0;
      return f * computeBaseLayerOpacity(layer, params);
    }
    if (
      layer.role === 'bangs' ||
      layer.role === 'hair_crown' ||
      layer.role === 'head_base' ||
      layer.role === 'side_hair_l' ||
      layer.role === 'side_hair_r'
    ) {
      const f = spinFrontFade(spinCos, 0.12, -0.06);
      if (f <= 0.005) return 0;
      return f * computeBaseLayerOpacity(layer, params);
    }
  }
  return computeBaseLayerOpacity(layer, params);
}

function computeBaseLayerOpacity(layer: AvatarLayerSpec, params: AvatarParams): number {
  if (params.singleLayerSoloId) {
    return layer.id === params.singleLayerSoloId ? 1 : 0;
  }
  // When soloing Face group, show closed mouth/open teeth smoothly if user tests mouth, keep all structural face layers clear
  // Clean handoff between open eye lash/socket and closed smiling lid (zero double-eyelash overlap ghosting!)
  if (layer.role === 'eye_lid_closed_l') {
    return params.eyeOpenL <= 0.14 ? 1 : params.eyeOpenL < 0.24 ? (0.24 - params.eyeOpenL) / 0.10 : 0;
  }
  if (layer.role === 'eye_lid_closed_r') {
    return params.eyeOpenR <= 0.14 ? 1 : params.eyeOpenR < 0.24 ? (0.24 - params.eyeOpenR) / 0.10 : 0;
  }
  if (layer.role === 'eye_lash_l') {
    return params.eyeOpenL <= 0.18 ? 0 : Math.min(1, (params.eyeOpenL - 0.18) / 0.16);
  }
  if (layer.role === 'eye_lash_r') {
    return params.eyeOpenR <= 0.18 ? 0 : Math.min(1, (params.eyeOpenR - 0.18) / 0.16);
  }
  if (layer.role === 'eye_sclera_l' || layer.role === 'eye_iris_l' || layer.role === 'eye_pupil_l' || layer.role === 'eye_highlight_l') {
    return params.eyeOpenL <= 0.14 ? 0 : Math.min(1, (params.eyeOpenL - 0.14) / 0.16);
  }
  if (layer.role === 'eye_sclera_r' || layer.role === 'eye_iris_r' || layer.role === 'eye_pupil_r' || layer.role === 'eye_highlight_r') {
    return params.eyeOpenR <= 0.14 ? 0 : Math.min(1, (params.eyeOpenR - 0.14) / 0.16);
  }
  if (layer.role === 'face_blush') {
    return Math.min(1, 0.72 + Math.max(0, params.mouthForm - 0.25) * 0.45);
  }
  if (layer.role === 'mouth_lip') {
    return params.mouthOpen <= 0.08 ? 1 : Math.max(0, 1 - (params.mouthOpen - 0.08) / 0.14);
  }
  if (layer.role === 'mouth_cavity') {
    return params.mouthOpen > 0.06 ? Math.min(1, (params.mouthOpen - 0.06) / 0.14) : 0;
  }
  if (layer.role === 'mouth_tongue') {
    return params.mouthOpen > 0.10 ? Math.min(1, (params.mouthOpen - 0.10) / 0.18) : 0;
  }
  if (layer.role === 'mouth_teeth') {
    if (params.mouthOpen <= 0.16 || params.mouthForm <= -0.45) return 0;
    const openF = Math.min(1, (params.mouthOpen - 0.16) / 0.18);
    const formF = Math.min(1, (params.mouthForm + 0.45) / 0.5);
    return openF * formF;
  }
  return 1;
}

function computeLightVector(params: AvatarParams): [number, number, number] {
  const az = (params.lightAzimuthDeg * Math.PI) / 180;
  const el = (params.lightElevationDeg * Math.PI) / 180;
  const ce = Math.cos(el);
  return [Math.sin(az) * ce, Math.sin(el), Math.cos(az) * ce];
}

interface GlLayerGpu {
  tex: WebGLTexture;
  normalTex: WebGLTexture | null;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  wireIbo: WebGLBuffer;
  wireIndexCount: number;
}

interface WgpuLayerGpu {
  tex: GPUTexture;
  view: GPUTextureView;
  vbo: GPUBuffer;
  ibo: GPUBuffer;
  wireIbo: GPUBuffer;
  wireIndexCount: number;
  uniformBuf: GPUBuffer;
  bindGroup: GPUBindGroup;
  overUniformBuf?: GPUBuffer;
  overBindGroup?: GPUBindGroup;
}

function buildWireframeIndices(indices: Uint16Array): Uint16Array {
  const wire = new Uint16Array(indices.length * 2);
  let p = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    wire[p++] = a; wire[p++] = b;
    wire[p++] = b; wire[p++] = c;
    wire[p++] = c; wire[p++] = a;
  }
  return wire;
}

export class DualBackendRenderer {
  private canvas: HTMLCanvasElement;
  private bundle: AvatarBundle | null = null;
  private drawStates: LayerRuntimeDrawState[] = [];
  private orderedDrawStates: LayerRuntimeDrawState[] = [];
  private activeBackend: ActiveBackend = 'webgl2';

  // WebGL2 handles
  private gl: WebGL2RenderingContext | null = null;
  private glProgram: WebGLProgram | null = null;
  private glWireProgram: WebGLProgram | null = null;
  private glWireColorLoc: WebGLUniformLocation | null = null;
  private glMap = new Map<string, GlLayerGpu>();
  private glUniforms: Record<string, WebGLUniformLocation | null> = {};
  private glOffscreenFbo: WebGLFramebuffer | null = null;
  private glOffscreenTex: WebGLTexture | null = null;
  private glOffscreenRb: WebGLRenderbuffer | null = null;
  private glOffscreenW = 0;
  private glOffscreenH = 0;
  private glBlitProgram: WebGLProgram | null = null;
  private glBlitVao: WebGLVertexArrayObject | null = null;
  private glBlitTexLoc: WebGLUniformLocation | null = null;
  private glBlitAlphaLoc: WebGLUniformLocation | null = null;

  // WebGPU handles
  private gpuDevice: GPUDevice | null = null;
  private gpuCtx: GPUCanvasContext | null = null;
  private gpuFormat: GPUTextureFormat = 'bgra8unorm';
  private gpuSampler: GPUSampler | null = null;
  private gpuPipeNormal: GPURenderPipeline | null = null;
  private gpuPipeMultiply: GPURenderPipeline | null = null;
  private gpuPipeAdditive: GPURenderPipeline | null = null;
  private gpuPipeScreen: GPURenderPipeline | null = null;
  private gpuPipeWriteStencil: GPURenderPipeline | null = null;
  private gpuPipeClipStencil: GPURenderPipeline | null = null;
  private gpuPipeClipMultiply: GPURenderPipeline | null = null;
  private gpuPipeClipAdditive: GPURenderPipeline | null = null;
  private gpuPipeClipScreen: GPURenderPipeline | null = null;
  private gpuPipeWire: GPURenderPipeline | null = null;
  private gpuWireUniformBuf: GPUBuffer | null = null;
  private gpuWireBindGroup: GPUBindGroup | null = null;
  private gpuStencilTex: GPUTexture | null = null;
  private gpuStencilView: GPUTextureView | null = null;
  private gpuOffscreenTex: GPUTexture | null = null;
  private gpuOffscreenView: GPUTextureView | null = null;
  private gpuPipeBlit: GPURenderPipeline | null = null;
  private gpuBlitUniforms = new Map<string, { buf: GPUBuffer; bg: GPUBindGroup }>();
  private gpuBlitBgl: GPUBindGroupLayout | null = null;
  private gpuMap = new Map<string, WgpuLayerGpu>();

  private lastFrameTs = 0;
  private fpsSmooth = 60;
  private msSmooth = 2.0;
  private hasContextAcquired = false;
  private onCanvasChange?: (canvas: HTMLCanvasElement) => void;

  constructor(canvas: HTMLCanvasElement, onCanvasChange?: (canvas: HTMLCanvasElement) => void) {
    this.canvas = canvas;
    this.onCanvasChange = onCanvasChange;
  }

  get canvasElement(): HTMLCanvasElement {
    return this.canvas;
  }

  get backend(): ActiveBackend {
    return this.activeBackend;
  }

  private resetCanvasElement(): void {
    if (!this.hasContextAcquired || !this.canvas.parentElement) return;
    const fresh = this.canvas.cloneNode(false) as HTMLCanvasElement;
    fresh.width = this.canvas.width;
    fresh.height = this.canvas.height;
    this.canvas.replaceWith(fresh);
    this.canvas = fresh;
    this.onCanvasChange?.(fresh);
  }

  async init(preference: BackendPreference = 'auto'): Promise<ActiveBackend> {
    this.disposeBackend();
    this.resetCanvasElement();

    if (preference !== 'webgl2' && typeof navigator !== 'undefined' && navigator.gpu) {
      const ok = await this.tryInitWebGPU();
      if (ok) {
        this.hasContextAcquired = true;
        this.activeBackend = 'webgpu';
        if (this.bundle) this.uploadBundleTextures();
        return 'webgpu';
      }
      this.resetCanvasElement();
    }

    this.initWebGL2();
    this.hasContextAcquired = true;
    this.activeBackend = 'webgl2';
    if (this.bundle) this.uploadBundleTextures();
    return 'webgl2';
  }

  private async tryInitWebGPU(): Promise<boolean> {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return false;
      const device = await adapter.requestDevice();
      const ctx = this.canvas.getContext('webgpu');
      this.hasContextAcquired = true;
      if (!ctx) return false;

      const format = navigator.gpu.getPreferredCanvasFormat();
      ctx.configure({
        device,
        format,
        alphaMode: 'premultiplied',
      });

      const module = device.createShaderModule({ code: WGSL_SHADER });
      const bgl = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

      const vertexLayout: GPUVertexBufferLayout = {
        arrayStride: 28,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x2' },
          { shaderLocation: 2, offset: 20, format: 'float32x2' },
        ],
      };

      const blendState: GPUBlendState = {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      };

      const multiplyBlendState: GPUBlendState = {
        color: { srcFactor: 'dst', dstFactor: 'zero', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      };

      const additiveBlendState: GPUBlendState = {
        color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      };

      const screenBlendState: GPUBlendState = {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      };

      const makePipe = (
        stencilFront: GPUStencilFaceState,
        writeMask = 0xff,
        topology: GPUPrimitiveTopology = 'triangle-list',
        customBlend: GPUBlendState = blendState,
        fragEntry = 'fs_main'
      ): GPURenderPipeline =>
        device.createRenderPipeline({
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main', buffers: [vertexLayout] },
          fragment: {
            module,
            entryPoint: fragEntry,
            targets: [{ format, blend: customBlend }],
          },
          primitive: { topology, cullMode: 'none' },
          depthStencil: {
            format: 'depth24plus-stencil8',
            depthWriteEnabled: false,
            depthCompare: 'always',
            stencilFront,
            stencilBack: stencilFront,
            stencilReadMask: 0xff,
            stencilWriteMask: writeMask,
          },
        });

      const wireShader = device.createShaderModule({
        code: `
          @vertex fn vs_w(@location(0) posDepth: vec3<f32>) -> @builtin(position) vec4<f32> {
            return vec4<f32>(posDepth.xy, 0.0, 1.0);
          }
          @fragment fn fs_w() -> @location(0) vec4<f32> {
            return vec4<f32>(0.36, 0.78, 0.96, 0.42);
          }
        `,
      });
      this.gpuPipeWire = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: wireShader, entryPoint: 'vs_w', buffers: [vertexLayout] },
        fragment: {
          module: wireShader,
          entryPoint: 'fs_w',
          targets: [{ format, blend: blendState }],
        },
        primitive: { topology: 'line-list' },
        depthStencil: {
          format: 'depth24plus-stencil8',
          depthWriteEnabled: false,
          depthCompare: 'always',
          stencilFront: { compare: 'always', passOp: 'keep' },
          stencilBack: { compare: 'always', passOp: 'keep' },
          stencilReadMask: 0,
          stencilWriteMask: 0,
        },
      });

      this.gpuPipeNormal = makePipe({ compare: 'always', passOp: 'keep' }, 0x00);
      this.gpuPipeMultiply = makePipe({ compare: 'always', passOp: 'keep' }, 0x00, 'triangle-list', multiplyBlendState);
      this.gpuPipeAdditive = makePipe({ compare: 'always', passOp: 'keep' }, 0x00, 'triangle-list', additiveBlendState);
      this.gpuPipeScreen = makePipe({ compare: 'always', passOp: 'keep' }, 0x00, 'triangle-list', screenBlendState);
      this.gpuPipeWriteStencil = makePipe({ compare: 'always', passOp: 'replace' }, 0xff);
      this.gpuPipeClipStencil = makePipe({ compare: 'equal', passOp: 'keep' }, 0x00);
      this.gpuPipeClipMultiply = makePipe({ compare: 'equal', passOp: 'keep' }, 0x00, 'triangle-list', multiplyBlendState);
      this.gpuPipeClipAdditive = makePipe({ compare: 'equal', passOp: 'keep' }, 0x00, 'triangle-list', additiveBlendState);
      this.gpuPipeClipScreen = makePipe({ compare: 'equal', passOp: 'keep' }, 0x00, 'triangle-list', screenBlendState);

      this.gpuSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const blitShader = device.createShaderModule({
        code: `
          struct BlitU { alpha: f32, pad0: f32, pad1: f32, pad2: f32 };
          @group(0) @binding(0) var<uniform> u: BlitU;
          @group(0) @binding(1) var samp: sampler;
          @group(0) @binding(2) var tex: texture_2d<f32>;
          struct Out { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
          @vertex fn vs_b(@builtin(vertex_index) idx: u32) -> Out {
            var pos = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            var uv = array<vec2<f32>, 3>(vec2(0.0, 1.0), vec2(2.0, 1.0), vec2(0.0, -1.0));
            var o: Out; o.pos = vec4(pos[idx], 0.0, 1.0); o.uv = uv[idx]; return o;
          }
          @fragment fn fs_b(in: Out) -> @location(0) vec4<f32> {
            let c = textureSample(tex, samp, in.uv);
            return vec4(c.rgb * u.alpha, c.a * u.alpha);
          }
        `,
      });
      this.gpuBlitBgl = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        ],
      });
      this.gpuPipeBlit = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.gpuBlitBgl] }),
        vertex: { module: blitShader, entryPoint: 'vs_b' },
        fragment: {
          module: blitShader,
          entryPoint: 'fs_b',
          targets: [{
            format,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          }],
        },
        primitive: { topology: 'triangle-list' },
      });
      this.gpuDevice = device;
      this.gpuCtx = ctx;
      this.gpuFormat = format;
      this.ensureWebGPUStencil();
      return true;
    } catch {
      return false;
    }
  }

  private ensureWebGPUStencil(): void {
    if (!this.gpuDevice) return;
    const w = Math.max(1, this.canvas.width);
    const h = Math.max(1, this.canvas.height);
    if (this.gpuStencilTex && this.gpuStencilTex.width === w && this.gpuStencilTex.height === h) {
      return;
    }
    this.gpuStencilTex?.destroy();
    this.gpuStencilTex = this.gpuDevice.createTexture({
      size: [w, h, 1],
      format: 'depth24plus-stencil8',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.gpuStencilView = this.gpuStencilTex.createView();

    this.gpuOffscreenTex?.destroy();
    this.gpuOffscreenTex = this.gpuDevice.createTexture({
      size: [w, h, 1],
      format: this.gpuFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.gpuOffscreenView = this.gpuOffscreenTex.createView();
    for (const entry of this.gpuBlitUniforms.values()) entry.buf.destroy();
    this.gpuBlitUniforms.clear();
  }

  private ensureWebGLOffscreen(): void {
    const gl = this.gl;
    if (!gl) return;
    const w = Math.max(1, this.canvas.width);
    const h = Math.max(1, this.canvas.height);
    if (this.glOffscreenFbo && this.glOffscreenW === w && this.glOffscreenH === h) return;
    if (this.glOffscreenTex) gl.deleteTexture(this.glOffscreenTex);
    if (this.glOffscreenRb) gl.deleteRenderbuffer(this.glOffscreenRb);
    if (this.glOffscreenFbo) gl.deleteFramebuffer(this.glOffscreenFbo);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const rb = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, rb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.glOffscreenTex = tex;
    this.glOffscreenRb = rb;
    this.glOffscreenFbo = fbo;
    this.glOffscreenW = w;
    this.glOffscreenH = h;
  }

  private initWebGL2(): void {
    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      throw new Error('WebGL2 is unavailable in this browser.');
    }

    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(s) || 'Shader compile failed');
      }
      return s;
    };

    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_GL);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_GL);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || 'Program link failed');
    }

    this.gl = gl;
    this.glProgram = prog;
    const wireVs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_GL);
    const wireFs = compile(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      uniform vec4 uWireColor;
      out vec4 fragColor;
      void main() { fragColor = uWireColor; }
    `);
    const wireProg = gl.createProgram()!;
    gl.attachShader(wireProg, wireVs);
    gl.attachShader(wireProg, wireFs);
    gl.linkProgram(wireProg);
    gl.deleteShader(wireVs);
    gl.deleteShader(wireFs);
    this.glWireProgram = wireProg;
    this.glWireColorLoc = gl.getUniformLocation(wireProg, 'uWireColor');

    const blitVs = compile(gl.VERTEX_SHADER, `#version 300 es
      out vec2 vUv;
      void main() {
        vec2 pos = gl_VertexID == 0 ? vec2(-1.0, -1.0) : gl_VertexID == 1 ? vec2(3.0, -1.0) : vec2(-1.0, 3.0);
        vUv = pos * 0.5 + 0.5;
        gl_Position = vec4(pos, 0.0, 1.0);
      }
    `);
    const blitFs = compile(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uBlitTex;
      uniform float uBlitAlpha;
      out vec4 fragColor;
      void main() {
        vec4 c = texture(uBlitTex, vUv);
        fragColor = vec4(c.rgb * uBlitAlpha, c.a * uBlitAlpha);
      }
    `);
    const blitProg = gl.createProgram()!;
    gl.attachShader(blitProg, blitVs);
    gl.attachShader(blitProg, blitFs);
    gl.linkProgram(blitProg);
    gl.deleteShader(blitVs);
    gl.deleteShader(blitFs);
    this.glBlitProgram = blitProg;
    this.glBlitVao = gl.createVertexArray();
    this.glBlitTexLoc = gl.getUniformLocation(blitProg, 'uBlitTex');
    this.glBlitAlphaLoc = gl.getUniformLocation(blitProg, 'uBlitAlpha');
    this.glUniforms = {
      uTex: gl.getUniformLocation(prog, 'uTex'),
      uNormalTex: gl.getUniformLocation(prog, 'uNormalTex'),
      uHasNormalTex: gl.getUniformLocation(prog, 'uHasNormalTex'),
      uArtStyle: gl.getUniformLocation(prog, 'uArtStyle'),
      uRelightPreset: gl.getUniformLocation(prog, 'uRelightPreset'),
      uWhiteClay: gl.getUniformLocation(prog, 'uWhiteClay'),
      uStencilWriteOnly: gl.getUniformLocation(prog, 'uStencilWriteOnly'),
      uAlpha: gl.getUniformLocation(prog, 'uAlpha'),
      uMetalness: gl.getUniformLocation(prog, 'uMetalness'),
      uIsHair: gl.getUniformLocation(prog, 'uIsHair'),
      uIsIris: gl.getUniformLocation(prog, 'uIsIris'),
      uIsMultiply: gl.getUniformLocation(prog, 'uIsMultiply'),
      uLightDir: gl.getUniformLocation(prog, 'uLightDir'),
      uTime: gl.getUniformLocation(prog, 'uTime'),
    };
  }

  loadBundle(bundle: AvatarBundle): void {
    this.bundle = bundle;
    const exprLayers = buildExpressionOverlayLayers(bundle);
    const sorted = [...bundle.layers, ...exprLayers].sort((a, b) => a.zOrder - b.zOrder);
    const roleById = new Map(sorted.map((l) => [l.id, l.role]));
    this.drawStates = sorted.map((layer) => {
      let stencilRole: LayerRuntimeDrawState['stencilRole'] = 'none';
      const clipTargetRole = layer.clipTo ? roleById.get(layer.clipTo) ?? layer.clipTo : undefined;
      if (!layer.id.startsWith('bs_')) {
        if (layer.role === 'eye_sclera_l') stencilRole = 'write-l';
        else if (layer.role === 'eye_sclera_r') stencilRole = 'write-r';
        else if (layer.role === 'mouth_cavity') stencilRole = 'write-mouth';
        else if (layer.id === 'ai_torso') stencilRole = 'write-torso';
        else if (clipTargetRole === 'eye_sclera_l') stencilRole = 'clip-l';
        else if (clipTargetRole === 'eye_sclera_r') stencilRole = 'clip-r';
        else if (clipTargetRole === 'mouth_cavity') stencilRole = 'clip-mouth';
        else if (layer.clipTo === 'ai_torso') stencilRole = 'clip-torso';
      }

      return {
        layer,
        mesh: createAdaptiveLayerMesh(
          layer.meshGrid[0],
          layer.meshGrid[1],
          layer.rgba,
          bundle.width,
          bundle.height,
          1,
          4
        ),
        opacity: 1,
        stencilRole,
      };
    });

    this.uploadBundleTextures();
  }

  private uploadBundleTextures(): void {
    this.clearGpuTextures();
    if (!this.bundle) return;
    if (this.activeBackend === 'webgpu' && this.gpuDevice) {
      this.uploadWebGPUTextures();
    } else if (this.gl) {
      this.uploadWebGLTextures();
    }
  }

  private uploadWebGLTextures(): void {
    const gl = this.gl!;
    const { width, height } = this.bundle!;

    const anisoExt =
      gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') ||
      gl.getExtension('MOZ_EXT_texture_filter_anisotropic');
    const maxAniso = anisoExt ? Math.min(8, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) : 1;

    for (const ds of this.drawStates) {
      const { layer, mesh } = ds;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (anisoExt && maxAniso > 1) {
        gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, layer.rgba);
      gl.generateMipmap(gl.TEXTURE_2D);

      let normalTex: WebGLTexture | null = null;
      if (layer.normalRgba) {
        normalTex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, normalTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          width,
          height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          layer.normalRgba
        );
      }

      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);

      const vbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices.byteLength, gl.DYNAMIC_DRAW);

      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 28, 12);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 28, 20);

      const ibo = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

      const wireIdx = buildWireframeIndices(mesh.indices);
      const wireIbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wireIdx, gl.STATIC_DRAW);

      gl.bindVertexArray(null);
      this.glMap.set(layer.id, { tex, normalTex, vao, vbo, ibo, wireIbo, wireIndexCount: wireIdx.length });
    }
  }

  private uploadWebGPUTextures(): void {
    const device = this.gpuDevice!;
    const { width, height } = this.bundle!;
    const bgl = this.gpuPipeNormal!.getBindGroupLayout(0);

    for (const ds of this.drawStates) {
      const { layer, mesh } = ds;
      const tex = device.createTexture({
        size: [width, height, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: tex },
        layer.rgba as GPUAllowSharedBufferSource,
        { bytesPerRow: width * 4, rowsPerImage: height },
        [width, height, 1]
      );
      const view = tex.createView();

      const vbo = device.createBuffer({
        size: mesh.vertices.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      const ibo = device.createBuffer({
        size: Math.ceil(mesh.indices.byteLength / 4) * 4,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      const paddedIdx = new Uint16Array(Math.ceil(mesh.indices.length / 2) * 2);
      paddedIdx.set(mesh.indices);
      device.queue.writeBuffer(ibo, 0, paddedIdx);

      const wireIdx = buildWireframeIndices(mesh.indices);
      const wireIbo = device.createBuffer({
        size: Math.ceil(wireIdx.byteLength / 4) * 4,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      const paddedWire = new Uint16Array(Math.ceil(wireIdx.length / 2) * 2);
      paddedWire.set(wireIdx);
      device.queue.writeBuffer(wireIbo, 0, paddedWire);

      const uniformBuf = device.createBuffer({
        size: 48,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const bindGroup = device.createBindGroup({
        layout: bgl,
        entries: [
          { binding: 0, resource: { buffer: uniformBuf } },
          { binding: 1, resource: this.gpuSampler! },
          { binding: 2, resource: view },
        ],
      });

      let overUniformBuf: GPUBuffer | undefined;
      let overBindGroup: GPUBindGroup | undefined;
      if (layer.role === 'brow_l' || layer.role === 'brow_r' || layer.role === 'eye_lash_l' || layer.role === 'eye_lash_r') {
        overUniformBuf = device.createBuffer({
          size: 48,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        overBindGroup = device.createBindGroup({
          layout: bgl,
          entries: [
            { binding: 0, resource: { buffer: overUniformBuf } },
            { binding: 1, resource: this.gpuSampler! },
            { binding: 2, resource: view },
          ],
        });
      }

      this.gpuMap.set(layer.id, {
        tex,
        view,
        vbo,
        ibo,
        wireIbo,
        wireIndexCount: wireIdx.length,
        uniformBuf,
        bindGroup,
        overUniformBuf,
        overBindGroup,
      });
    }
  }

  resize(cssWidth: number, cssHeight: number, dpr = window.devicePixelRatio || 1): void {
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      if (this.activeBackend === 'webgpu') {
        this.ensureWebGPUStencil();
      }
    }
  }

  render(params: AvatarParams, physics: PhysicsWorld, timeSec: number): RendererStats {
    const now = performance.now();
    const dt = this.lastFrameTs > 0 ? now - this.lastFrameTs : 16.7;
    this.lastFrameTs = now;
    if (dt > 0) {
      this.fpsSmooth = this.fpsSmooth * 0.9 + (1000 / dt) * 0.1;
    }

    const tStart = performance.now();
    const aspect = (this.canvas.width / Math.max(1, this.canvas.height)) * (this.bundle ? this.bundle.height / this.bundle.width : 1.25);

    const rigFrame = this.bundle?.rig
      ? createRigFrame(this.bundle.rig, params, physics, timeSec)
      : undefined;
    const spinCos = rigFrame?.spinCos ?? 1;
    const backFacing = spinCos < 0;

    let totalTris = 0;
    let visibleLayers = 0;
    for (const ds of this.drawStates) {
      ds.opacity = computeLayerOpacity(ds.layer, params, spinCos);
      if (ds.opacity <= 0.005) continue;
      updateLayerMesh(ds.layer, ds.mesh, params, physics, timeSec, aspect, rigFrame);
      totalTris += ds.mesh.indexCount / 3;
      visibleLayers++;
    }

    if (backFacing || Math.abs(params.headX) > 0.25) {
      this.orderedDrawStates = [...this.drawStates].sort(
        (a, b) =>
          computeDynamicZOrder(a.layer, params.headX, spinCos) -
          computeDynamicZOrder(b.layer, params.headX, spinCos)
      );
    } else {
      this.orderedDrawStates = this.drawStates;
    }

    if (this.activeBackend === 'webgpu' && this.gpuDevice && this.gpuCtx) {
      this.renderWebGPU(params, timeSec);
    } else if (this.gl) {
      this.renderWebGL2(params, timeSec);
    }

    const renderMs = performance.now() - tStart;
    this.msSmooth = this.msSmooth * 0.85 + renderMs * 0.15;

    return {
      backend: this.activeBackend,
      fps: Math.round(this.fpsSmooth),
      frameMs: Number(this.msSmooth.toFixed(2)),
      layerCount: visibleLayers,
      triangleCount: totalTris,
    };
  }

  private renderWebGL2(params: AvatarParams, timeSec: number): void {
    const gl = this.gl!;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.glProgram);

    const light = computeLightVector(params);
    gl.uniform1i(this.glUniforms.uArtStyle, ART_STYLE_INDEX[params.artStyle]);
    gl.uniform1i(this.glUniforms.uRelightPreset, RELIGHT_INDEX[params.relightPreset]);
    gl.uniform1i(this.glUniforms.uWhiteClay, params.whiteClayMode ? 1 : 0);
    gl.uniform3f(this.glUniforms.uLightDir, light[0], light[1], light[2]);
    gl.uniform1f(this.glUniforms.uTime, timeSec);
    gl.uniform1i(this.glUniforms.uStencilWriteOnly, 0);

    const drawSingleGl = (ds: LayerRuntimeDrawState, gpu: GlLayerGpu): void => {
      const bypassStencilForSingleSolo = Boolean(params.singleLayerSoloId);
      if (!bypassStencilForSingleSolo && (ds.stencilRole === 'write-l' || ds.stencilRole === 'write-r' || ds.stencilRole === 'write-mouth' || ds.stencilRole === 'write-torso')) {
        const ref = ds.stencilRole === 'write-l' ? 1 : ds.stencilRole === 'write-r' ? 2 : ds.stencilRole === 'write-mouth' ? 3 : 4;
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.ALWAYS, ref, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      } else if (!bypassStencilForSingleSolo && (ds.stencilRole === 'clip-l' || ds.stencilRole === 'clip-r' || ds.stencilRole === 'clip-mouth' || ds.stencilRole === 'clip-torso')) {
        const ref = ds.stencilRole === 'clip-l' ? 1 : ds.stencilRole === 'clip-r' ? 2 : ds.stencilRole === 'clip-mouth' ? 3 : 4;
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, ref, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      } else {
        gl.disable(gl.STENCIL_TEST);
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gpu.tex);
      gl.uniform1i(this.glUniforms.uTex, 0);

      if (gpu.normalTex) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, gpu.normalTex);
        gl.uniform1i(this.glUniforms.uNormalTex, 1);
        gl.uniform1i(this.glUniforms.uHasNormalTex, 1);
      } else {
        gl.uniform1i(this.glUniforms.uHasNormalTex, 0);
      }

      const isHairLayer =
        !ds.layer.id.startsWith('ai_chest_shadow_') &&
        !ds.layer.id.startsWith('bs_') &&
        (ds.layer.groupCategory === 'hair' ||
          ds.layer.role === 'bangs' ||
          ds.layer.role === 'hair_crown' ||
          ds.layer.role === 'ahoge' ||
          ds.layer.role === 'hair_back' ||
          ds.layer.role === 'hair_back_wing_l' ||
          ds.layer.role === 'hair_back_wing_r' ||
          ds.layer.role.startsWith('side_hair'))
          ? 1
          : 0;
      const isIrisLayer = ds.layer.role === 'eye_iris_l' || ds.layer.role === 'eye_iris_r' ? 1 : 0;
      const bm = ds.layer.blendMode ?? 'normal';
      const blendModeCode = bm === 'screen' ? 2 : bm === 'multiply' ? 1 : 0;
      if (bm === 'multiply') {
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ZERO, gl.ZERO, gl.ONE);
      } else if (bm === 'additive') {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
      } else if (bm === 'screen') {
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE);
      } else {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.uniform1f(this.glUniforms.uAlpha, ds.opacity);
      gl.uniform1f(this.glUniforms.uMetalness, ds.layer.metalness ?? 0);
      gl.uniform1f(this.glUniforms.uIsHair, isHairLayer);
      gl.uniform1f(this.glUniforms.uIsIris, isIrisLayer);
      gl.uniform1f(this.glUniforms.uIsMultiply, blendModeCode);

      gl.bindVertexArray(gpu.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.vbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, ds.mesh.vertices);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.ibo);
      gl.drawElements(gl.TRIANGLES, ds.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
    };

    const visibleGl = this.orderedDrawStates.filter((ds) => ds.opacity > 0.005 && this.glMap.has(ds.layer.id));
    let glIdx = 0;
    while (glIdx < visibleGl.length) {
      const ds = visibleGl[glIdx];
      const groupAlpha =
        params.layerSolo === 'all' && !params.singleLayerSoloId
          ? params.groupOpacity?.[ds.layer.groupCategory] ?? 1
          : 1;
      if (groupAlpha <= 0.005) {
        glIdx++;
        continue;
      }
      if (groupAlpha < 0.995 && this.glBlitProgram && this.glBlitVao) {
        const cat = ds.layer.groupCategory;
        const run: LayerRuntimeDrawState[] = [];
        while (glIdx < visibleGl.length && visibleGl[glIdx].layer.groupCategory === cat) {
          run.push(visibleGl[glIdx]);
          glIdx++;
        }
        this.ensureWebGLOffscreen();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.glOffscreenFbo);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        for (const rDs of run) drawSingleGl(rDs, this.glMap.get(rDs.layer.id)!);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.disable(gl.STENCIL_TEST);
        gl.useProgram(this.glBlitProgram);
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.glOffscreenTex);
        gl.uniform1i(this.glBlitTexLoc, 0);
        gl.uniform1f(this.glBlitAlphaLoc, groupAlpha);
        gl.bindVertexArray(this.glBlitVao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.useProgram(this.glProgram);
      } else {
        drawSingleGl(ds, this.glMap.get(ds.layer.id)!);
        glIdx++;
      }
    }

    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // Optional live CDT/grid wireframe mesh overlay (matching img2live2d 网格 mode)
    if (params.showMeshWireframe && this.glWireProgram) {
      gl.disable(gl.STENCIL_TEST);
      gl.useProgram(this.glWireProgram);
      gl.uniform4f(this.glWireColorLoc, 0.36, 0.78, 0.96, 0.42);
      for (const ds of this.drawStates) {
        if (ds.opacity <= 0.005) continue;
        const gpu = this.glMap.get(ds.layer.id);
        if (!gpu) continue;
        gl.bindVertexArray(gpu.vao);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.wireIbo);
        gl.drawElements(gl.LINES, gpu.wireIndexCount, gl.UNSIGNED_SHORT, 0);
      }
      gl.useProgram(this.glProgram);
    }

    // Translucent over-bangs brow pass (langcore bangsPassPlan style: brows faintly readable over bangs without living in hair layer!)
    if (params.layerSolo === 'all' && !params.singleLayerSoloId && !params.whiteClayMode && params.explodeAmount < 0.02) {
      gl.disable(gl.STENCIL_TEST);
      gl.uniform1i(this.glUniforms.uHasNormalTex, 0);
      gl.uniform1f(this.glUniforms.uIsHair, 0);
      gl.uniform1f(this.glUniforms.uIsIris, 0);
      gl.uniform1f(this.glUniforms.uMetalness, 0);
      for (const ds of this.drawStates) {
        const isOverBrow = ds.layer.role === 'brow_l' || ds.layer.role === 'brow_r';
        const isOverLash = ds.layer.role === 'eye_lash_l' || ds.layer.role === 'eye_lash_r';
        if (ds.opacity <= 0.005 || (!isOverBrow && !isOverLash)) continue;
        const gpu = this.glMap.get(ds.layer.id);
        if (!gpu) continue;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, gpu.tex);
        gl.uniform1i(this.glUniforms.uTex, 0);
        gl.uniform1f(this.glUniforms.uAlpha, ds.opacity * (isOverBrow ? 0.42 : 0.16));
        gl.bindVertexArray(gpu.vao);
        gl.drawElements(gl.TRIANGLES, ds.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
      }
    }

    gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(null);
  }

  private renderWebGPU(params: AvatarParams, timeSec: number): void {
    const device = this.gpuDevice!;
    const ctx = this.gpuCtx!;
    this.ensureWebGPUStencil();

    const light = computeLightVector(params);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: ctx.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.gpuStencilView!,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
        stencilClearValue: 0,
        stencilLoadOp: 'clear',
        stencilStoreOp: 'discard',
      },
    });

    const uBuf = new Float32Array(12);
    uBuf[0] = ART_STYLE_INDEX[params.artStyle];
    uBuf[1] = RELIGHT_INDEX[params.relightPreset];
    uBuf[2] = params.whiteClayMode ? 1 : 0;
    uBuf[5] = timeSec;
    uBuf[6] = light[0];
    uBuf[7] = light[1];
    uBuf[8] = light[2];

    let activePass: GPURenderPassEncoder | null = pass;
    const ensureMainPass = (): GPURenderPassEncoder => {
      if (activePass) return activePass;
      activePass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            loadOp: 'load',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: this.gpuStencilView!,
          depthLoadOp: 'load',
          depthStoreOp: 'discard',
          stencilLoadOp: 'load',
          stencilStoreOp: 'store',
        },
      });
      return activePass;
    };

    const drawSingleGpu = (p: GPURenderPassEncoder, ds: LayerRuntimeDrawState, gpu: WgpuLayerGpu): void => {
      uBuf[3] = ds.opacity;
      uBuf[4] = ds.layer.metalness ?? 0;
      uBuf[9] =
        !ds.layer.id.startsWith('ai_chest_shadow_') &&
        !ds.layer.id.startsWith('bs_') &&
        (ds.layer.groupCategory === 'hair' ||
          ds.layer.role === 'bangs' ||
          ds.layer.role === 'hair_crown' ||
          ds.layer.role === 'ahoge' ||
          ds.layer.role === 'hair_back' ||
          ds.layer.role === 'hair_back_wing_l' ||
          ds.layer.role === 'hair_back_wing_r' ||
          ds.layer.role.startsWith('side_hair'))
          ? 1
          : 0;
      uBuf[10] = ds.layer.role === 'eye_iris_l' || ds.layer.role === 'eye_iris_r' ? 1 : 0;
      const bm = ds.layer.blendMode ?? 'normal';
      uBuf[11] = bm === 'screen' ? 2 : bm === 'multiply' ? 1 : 0;
      device.queue.writeBuffer(gpu.uniformBuf, 0, uBuf as GPUAllowSharedBufferSource);
      device.queue.writeBuffer(gpu.vbo, 0, ds.mesh.vertices as GPUAllowSharedBufferSource);

      const bypassStencilForSingleSolo = Boolean(params.singleLayerSoloId);
      if (!bypassStencilForSingleSolo && (ds.stencilRole === 'write-l' || ds.stencilRole === 'write-r' || ds.stencilRole === 'write-mouth' || ds.stencilRole === 'write-torso')) {
        p.setPipeline(this.gpuPipeWriteStencil!);
        p.setStencilReference(ds.stencilRole === 'write-l' ? 1 : ds.stencilRole === 'write-r' ? 2 : ds.stencilRole === 'write-mouth' ? 3 : 4);
      } else if (!bypassStencilForSingleSolo && (ds.stencilRole === 'clip-l' || ds.stencilRole === 'clip-r' || ds.stencilRole === 'clip-mouth' || ds.stencilRole === 'clip-torso')) {
        const clipPipe =
          bm === 'multiply' && this.gpuPipeClipMultiply
            ? this.gpuPipeClipMultiply
            : bm === 'additive' && this.gpuPipeClipAdditive
              ? this.gpuPipeClipAdditive
              : bm === 'screen' && this.gpuPipeClipScreen
                ? this.gpuPipeClipScreen
                : this.gpuPipeClipStencil!;
        p.setPipeline(clipPipe);
        p.setStencilReference(ds.stencilRole === 'clip-l' ? 1 : ds.stencilRole === 'clip-r' ? 2 : ds.stencilRole === 'clip-mouth' ? 3 : 4);
      } else if (bm === 'multiply' && this.gpuPipeMultiply) {
        p.setPipeline(this.gpuPipeMultiply);
      } else if (bm === 'additive' && this.gpuPipeAdditive) {
        p.setPipeline(this.gpuPipeAdditive);
      } else if (bm === 'screen' && this.gpuPipeScreen) {
        p.setPipeline(this.gpuPipeScreen);
      } else {
        p.setPipeline(this.gpuPipeNormal!);
      }

      p.setBindGroup(0, gpu.bindGroup);
      p.setVertexBuffer(0, gpu.vbo);
      p.setIndexBuffer(gpu.ibo, 'uint16');
      p.drawIndexed(ds.mesh.indexCount);
    };

    // Group contiguous visible runs belonging to a translucent group into one Offscreen pass (Cubism 5.3 style!)
    const visibleOrdered = this.orderedDrawStates.filter((ds) => ds.opacity > 0.005 && this.gpuMap.has(ds.layer.id));
    let idxRun = 0;
    while (idxRun < visibleOrdered.length) {
      const ds = visibleOrdered[idxRun];
      const gAlpha =
        params.layerSolo === 'all' && !params.singleLayerSoloId
          ? params.groupOpacity?.[ds.layer.groupCategory] ?? 1
          : 1;
      if (gAlpha <= 0.005) {
        idxRun++;
        continue;
      }
      if (gAlpha < 0.995 && this.gpuOffscreenView && this.gpuPipeBlit && this.gpuBlitBgl && this.gpuSampler) {
        const cat = ds.layer.groupCategory;
        const run: LayerRuntimeDrawState[] = [];
        while (idxRun < visibleOrdered.length && visibleOrdered[idxRun].layer.groupCategory === cat) {
          run.push(visibleOrdered[idxRun]);
          idxRun++;
        }
        // Close main pass briefly, render contiguous group layers opaque offscreen, then blit back once at gAlpha
        activePass?.end();
        activePass = null;
        const offPass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: this.gpuOffscreenView,
              clearValue: { r: 0, g: 0, b: 0, a: 0 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
          depthStencilAttachment: {
            view: this.gpuStencilView!,
            depthLoadOp: 'load',
            depthStoreOp: 'discard',
            stencilLoadOp: 'load',
            stencilStoreOp: 'store',
          },
        });
        for (const rDs of run) {
          drawSingleGpu(offPass, rDs, this.gpuMap.get(rDs.layer.id)!);
        }
        offPass.end();

        let blitRes = this.gpuBlitUniforms.get(cat);
        if (!blitRes) {
          const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
          const bg = device.createBindGroup({
            layout: this.gpuBlitBgl,
            entries: [
              { binding: 0, resource: { buffer: buf } },
              { binding: 1, resource: this.gpuSampler },
              { binding: 2, resource: this.gpuOffscreenView },
            ],
          });
          blitRes = { buf, bg };
          this.gpuBlitUniforms.set(cat, blitRes);
        }
        device.queue.writeBuffer(blitRes.buf, 0, new Float32Array([gAlpha, 0, 0, 0]));
        const blitPass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.getCurrentTexture().createView(),
              loadOp: 'load',
              storeOp: 'store',
            },
          ],
        });
        blitPass.setPipeline(this.gpuPipeBlit);
        blitPass.setBindGroup(0, blitRes.bg);
        blitPass.draw(3);
        blitPass.end();
      } else {
        drawSingleGpu(ensureMainPass(), ds, this.gpuMap.get(ds.layer.id)!);
        idxRun++;
      }
    }

    const tailPass = ensureMainPass();

    // Translucent over-bangs brow pass cleanly after bangs
    if (params.layerSolo === 'all' && !params.singleLayerSoloId && !params.whiteClayMode && params.explodeAmount < 0.02) {
      tailPass.setPipeline(this.gpuPipeNormal!);
      for (const ds of this.drawStates) {
        const isOverBrow = ds.layer.role === 'brow_l' || ds.layer.role === 'brow_r';
        const isOverLash = ds.layer.role === 'eye_lash_l' || ds.layer.role === 'eye_lash_r';
        if (ds.opacity <= 0.005 || (!isOverBrow && !isOverLash)) continue;
        const gpu = this.gpuMap.get(ds.layer.id);
        if (!gpu?.overUniformBuf || !gpu.overBindGroup) continue;
        uBuf[3] = ds.opacity * (isOverBrow ? 0.42 : 0.16);
        uBuf[4] = 0;
        uBuf[9] = 0;
        uBuf[10] = 0;
        uBuf[11] = 0;
        device.queue.writeBuffer(gpu.overUniformBuf, 0, uBuf as GPUAllowSharedBufferSource);
        tailPass.setBindGroup(0, gpu.overBindGroup);
        tailPass.setVertexBuffer(0, gpu.vbo);
        tailPass.setIndexBuffer(gpu.ibo, 'uint16');
        tailPass.drawIndexed(ds.mesh.indexCount);
      }
    }

    if (params.showMeshWireframe && this.gpuPipeWire) {
      tailPass.setPipeline(this.gpuPipeWire);
      for (const ds of this.drawStates) {
        if (ds.opacity <= 0.005) continue;
        const gpu = this.gpuMap.get(ds.layer.id);
        if (!gpu) continue;
        tailPass.setVertexBuffer(0, gpu.vbo);
        tailPass.setIndexBuffer(gpu.wireIbo, 'uint16');
        tailPass.drawIndexed(gpu.wireIndexCount);
      }
    }

    tailPass.end();
    device.queue.submit([encoder.finish()]);
  }

  private clearGpuTextures(): void {
    if (this.gl) {
      for (const g of this.glMap.values()) {
        this.gl.deleteTexture(g.tex);
        if (g.normalTex) this.gl.deleteTexture(g.normalTex);
        this.gl.deleteVertexArray(g.vao);
        this.gl.deleteBuffer(g.vbo);
        this.gl.deleteBuffer(g.ibo);
        this.gl.deleteBuffer(g.wireIbo);
      }
      this.glMap.clear();
    }
    for (const g of this.gpuMap.values()) {
      g.tex.destroy();
      g.vbo.destroy();
      g.ibo.destroy();
      g.wireIbo.destroy();
      g.uniformBuf.destroy();
      g.overUniformBuf?.destroy();
    }
    this.gpuMap.clear();
  }

  private disposeBackend(): void {
    this.clearGpuTextures();
    if (this.gl) {
      if (this.glProgram) this.gl.deleteProgram(this.glProgram);
      if (this.glWireProgram) this.gl.deleteProgram(this.glWireProgram);
      if (this.glOffscreenTex) this.gl.deleteTexture(this.glOffscreenTex);
      if (this.glOffscreenRb) this.gl.deleteRenderbuffer(this.glOffscreenRb);
      if (this.glOffscreenFbo) this.gl.deleteFramebuffer(this.glOffscreenFbo);
      if (this.glBlitProgram) this.gl.deleteProgram(this.glBlitProgram);
      if (this.glBlitVao) this.gl.deleteVertexArray(this.glBlitVao);
    }
    this.gl = null;
    this.glProgram = null;
    this.glWireProgram = null;
    this.glOffscreenTex = null;
    this.glOffscreenRb = null;
    this.glOffscreenFbo = null;
    this.glBlitProgram = null;
    this.glBlitVao = null;
    this.gpuStencilTex?.destroy();
    this.gpuStencilTex = null;
    this.gpuStencilView = null;
    this.gpuOffscreenTex?.destroy();
    this.gpuOffscreenTex = null;
    this.gpuOffscreenView = null;
    for (const entry of this.gpuBlitUniforms.values()) entry.buf.destroy();
    this.gpuBlitUniforms.clear();
    this.gpuDevice = null;
    this.gpuCtx = null;
  }

  dispose(): void {
    this.disposeBackend();
  }
}
