# Lancheng Live2D Studio (岚澄)

<p align="center">
  <a href="README.md">简体中文</a> | <strong>English</strong>
</p>

**Compliance-first, clean-room AI-to-Live2D studio & original virtual avatar stage (Zero proprietary SDK · WebGPU/WebGL2 dual backend · Offline See-through 22-layer adapter · Grab & Pin physics · Layered PSD / Physics3 / Inochi2D export)**

Built on a **"one core engine, dual targets (Web Demo + Tauri Desktop), dual exits (built-in stage + Cubism / VTube Studio / Inochi2D open formats)"** architecture with strict license separation between source code and character assets.

<p align="center">
  <img src="docs/screenshots/demo-preview.gif" alt="Lancheng & Feilan dual-character real-time motion and Z-axis explosion preview" width="760" />
</p>

> Cinematic teaser trailer (`1920×1080 · 2.39:1 · 30fps · 40s`, no voiceover — pure character detail showcase with an original dual-theme orchestral & celesta score, ~7.3 MB): [Watch / Download `lancheng-studio-demo.mp4` from `v0.1.0` Release](https://github.com/fixedoxygen/lancheng-live2d-studio/releases/download/v0.1.0/lancheng-studio-demo.mp4) | [Live Web Demo (GitHub Pages)](https://fixedoxygen.github.io/lancheng-live2d-studio/)

| Lancheng · Refined Layers (WebGPU 120fps) | Lancheng · Grab & Pin (Waist & Sleeve Fix) | Feilan · See-through 22 Layers | Z-Axis Exploded Stack & Dual Exits |
| :---: | :---: | :---: | :---: |
| ![Lancheng stage screenshot](docs/screenshots/lancheng-stage.png) | ![Lancheng Grab & Pin screenshot](docs/screenshots/lancheng-grab-pin.png) | ![Feilan See-through screenshot](docs/screenshots/feilan-seethrough.png) | ![Feilan Z-axis exploded view and export panel](docs/screenshots/feilan-z-explode.png) |

---

## Key Features

1. **Compliance-First Clean-Room Architecture**
   - **100% MIT Source Code**: No proprietary Live2D Cubism SDK, no `.moc3` compiler, and no viral copyleft dependencies are included or distributed.
   - **Dual-License Asset Separation**: Bundled original characters **Lancheng (岚澄)** (lossless exact WebP plates) and **Feilan (绯岚)** (offline See-through 22-layer demo pack, ~1 MB) are licensed separately in [ASSET_LICENSE.md](ASSET_LICENSE.md).
   - **Zero Server Storage & Rights Gate**: Images uploaded in pure-browser mode stay strictly inside your local session. A mandatory rights/study attestation gate precedes processing; see [docs/RISK_CONTROL.md](docs/RISK_CONTROL.md).

2. **WebGPU + WebGL2 Auto-Fallback Engine (`packages/core-engine`)**
   - **4×4 Cubic Bézier FFD**, **hardware Stencil eye clipping**, **3D skull-projected head rotation**, **Perlin C² breathing micro-motion**, and a **positive-Jacobian anti-fold guard** against inverted quads.
   - **4 PBR relighting presets** (Original / Dusk / Candlelight / Moonlight Lantern) and **7 stylized shaders** (Clean / Cel / Acrylic / Mineral Gold / Halftone / Holographic / Watercolor).
   - **5 procedural Blend Shape overlays**: star eyes, heart eyes, blush, sweat drop, and gloom shadow, with automatic turn-order depth flipping.

3. **Creator Physics Sandbox & Wind Drape**
   - **Grab & Pin**: Drag hair, ahoge, or skirt directly and leave depth-adjustable pins.
   - **Windward-Pin Skirt Drape**: Locks the waistband, drapes the windward edge against the thighs without clipping, billows the leeward side, and couples whole-body lean, head tilt, and arm sway.
   - **Semantic material presets + White Clay mode + Orthographic view + Skeleton physics lines + 1:1 Reference Compare**.

4. **AI One-Click Pipeline & Offline See-through Adapter (`packages/ai-pipeline`, `local-worker`)**
   - **Lossless Whole-Portrait 2.5D Mode (Default)**: Preserves 100% of arbitrary uploaded artwork with zero punched holes, powered by local MediaPipe static landmark detection (zero CDN) plus interactive drag calibration.
   - **Filament Stripping & 14 Automated QA Gates**: Morphological `stripThinHairFilaments` and guarded skirt/cuff boundary tracing prevent stray waist lines, inner sleeve notches, and wrist-cuff slits.
   - **Three Backends**:
     1. Zero-GPU in-browser pipeline (works out of the box);
     2. Local Python GPU Worker (`local-worker/`, port `:8787`) integrating **`shitagaki-lab/see-through`** (`packages/ai-pipeline/src/seeThroughAdapter.ts`) with Apple Silicon MPS (`bfloat16`) and CUDA support;
     3. Optional BYOK Gemini multimodal + image-edit hook.

5. **Built-in Virtual Avatar Stage & Professional Export Exits (`packages/psd-exporter`)**
   - **Exit A — Direct Stage & Streaming**:
     - Optional offline **Kokoro v1.1-zh** (Apache-2.0, port `:8788`) TTS with `misaki` phoneme / WAV energy-aligned **AIUEO + M** lip-sync (falls back to system / browser speech when stopped);
     - Bundled offline **MediaPipe ARKit 52** face tracking (`apps/web/public/mediapipe/`, 31 MB zero-CDN bundle) + **One-Euro adaptive filter** + privacy mask;
     - **Transparent PNG export**, **VP9/VP8 transparent WebM recording** (drag straight into OBS), toggleable gentle BGM, and **transparent desktop pet mode**.
   - **Exit B — Pro Tooling Workflow**:
     - Pure TypeScript binary **8BPS `.psd` encoder** (PackBits RLE + Unicode layer names + blend modes + group dividers) ready for **Live2D Cubism Editor → VTube Studio** (see [docs/CUBISM_VTUBE_WORKFLOW.md](docs/CUBISM_VTUBE_WORKFLOW.md));
     - Also exports **Cubism `physics3.json`**, reference **`model3.json`**, **Inochi2D `.inx.json`**, lightweight **`.l2d.json`**, and manual **VTube Studio WebSocket bridge** (`ws://localhost:8001`).

6. **AI Agent MCP Entry (`tools/mcp-server.mjs`)**
   - Zero-dependency stdio JSON-RPC MCP server for querying local worker status, plate assets, and export specs.

---

## GitHub Pages (Pure Browser) vs Local Sidecar Workers

| Feature | GitHub Pages (Pure Browser) | With Local `:8788` / `:8787` Workers |
| :--- | :--- | :--- |
| Lancheng refined layers (WebGPU/WebGL2) | Full | Full |
| Feilan See-through 22-layer demo pack | Full (bundled ~1 MB demo) | Full |
| Grab & Pin / Wind drape / Shaders / Expressions | Full | Full |
| Upload custom art (lossless 2.5D + calibration) | Full (local, zero upload) | Full |
| Run fresh **See-through 22-layer split** on new art | Not available (requires Python/GPU) | Available (`local-worker/` `:8787`) |
| MediaPipe ARKit 52 webcam & mic lip-sync | Full (bundled 31 MB offline WASM) | Full |
| **Kokoro v1.1-zh** commercial-friendly TTS | Falls back to Web Speech API | Available (`kokoro_tts.py` `:8788`) |
| Layered PSD / `physics3` / `model3` / `.inx` / PNG / WebM | Full | Full |
| VTube Studio WebSocket bridge | Connects to local `ws://localhost:8001` | Connects to local `ws://localhost:8001` |

> Note: `apps/web/public/mediapipe/` (~31 MB) is bundled so ARKit 52 tracking runs completely offline on GitHub Pages with zero external CDN requests. `apps/web/public/samples/lumia-*` plates are stored as bit-exact lossless WebP (`maxDiff=0`, saving ~5.4 MB vs PNG).

---

## Repository Structure

```text
apps/
  web/              Web Studio frontend (Vite + TypeScript + WebGPU/WebGL2 UI)
  desktop/          Tauri v2 desktop & transparent floating pet shell
packages/
  core-engine/      Clean-room renderer, FFD, Stencil clipping, physics, kinematics, Blend Shapes
  ai-pipeline/      Perception maps, landmarking, semantic decomposition, image ops, See-through adapter, 14 QA gates
  psd-exporter/     Pure TypeScript 8BPS binary layered PSD encoder
local-worker/       Optional local Python workers (:8787 See-through MPS/CUDA isolation & :8788 Kokoro TTS)
tools/              Zero-dependency stdio MCP server (mcp-server.mjs)
docs/               Risk control, Cubism/VTube workflow guide, and screenshots
```

---

## Quick Start

```bash
npm install
npm test        # Run all 19 unit tests across core-engine, ai-pipeline, and psd-exporter
npm run dev     # Start local Web Studio dev server
npm run build   # Type-check and build static bundle into apps/web/dist
```

Optional local Python workers (Kokoro TTS & See-through offline decomposition) setup and one-line uninstall instructions are documented in [local-worker/README.md](local-worker/README.md) (Chinese).  
Desktop packaging instructions are in [apps/desktop/README.md](apps/desktop/README.md).

---

## Acknowledgements & Inspiration

- [`pengx17/live2d-forge`](https://github.com/pengx17/live2d-forge) — Z-axis exploded view & solo-layer UX inspiration
- [`Misakago/langcore-live2d-studio`](https://github.com/Misakago/langcore-live2d-studio) — Stage interaction & multimodal pipeline reference
- [`youngstudent2/img2live2d-skill`](https://github.com/youngstudent2/img2live2d-skill) — Three-backdrop fringe inspection & QA gate inspiration
- [`shitagaki-lab/see-through`](https://github.com/shitagaki-lab/see-through) — Optional local offline 22-layer semantic backend (weights & dependencies are strictly gitignored and not redistributed here)
- `Kokoro-82M / v1.1-zh` (Apache-2.0) — Optional local offline Chinese TTS backend
- `aki-maron.site/skirt` — Intuitive Grab & Pin physics interaction reference

## License

- **Source Code**: [MIT License](LICENSE)
- **Bundled Original Characters (Lancheng, Feilan)**: Separated under [ASSET_LICENSE.md](ASSET_LICENSE.md)
