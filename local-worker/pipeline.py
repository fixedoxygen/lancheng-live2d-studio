"""
Local GPU / OpenCV Live2D Perception & Amodal Inpainting Pipeline.
Gracefully accelerates with BiRefNet (rembg), LaMa, and Transformers Depth/Marigold
when available, and falls back to OpenCV Navier-Stokes/Telea inpainting + flood matting.
"""
from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent
SEE_THROUGH_VENV_PY = BASE_DIR / ".see-through-venv" / "bin" / "python"
SEE_THROUGH_SCRIPT = BASE_DIR / "vendor" / "see-through" / "inference" / "scripts" / "inference_psd.py"
SEE_THROUGH_MODELS = BASE_DIR / "models" / "see-through"
SEE_THROUGH_RUNNER = BASE_DIR / "see_through_runner.py"

import cv2
import numpy as np
from PIL import Image

HAS_REMBG = False
HAS_LAMA = False
HAS_DEPTH = False
HAS_SEE_THROUGH = False
HAS_QWEN_LAYERED = False
HAS_TORCH_DEVICE = "cpu"

try:
    import torch

    if torch.cuda.is_available():
        HAS_TORCH_DEVICE = "cuda"
    elif getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        HAS_TORCH_DEVICE = "mps"
except Exception:
    pass

try:
    import rembg  # type: ignore

    HAS_REMBG = True
except Exception:
    rembg = None

try:
    from simple_lama_inpainting import SimpleLama  # type: ignore

    HAS_LAMA = True
except Exception:
    SimpleLama = None

try:
    import transformers  # type: ignore

    HAS_DEPTH = True
except Exception:
    transformers = None

try:
    import see_through  # type: ignore

    HAS_SEE_THROUGH = True
except Exception:
    see_through = None

HAS_SEE_THROUGH_ISOLATED = (
    SEE_THROUGH_VENV_PY.exists()
    and SEE_THROUGH_SCRIPT.exists()
    and SEE_THROUGH_MODELS.exists()
    and SEE_THROUGH_RUNNER.exists()
)
HAS_SEE_THROUGH = HAS_SEE_THROUGH or HAS_SEE_THROUGH_ISOLATED

try:
    import qwen_image_layered  # type: ignore

    HAS_QWEN_LAYERED = True
except Exception:
    qwen_image_layered = None


_LAMA_INSTANCE: Any = None
_REMBG_SESSION: Any = None
_DEPTH_PIPE: Any = None


def get_capabilities() -> Dict[str, Any]:
    return {
        "device": HAS_TORCH_DEVICE,
        "birefnet_rembg": HAS_REMBG,
        "lama_inpaint": HAS_LAMA,
        "neural_depth": HAS_DEPTH,
        "see_through_23layer": HAS_SEE_THROUGH,
        "qwen_image_layered": HAS_QWEN_LAYERED,
        "opencv_fallback": True,
        "recommendedBackends": {
            "anime23": "shitagaki-lab/see-through (SIGGRAPH 2026, NF4/BlockSwap ~8GB VRAM)",
            "generalLayered": "QwenLM/Qwen-Image-Layered (recursive RGBA decomposition for arbitrary outfits)",
        },
    }


def _decode_base64_rgba(image_b64: str) -> np.ndarray:
    raw = base64.b64decode(image_b64)
    img = Image.open(io.BytesIO(raw)).convert("RGBA")
    return np.array(img, dtype=np.uint8)


def _encode_png_base64(rgba: np.ndarray) -> str:
    img = Image.fromarray(rgba, mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def run_matting(rgba: np.ndarray) -> np.ndarray:
    """Use rembg BiRefNet/ISNet-Anime if installed; otherwise flood-fill border matting."""
    global _REMBG_SESSION
    if HAS_REMBG and rembg is not None:
        if _REMBG_SESSION is None:
            for model_name in ("birefnet-general", "isnet-anime", "u2net"):
                try:
                    _REMBG_SESSION = rembg.new_session(model_name)
                    break
                except Exception:
                    continue
        if _REMBG_SESSION is not None:
            pil_in = Image.fromarray(rgba, mode="RGBA")
            pil_out = rembg.remove(pil_in, session=_REMBG_SESSION)
            return np.array(pil_out.convert("RGBA"), dtype=np.uint8)

    # Fallback: border-seeded OpenCV floodFill + soft Gaussian alpha feather
    h, w = rgba.shape[:2]
    rgb = rgba[:, :, :3]
    if np.mean(rgba[:, :, 3] < 20) > 0.08:
        return rgba.copy()

    mask = np.zeros((h + 2, w + 2), dtype=np.uint8)
    lo = (18, 18, 18)
    hi = (18, 18, 18)
    for sx, sy in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if mask[sy + 1, sx + 1] == 0:
            cv2.floodFill(rgb.copy(), mask, (sx, sy), (0, 0, 0), lo, hi, flags=4 | (255 << 8))

    bg = mask[1:-1, 1:-1] > 0
    alpha = np.where(bg, 0, 255).astype(np.uint8)
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.7)
    out = rgba.copy()
    out[:, :, 3] = alpha
    return out


