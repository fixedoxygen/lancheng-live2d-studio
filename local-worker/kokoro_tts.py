"""Local offline Kokoro-82M v1.1-zh TTS sidecar (Apache-2.0, loopback-only).

Serves cute/natural Mandarin Chinese female voices on http://127.0.0.1:8788
for Lancheng Live2D Studio (and falls back gracefully to macOS `say` when stopped).
"""

from __future__ import annotations

import base64
import io
import os
import re
import threading
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models" / "kokoro"
MODEL_PATH = MODELS_DIR / "kokoro-v1.1-zh.onnx"
VOICES_PATH = MODELS_DIR / "voices-v1.1-zh.bin"
CONFIG_PATH = MODELS_DIR / "config-v1.1-zh.json"

DEFAULT_VOICE = os.environ.get("KOKORO_VOICE", "zf_017")
DEFAULT_SPEED = float(os.environ.get("KOKORO_SPEED", "1.04"))

app = FastAPI(title="Lancheng Local Kokoro TTS", version="1.0.0")

_lock = threading.Lock()
_kokoro: Any = None
_zh_g2p: Any = None
_en_g2p: Any = None
_available_voices: list[str] = []


def _init_engine() -> None:
    global _kokoro, _zh_g2p, _en_g2p, _available_voices
    if _kokoro is not None:
        return
    if not MODEL_PATH.exists() or not VOICES_PATH.exists():
        raise RuntimeError(
            f"Missing Kokoro model files in {MODELS_DIR}. "
            "Expected kokoro-v1.1-zh.onnx and voices-v1.1-zh.bin."
        )

    from kokoro_onnx import Kokoro
    from misaki import zh

    try:
        _kokoro = Kokoro(str(MODEL_PATH), str(VOICES_PATH))
    except TypeError:
        if CONFIG_PATH.exists():
            _kokoro = Kokoro(str(MODEL_PATH), str(VOICES_PATH), vocab_config=str(CONFIG_PATH))
        else:
            raise

    # Read actual available voice IDs from the downloaded voice pack
    try:
        voices_raw = list(_kokoro.get_voices())
    except Exception:
        data = np.load(str(VOICES_PATH), allow_pickle=False)
        voices_raw = sorted(list(data.files))

    _available_voices = sorted(v for v in voices_raw if isinstance(v, str))

    # Optional English G2P for mixed terms like PSD / Live2D / AIUEO
    try:
        from misaki import en

        _en_g2p = en.G2P(trf=False, british=False)
    except Exception:
        _en_g2p = None

    def _en_callable(word: str) -> str:
        if _en_g2p is None:
            return word
        try:
            ph, _ = _en_g2p(word)
            return ph or word
        except Exception:
            return word

    try:
        _zh_g2p = zh.ZHG2P(version="1.1", en_callable=_en_callable)
    except TypeError:
        _zh_g2p = zh.ZHG2P()


def _normalize_mixed_text(text: str) -> str:
    """Convert studio acronyms/brackets into natural speakable Mandarin so ZHG2P never drops words."""
    s = text.strip()
    replacements = [
        ("AIUEO", "啊衣乌诶哦"),
        ("Live2D", "二D动态"),
        ("WebGPU", "网页显卡渲染"),
        ("WebGL2", "网页图形渲染"),
        ("Cubism", "建模编辑器"),
        ("VTube Studio", "虚拟直播软件"),
        ("VTube", "虚拟直播"),
        ("PSD", "分层文件"),
        ("PNG", "透明图片"),
        ("OBS", "直播推流软件"),
        ("SDK", "开发包"),
        ("MIT", "开源"),
        ("BYOK", "自备密钥"),
        ("PBR", "物理光影"),
        ("QA", "质检"),
        ("OC", "原创角色"),
        ("AI", "智能"),
        ("2D", "二次元"),
        ("3D", "三维"),
        ("100%", "百分之百"),
        ("14", "十四"),
    ]
    for src, dst in replacements:
        s = re.sub(re.escape(src), dst, s, flags=re.IGNORECASE)
    s = re.sub(r"[「」『』【】]", "", s)
    s = s.replace("——", "，").replace("·", "，").replace("/", "或")
    return s


