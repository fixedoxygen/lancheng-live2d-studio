# Risk Control, IP Compliance & Privacy Architecture

This document defines the mandatory risk-control guardrails built into **Lancheng Live2D Studio** (both Web Demo and Desktop builds).

## 1. Clean-Room Engine & Dependency Hygiene
- **No Proprietary SDK Redistribution**: The engine does **not** embed, link, or redistribute Live2D Cubism SDK Core libraries or proprietary `.moc3` compilers.
- **No Viral Copyleft Contamination**: All core rendering (`WebGPU` / `WebGL2`), Bézier FFD deformation, stencil masking, spring-pendulum physics, One-Euro filtering, and binary `.psd` encoding are clean-room MIT implementations.
- **Professional Interoperability via Open Formats**: Interoperability with Live2D Cubism Editor and downstream tools is achieved strictly through standard **2K Layered `.psd`** export and parameter mapping documentation — never by reverse-engineering or counterfeiting `.moc3` binaries.

## 2. Copyright & DMCA Prevention (Public Repo & Web Demo)
- **Original Built-in OC Only**: Default bundled characters (**岚澄 · Lancheng** and **绯岚 · Feilan**) are 100% original designs with separated `ASSET_LICENSE.md`.
- **Zero Public Gallery / Zero Server Storage**: The Web Demo processes uploaded images strictly inside the user's browser session (or sends directly to the user's own BYOK API endpoint). Uploaded character images are **never** persisted on a shared server or published to any community gallery.
- **Mandatory User Attestation Gate**: Before uploading a custom image into the AI One-Click Generator, the UI requires explicit confirmation that the user holds rights or personal-study permission for the input image and will not redistribute unauthorized IP.

## 3. Privacy-First Tracking & BYOK Safety
- **100% Local Face/Audio Processing**: Webcam landmarks and microphone volume/mouth envelopes are processed locally in-browser with an explicit **Privacy Mask** option that hides the raw camera feed.
- **Session-Only API Keys**: Cloud AI keys (BYOK mode) stay strictly in client memory / opt-in session storage and are never logged or transmitted to third-party telemetry servers.