def compute_depth_normal_clay(cutout: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Estimate smooth Depth, Normal, and White Clay maps."""
    global _DEPTH_PIPE
    h, w = cutout.shape[:2]
    alpha_mask = (cutout[:, :, 3] > 32).astype(np.uint8)
    depth_f: Optional[np.ndarray] = None

    if HAS_DEPTH and transformers is not None:
        try:
            if _DEPTH_PIPE is None:
                _DEPTH_PIPE = transformers.pipeline(
                    task="depth-estimation",
                    model="depth-anything/Depth-Anything-V2-Small-hf",
                    device=0 if HAS_TORCH_DEVICE == "cuda" else -1,
                )
            pred = _DEPTH_PIPE(Image.fromarray(cutout[:, :, :3]))
            d_img = np.array(pred["depth"].resize((w, h)), dtype=np.float32)
            d_min, d_max = float(d_img.min()), float(d_img.max())
            if d_max > d_min:
                depth_f = ((d_img - d_min) / (d_max - d_min)) * alpha_mask
        except Exception:
            depth_f = None

    if depth_f is None:
        dist = cv2.distanceTransform(alpha_mask, cv2.DIST_L2, 5)
        d_norm = np.sqrt(np.clip(dist / max(1.0, max(w, h) * 0.14), 0.0, 1.0))
        lum = cv2.cvtColor(cutout[:, :, :3], cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
        depth_f = np.clip(d_norm * 0.78 + lum * 0.18, 0.0, 1.0) * alpha_mask
        depth_f = cv2.GaussianBlur(depth_f, (9, 9), 2.5) * alpha_mask

    gx = cv2.Sobel(depth_f, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(depth_f, cv2.CV_32F, 0, 1, ksize=3)
    nx = -gx * 3.5
    ny = gy * 3.5
    nz = np.ones_like(depth_f)
    norm_len = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    nx /= norm_len
    ny /= norm_len
    nz /= norm_len

    a_u8 = cutout[:, :, 3]
    d_u8 = np.clip(depth_f * 255.0, 0, 255).astype(np.uint8)
    depth_rgba = np.stack([d_u8, d_u8, d_u8, a_u8], axis=-1)

    normal_rgba = np.stack(
        [
            np.clip((nx * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
            np.clip((ny * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
            np.clip((nz * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
            a_u8,
        ],
        axis=-1,
    )

    ndl = np.clip(nx * -0.42 + ny * 0.52 + nz * 0.74, 0.0, 1.0)
    clay_v = np.clip((0.46 + ndl * 0.54) * 244.0, 0, 255).astype(np.uint8)
    clay_rgba = np.stack([clay_v, clay_v, np.clip(clay_v * 0.98, 0, 255).astype(np.uint8), a_u8], axis=-1)
    return depth_rgba, normal_rgba, clay_rgba


def inpaint_amodal_face(cutout: np.ndarray, landmarks: Dict[str, Any]) -> np.ndarray:
    """Inpaint eye & mouth regions smoothly using LaMa (if installed) or OpenCV Telea."""
    global _LAMA_INSTANCE
    h, w = cutout.shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)

    head_hw = float(landmarks.get("headHalfWidth", 0.11))
    rx_eye = max(6, int(head_hw * 0.28 * w))
    ry_eye = max(5, int(head_hw * 0.21 * h))
    for key in ("eyeL", "eyeR"):
        pt = landmarks.get(key)
        if isinstance(pt, (list, tuple)) and len(pt) == 2:
            cv2.ellipse(mask, (int(pt[0] * w), int(pt[1] * h)), (rx_eye, ry_eye), 0, 0, 360, 255, -1)

    mouth = landmarks.get("mouth")
    if isinstance(mouth, (list, tuple)) and len(mouth) == 2:
        cv2.ellipse(
            mask,
            (int(mouth[0] * w), int(mouth[1] * h)),
            (max(5, int(head_hw * 0.22 * w)), max(4, int(ry_eye * 0.55))),
            0,
            0,
            360,
            255,
            -1,
        )

    rgb = cutout[:, :, :3]
    if HAS_LAMA and SimpleLama is not None:
        if _LAMA_INSTANCE is None:
            _LAMA_INSTANCE = SimpleLama()
        out_rgb = np.array(_LAMA_INSTANCE(Image.fromarray(rgb), Image.fromarray(mask)))
    else:
        out_rgb = cv2.inpaint(rgb, mask, inpaintRadius=7, flags=cv2.INPAINT_TELEA)

    out = cutout.copy()
    out[:, :, :3] = out_rgb
    return out


def _try_see_through_decompose(rgba: np.ndarray) -> Optional[list[Dict[str, Any]]]:
    """Optional pluggable adapter for shitagaki-lab/see-through (23-layer anime decomposition)."""
    if not HAS_SEE_THROUGH:
        return None
    if see_through is not None:
        try:
            layers_out = see_through.decompose(Image.fromarray(rgba, mode="RGBA"), device=HAS_TORCH_DEVICE)
            return [
                {"id": item["id"], "name": item.get("name", item["id"]), "png": _encode_png_base64(np.array(item["image"].convert("RGBA"), dtype=np.uint8))}
                for item in layers_out
            ]
        except Exception:
            pass
    if not HAS_SEE_THROUGH_ISOLATED:
        return None
    with tempfile.TemporaryDirectory(prefix="lumia_st_") as td:
        in_png = Path(td) / "input.png"
        out_json = Path(td) / "out.json"
        Image.fromarray(rgba, mode="RGBA").save(in_png)
        try:
            proc = subprocess.run(
                [
                    str(SEE_THROUGH_VENV_PY),
                    str(SEE_THROUGH_RUNNER),
                    "--input", str(in_png),
                    "--output-json", str(out_json),
                    "--tblr-split",
                ],
                timeout=900,
                capture_output=True,
                text=True,
            )
            if proc.returncode == 0 and out_json.exists():
                data = json.loads(out_json.read_text(encoding="utf-8"))
                if data.get("ok") and data.get("layers"):
                    return data["layers"]
        except Exception:
            return None
    return None


def _try_qwen_layered_decompose(rgba: np.ndarray) -> Optional[list[Dict[str, Any]]]:
    """Optional pluggable adapter for QwenLM/Qwen-Image-Layered (general recursive RGBA splitting)."""
    if not HAS_QWEN_LAYERED or qwen_image_layered is None:
        return None
    try:
        layers_out = qwen_image_layered.decompose(Image.fromarray(rgba, mode="RGBA"), device=HAS_TORCH_DEVICE)
        return [
            {"id": f"qwen_layer_{idx}", "name": item.get("label", f"Layer_{idx}"), "png": _encode_png_base64(np.array(item["image"].convert("RGBA"), dtype=np.uint8))}
            for idx, item in enumerate(layers_out)
        ]
    except Exception:
        return None


def process_portrait(
    image_b64: str,
    landmarks: Optional[Dict[str, Any]] = None,
    preferred_backend: str = "auto",
) -> Dict[str, Any]:
    rgba = _decode_base64_rgba(image_b64)
    cutout = run_matting(rgba)
    depth_rgba, normal_rgba, clay_rgba = compute_depth_normal_clay(cutout)

    semantic_layers: Optional[list[Dict[str, Any]]] = None
    backend_used = "opencv-rembg-local"
    if preferred_backend in ("auto", "see_through"):
        semantic_layers = _try_see_through_decompose(cutout)
        if semantic_layers:
            backend_used = "see_through"
    if semantic_layers is None and preferred_backend in ("auto", "qwen_layered"):
        semantic_layers = _try_qwen_layered_decompose(cutout)
        if semantic_layers:
            backend_used = "qwen_image_layered"

    result: Dict[str, Any] = {
        "capabilities": get_capabilities(),
        "backendUsed": backend_used,
        "cutoutPng": _encode_png_base64(cutout),
        "depthPng": _encode_png_base64(depth_rgba),
        "normalPng": _encode_png_base64(normal_rgba),
        "clayPng": _encode_png_base64(clay_rgba),
    }
    if semantic_layers is not None:
        result["semanticLayers"] = semantic_layers

    if landmarks:
        inpainted = inpaint_amodal_face(cutout, landmarks)
        result["inpaintedFacePng"] = _encode_png_base64(inpainted)

    return result
