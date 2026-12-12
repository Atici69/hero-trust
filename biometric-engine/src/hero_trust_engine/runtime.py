from __future__ import annotations

import os
from pathlib import Path

from .engine import EngineConfig, NativeBiometricEngine
from .service import WorkerPrivateMediaResolver, create_private_inference_app


def _required(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        raise RuntimeError("required_runtime_configuration_missing")
    return value


def build_app():
    root = Path(os.environ.get("HERO_TRUST_MODEL_DIR", "/app/models")).resolve()
    config = EngineConfig(
        detector_path=root / "detector.onnx",
        liveness_path=root / "liveness.onnx",
        embedding_path=root / "embedding.onnx",
        pose_path=root / "pose.onnx",
        manifest_path=root / "manifest.json",
        signing_key_path=Path(_required("INFERENCE_SIGNING_KEY_FILE")),
        key_id=_required("INFERENCE_KEY_ID"),
        issuer=_required("INFERENCE_ISSUER"),
        audience=_required("INFERENCE_AUDIENCE"),
        liveness_threshold=float(_required("LIVENESS_THRESHOLD")),
        face_match_threshold=float(_required("FACE_MATCH_THRESHOLD")),
        min_detection_confidence=float(_required("MIN_DETECTION_CONFIDENCE")),
        evaluation_approved=os.environ.get("MODEL_EVALUATION_APPROVED") == "true",
    )
    engine = NativeBiometricEngine(config)
    resolver = WorkerPrivateMediaResolver(
        worker_internal_url=_required("HERO_TRUST_WORKER_INTERNAL_URL"),
        bearer_token=_required("INFERENCE_MEDIA_TOKEN"),
        timeout=float(os.environ.get("MEDIA_TRANSFER_TIMEOUT_SECONDS", "30")),
    )
    return create_private_inference_app(
        engine=engine, media_resolver=resolver,
        bearer_token=_required("INFERENCE_SERVICE_TOKEN"),
    )


app = build_app()
