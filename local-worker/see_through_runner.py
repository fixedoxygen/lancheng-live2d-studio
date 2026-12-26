"""Isolated subprocess runner for shitagaki-lab/see-through (Mac MPS / CUDA / CPU).

Invoked by local-worker/pipeline.py using local-worker/.see-through-venv/bin/python so
all See-through dependencies and ~13-15 GB weights stay strictly isolated and removable.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
VENDOR_DIR = BASE_DIR / "vendor" / "see-through"
MODELS_DIR = BASE_DIR / "models" / "see-through"


def extract_layers_from_psd(psd_path: Path, psd_json_path: Path | None = None) -> list[dict]:
    """Read exact depth-ordered (and --tblr-split) RGBA layers from a See-through PSD."""
    from PIL import Image
    from psd_tools import PSDImage

    depth_meta: dict[str, dict] = {}
    if psd_json_path and psd_json_path.exists():
        try:
            raw_meta = json.loads(psd_json_path.read_text(encoding="utf-8"))
            depth_meta = raw_meta.get("parts") or {}
        except Exception:
            depth_meta = {}

    psd = PSDImage.open(psd_path)
    canvas_w, canvas_h = psd.size
    layers: list[dict] = []
    for idx, layer in enumerate(psd):
        if layer.is_group():
            continue
        pil_crop = layer.topil()
        if pil_crop is None:
            continue
        pil_crop = pil_crop.convert("RGBA")
        if pil_crop.getchannel("A").getbbox() is None:
            continue
        left, top, right, bottom = layer.bbox
        full_canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        full_canvas.paste(pil_crop, (left, top))
        buf = io.BytesIO()
        full_canvas.save(buf, format="PNG")
        part_info = depth_meta.get(layer.name, {})
        layers.append(
            {
                "id": f"st_{layer.name.replace(' ', '_')}",
                "name": layer.name,
                "width": canvas_w,
                "height": canvas_h,
                "bbox": [left, top, right, bottom],
                "zOrder": idx,
                "depthMedian": part_info.get("depth_median"),
                "png": base64.b64encode(buf.getvalue()).decode("ascii"),
            }
        )
    return layers


def _collect_output_layers(work_dir: Path, src_stem: str) -> tuple[list[dict], str | None, str | None]:
    """Prefer the top-level See-through PSD (preserves --tblr-split + depth order), fallback to raw PNGs."""
    from PIL import Image

    out_folder = work_dir / src_stem
    psd_candidates = [work_dir / f"{src_stem}.psd", *sorted(work_dir.glob("*.psd")), *sorted(out_folder.glob("*.psd"))]
    psd_path = next((p for p in psd_candidates if p.exists() and not p.stem.endswith("_depth")), None)
    depth_psd = work_dir / f"{src_stem}_depth.psd"
    depth_psd_path = str(depth_psd) if depth_psd.exists() else None
    psd_json = work_dir / f"{src_stem}.psd.json"

    if psd_path is not None:
        layers = extract_layers_from_psd(psd_path, psd_json if psd_json.exists() else None)
        if layers:
            return layers, str(psd_path), depth_psd_path

    skip_names = {"src_img", "src_head", "blended", "depth", "normal", "reconstruction"}
    layers = []
    for idx, png in enumerate(sorted(out_folder.glob("*.png"))):
        if png.stem in skip_names or png.stem.endswith("_depth"):
            continue
        raw_bytes = png.read_bytes()
        im = Image.open(io.BytesIO(raw_bytes)).convert("RGBA")
        bbox = im.getchannel("A").getbbox()
        if bbox is None:
            continue
        layers.append(
            {
                "id": f"st_{png.stem.replace(' ', '_')}",
                "name": png.stem,
                "width": im.width,
                "height": im.height,
                "bbox": list(bbox),
                "zOrder": idx,
                "depthMedian": None,
                "png": base64.b64encode(raw_bytes).decode("ascii"),
            }
        )
    return layers, (str(psd_path) if psd_path else None), depth_psd_path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, help="Input image path")
    parser.add_argument("--output-json", required=True, help="Output JSON manifest path")
    parser.add_argument("--resolution", type=int, default=1024)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--depth-res", type=int, default=768)
    parser.add_argument("--tblr-split", action="store_true")
    parser.add_argument("--work-dir", default=None)
    args = parser.parse_args()

    script_path = VENDOR_DIR / "inference" / "scripts" / "inference_psd.py"
    if not script_path.exists():
        print(json.dumps({"ok": False, "error": f"missing {script_path}"}), file=sys.stderr)
        return 2

    cleanup_work = args.work_dir is None
    work_dir = Path(args.work_dir) if args.work_dir else Path(tempfile.mkdtemp(prefix="see_through_"))
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        env = os.environ.copy()
        env["HF_HOME"] = str(MODELS_DIR)
        env["HF_HUB_DISABLE_XET"] = "1"
        env["HF_HUB_OFFLINE"] = env.get("HF_HUB_OFFLINE", "1")
        env["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"
        env["PYTHONPATH"] = str(VENDOR_DIR / "common") + (
            os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""
        )

        cmd = [
            sys.executable,
            str(script_path),
            "--srcp", str(Path(args.input).resolve()),
            "--save_dir", str(work_dir.resolve()),
            "--repo_id_layerdiff", "layerdifforg/seethroughv0.0.2_layerdiff3d",
            "--repo_id_depth", "layerdifforg/seethroughv0.0.1_marigold",
            "--resolution", str(args.resolution),
            "--resolution_depth", str(args.depth_res),
            "--inference_steps", str(args.steps),
            "--save_to_psd",
            "--disable_progressbar",
        ]
        if args.tblr_split:
            cmd.append("--tblr_split")

        proc = subprocess.run(cmd, cwd=str(VENDOR_DIR), env=env, capture_output=True, text=True)
        if proc.returncode != 0:
            Path(args.output_json).write_text(
                json.dumps(
                    {
                        "ok": False,
                        "returncode": proc.returncode,
                        "stdoutTail": proc.stdout[-2000:],
                        "stderrTail": proc.stderr[-2000:],
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
            return proc.returncode

        src_stem = Path(args.input).stem
        layers, psd_path, depth_psd_path = _collect_output_layers(work_dir, src_stem)
        payload = {
            "ok": True,
            "layerCount": len(layers),
            "psdPath": psd_path,
            "depthPsdPath": depth_psd_path,
            "layers": layers,
        }
        Path(args.output_json).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        return 0
    finally:
        if cleanup_work and work_dir.exists():
            shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