def _pick_voice(requested: str | None) -> str:
    if requested and requested in _available_voices:
        return requested
    if DEFAULT_VOICE in _available_voices:
        return DEFAULT_VOICE
    zh_females = [v for v in _available_voices if v.startswith("zf_")]
    if zh_females:
        return zh_females[0]
    if _available_voices:
        return _available_voices[0]
    raise RuntimeError("No voices found in voices-v1.1-zh.bin")


def _classify_syllable(tok: str) -> tuple[str, float, float, float, bool]:
    """Map a single misaki Zhuyin/Kokoro syllable to (viseme, open, form, durWeight, hasBilabialOnset)."""
    bilabial = any(ch in tok for ch in ("ㄅ", "ㄆ", "ㄇ", "ㄈ", "b", "p", "m", "f"))
    # Vowel/rhyme priority matched against actual misaki ZHG2P v1.1 output symbols (incl. shortcut chars)
    if any(ch in tok for ch in ("ㄚ", "ㄞ", "ㄠ", "ㄢ", "ㄤ", "万", "a", "ɑ", "æ")):
        return ("A", 0.88, 0.34, 1.15, bilabial)
    if any(ch in tok for ch in ("ㄛ", "我", "中", "ong", "o", "ɔ")) or "又" in tok:
        return ("O", 0.68, -0.62, 1.10, bilabial)
    if any(ch in tok for ch in ("ㄨ", "ㄩ", "ㄡ", "元", "u", "ʊ", "w")):
        return ("U", 0.44, -0.78, 1.05, bilabial)
    if any(ch in tok for ch in ("言", "ㄝ", "ㄜ", "ㄟ", "ㄦ", "e", "ɛ", "ə", "ɜ")):
        return ("E", 0.60, 0.25, 1.05, bilabial)
    if any(ch in tok for ch in ("ㄧ", "阴", "应", "文", "ㄣ", "ㄥ", "i", "ɪ", "j")):
        return ("I", 0.46, 0.72, 0.95, bilabial)
    if any(ch in tok for ch in ("十", "ㄕ", "ㄔ", "ㄓ", "ㄗ", "ㄘ", "ㄙ", "ㄐ", "ㄑ", "ㄒ", "s", "z", "ʃ", "ʒ")):
        return ("S", 0.24, 0.46, 0.75, bilabial)
    return ("E", 0.50, 0.15, 0.90, bilabial)


def _build_viseme_timeline(phonemes: str, arr: np.ndarray, sample_rate: int) -> list[dict[str, Any]]:
    """Generate energy-aligned AIUEO + closed-lip M/B/P viseme events from misaki phonemes and WAV samples."""
    total_ms = (arr.size / float(max(1, sample_rate))) * 1000.0
    if total_ms <= 80.0 or not phonemes.strip():
        return []

    # 1. Detect real voiced span [start_ms, end_ms] + 20ms frame RMS envelope
    hop = max(1, int(sample_rate * 0.02))
    n_frames = max(1, int(np.ceil(arr.size / hop)))
    rms_env = np.zeros(n_frames, dtype=np.float32)
    for idx in range(n_frames):
        seg = arr[idx * hop : min(arr.size, (idx + 1) * hop)]
        if seg.size > 0:
            rms_env[idx] = float(np.sqrt(np.mean(seg * seg)))
    max_rms = float(np.max(rms_env)) if rms_env.size > 0 else 0.0
    thresh = max(0.012, max_rms * 0.08)
    active = np.where(rms_env >= thresh)[0]
    if active.size > 0:
        start_ms = max(0.0, float(active[0] * 20))
        end_ms = min(total_ms, float((active[-1] + 1) * 20))
    else:
        start_ms, end_ms = 0.0, total_ms

    # 2. Parse clauses and syllables from misaki phoneme string
    raw_tokens = re.split(r"[/\s]+", phonemes.strip())
    units: list[tuple[str, float, float, float]] = []  # (code, open, form, weight)
    for raw in raw_tokens:
        if not raw:
            continue
        # Split punctuation pauses AND per-character Zhuyin syllables terminated by tone digits 1-5
        m_parts = re.findall(r"[^,.!?;:，。！？；：1-5]+[1-5]?|[,.!?;:，。！？；：]", raw)
        for part in m_parts:
            if part in ",;，；":
                units.append(("Pau", 0.0, 0.12, 1.35))
            elif part in ".!?。！？:":
                units.append(("Pau", 0.0, 0.10, 1.85))
            else:
                code, open_v, form_v, wt, bilabial = _classify_syllable(part)
                if bilabial:
                    units.append(("M", 0.03, 0.0, 0.28))
                    units.append((code, open_v, form_v, wt * 0.80))
                else:
                    units.append((code, open_v, form_v, wt))

    if not units:
        return []

    total_wt = sum(u[3] for u in units) or 1.0
    span_ms = max(80.0, end_ms - start_ms)
    cursor = start_ms
    events: list[dict[str, Any]] = []
    for code, open_v, form_v, wt in units:
        dur = (wt / total_wt) * span_ms
        t0 = cursor
        t1 = min(total_ms, cursor + dur)
        cursor = t1

        # Modulate target openness with real local WAV RMS energy so silences stay closed!
        f0 = max(0, min(n_frames - 1, int(t0 / 20.0)))
        f1 = max(f0 + 1, min(n_frames, int(np.ceil(t1 / 20.0))))
        local_rms = float(np.mean(rms_env[f0:f1])) if f1 > f0 else 0.0
        if code == "Pau" or (max_rms > 1e-4 and local_rms < max_rms * 0.03):
            eff_open = 0.0
            eff_code = "Pau"
        else:
            energy_gain = min(1.12, max(0.55, (local_rms / max(1e-4, max_rms * 0.55)) ** 0.55))
            eff_open = round(min(1.0, max(0.0, open_v * energy_gain)), 3)
            eff_code = code

        events.append({
            "startMs": round(t0, 1),
            "endMs": round(t1, 1),
            "code": eff_code,
            "open": eff_open,
            "form": round(form_v, 3),
        })
    return events


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=350)
    voice: str | None = None
    speed: float = Field(default=DEFAULT_SPEED, ge=0.75, le=1.35)
    includeVisemes: bool = False


