# Asset License (Dual-License Separation)

While the software source code in this repository is licensed under the **MIT License** (`LICENSE`), the bundled original sample character assets under `apps/web/public/samples/` — including:

- **岚澄 · Lancheng** (`lumia-concept.webp` and `lumia-plates/*.webp`, formerly codenamed Lumia during early prototyping)
- **绯岚 · Feilan** (`seethrough-demo/`, generated from an original portrait processed offline via `shitagaki-lab/see-through`)

are separated under the following terms to keep open-source distribution clean and unambiguous:

1. **Originality**: All bundled sample characters are 100% original creations created solely for demonstrating Lancheng Live2D Studio. No third-party copyrighted anime, game, or virtual talent IP is included in this repository.
2. **Permitted Use**:
   - Allowed for testing, learning, running the live Web Demo, and non-commercial demonstrations of this software.
   - Attribution to **岚澄 · Lancheng Live2D Studio** is appreciated when showcasing either sample character.
3. **Restrictions**:
   - Do not redistribute the bundled sample artwork separately as standalone NFT/merchandise or claim authorship of the sample OCs.
   - For commercial deployments, replace the bundled sample assets with your own original or licensed character illustrations.
4. **Offline MediaPipe Assets**: `apps/web/public/mediapipe/` bundles Google MediaPipe Face Landmarker model and WASM runtime files (Apache-2.0) solely to enable offline, zero-CDN ARKit 52 tracking.
