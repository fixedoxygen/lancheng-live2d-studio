"""
FastAPI local GPU worker for Lumia Live2D Studio.
Run locally: uvicorn server:app --host 127.0.0.1 --port 8787
"""
from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from pipeline import get_capabilities, process_portrait

app = FastAPI(title="Lumia Live2D Local GPU Worker", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


class DecomposeRequest(BaseModel):
    imageBase64: str
    landmarks: Optional[Dict[str, Any]] = None
    characterName: Optional[str] = None
    preferredBackend: str = "auto"


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {
        "ok": True,
        "service": "lumia-local-gpu-worker",
        "capabilities": get_capabilities(),
    }


@app.post("/api/decompose")
def decompose(req: DecomposeRequest) -> Dict[str, Any]:
    return process_portrait(req.imageBase64, req.landmarks, req.preferredBackend)