@app.on_event("startup")
def on_startup() -> None:
    _init_engine()


@app.get("/health")
def health() -> dict[str, Any]:
    _init_engine()
    zh_females = [v for v in _available_voices if v.startswith("zf_")]
    return {
        "ok": True,
        "engine": "kokoro-v1.1-zh",
        "license": "Apache-2.0",
        "defaultVoice": _pick_voice(None),
        "zhFemaleCount": len(zh_females),
        "zhFemales": zh_females[:32],
    }


@app.post("/tts")
def synthesize(req: TtsRequest) -> Response:
    cleaned = _normalize_mixed_text(req.text)
    if not cleaned:
        raise HTTPException(status_code=400, detail="empty-text")

    with _lock:
        _init_engine()
        voice = _pick_voice(req.voice)
        try:
            phonemes, _ = _zh_g2p(cleaned)
            if not phonemes or not str(phonemes).strip():
                raise ValueError("empty-phonemes")
            samples, sample_rate = _kokoro.create(
                phonemes,
                voice=voice,
                speed=float(req.speed),
                is_phonemes=True,
            )
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"kokoro-synthesis-failed: {exc}") from exc

    arr = np.asarray(samples, dtype=np.float32)
    if arr.size < 800:
        raise HTTPException(status_code=500, detail="empty-audio")

    # Gentle peak normalization (-1.5 dBFS) for consistent warm loudness
    peak = float(np.max(np.abs(arr)))
    if peak > 1e-4:
        arr = arr * min(1.8, 0.84 / peak)

    buf = io.BytesIO()
    sf.write(buf, arr, int(sample_rate), format="WAV", subtype="PCM_16")
    wav_bytes = buf.getvalue()

    if req.includeVisemes:
        visemes = _build_viseme_timeline(str(phonemes), arr, int(sample_rate))
        duration_ms = round((arr.size / float(max(1, sample_rate))) * 1000.0, 1)
        return {
            "audioBase64": base64.b64encode(wav_bytes).decode("ascii"),
            "sampleRate": int(sample_rate),
            "voice": voice,
            "engine": "kokoro-v1.1-zh",
            "durationMs": duration_ms,
            "phonemes": str(phonemes),
            "visemes": visemes,
        }

    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={
            "Cache-Control": "no-store",
            "X-TTS-Engine": "kokoro-v1.1-zh",
            "X-TTS-Voice": voice,
            "X-TTS-Sample-Rate": str(sample_rate),
        },
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8788, log_level="info")
