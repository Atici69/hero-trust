from __future__ import annotations

import base64
import hashlib
import json
import os
import re
from io import BytesIO
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, UnidentifiedImageError
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


class EngineNotReady(RuntimeError):
    """Trusted model artifacts or independent evaluation are not configured."""


@dataclass(frozen=True)
class EngineConfig:
    detector_path: Path
    liveness_path: Path
    embedding_path: Path
    pose_path: Path
    manifest_path: Path
    signing_key_path: Path
    key_id: str
    issuer: str
    audience: str
    liveness_threshold: float
    face_match_threshold: float
    min_detection_confidence: float
    evaluation_approved: bool = False


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _image(data: bytes) -> np.ndarray:
    if not isinstance(data, bytes) or not data or len(data) > 8 * 1024 * 1024:
        raise ValueError("invalid_image")
    try:
        with Image.open(BytesIO(data)) as source:
            if source.format not in {"JPEG", "PNG", "WEBP"} or getattr(source, "n_frames", 1) != 1:
                raise ValueError("unsupported_image_format")
            width, height = source.size
            if width < 160 or height < 160 or width > 4096 or height > 4096 or width * height > 16_000_000:
                raise ValueError("unsupported_image_dimensions")
            source.verify()
    except (UnidentifiedImageError, OSError, SyntaxError):
        raise ValueError("invalid_image") from None
    decoded = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if decoded is None:
        raise ValueError("invalid_image")
    h, w = decoded.shape[:2]
    if w < 160 or h < 160 or w > 4096 or h > 4096 or w * h > 16_000_000:
        raise ValueError("unsupported_image_dimensions")
    return cv2.cvtColor(decoded, cv2.COLOR_BGR2RGB)


def _tensor(rgb: np.ndarray, size: int) -> np.ndarray:
    resized = cv2.resize(rgb, (size, size), interpolation=cv2.INTER_AREA)
    return np.transpose((resized.astype(np.float32) / 127.5) - 1.0, (2, 0, 1))[None]


def _cosine(a: np.ndarray, b: np.ndarray) -> float:
    left, right = a.reshape(-1).astype(np.float64), b.reshape(-1).astype(np.float64)
    denom = float(np.linalg.norm(left) * np.linalg.norm(right))
    if not np.isfinite(denom) or denom <= 1e-12:
        raise ValueError("invalid_embedding")
    return float(np.dot(left, right) / denom)


def _live_probability(logits: np.ndarray) -> float:
    values = np.asarray(logits, dtype=np.float64).reshape(-1)
    if values.size != 2 or not np.isfinite(values).all():
        raise ValueError("invalid_liveness_output")
    values -= values.max()
    probs = np.exp(values)
    probs /= probs.sum()
    return float(probs[1])  # Output index 1 is bona-fide/live.


class NativeBiometricEngine:
    """Provider-independent ONNX inference runtime.

    Model tensor contracts:
      detector: RGB NCHW 640x640 -> rows [x1,y1,x2,y2,confidence,class],
                normalized xyxy coordinates; face class 0.
      liveness: RGB NCHW 224x224 -> logits [spoof,bona_fide].
      embedding: RGB NCHW 112x112 -> one face embedding vector.
      pose: RGB NCHW 112x112 -> [yaw,pitch,roll,eye_aspect_ratio].
    """

    def __init__(self, config: EngineConfig):
        self.config = config
        if not config.evaluation_approved:
            raise EngineNotReady("independent_model_evaluation_not_approved")
        for threshold in (config.liveness_threshold, config.face_match_threshold,
                          config.min_detection_confidence):
            if not 0.0 < threshold < 1.0:
                raise EngineNotReady("invalid_threshold_policy")
        model_paths = {
            "detector": config.detector_path,
            "liveness": config.liveness_path,
            "embedding": config.embedding_path,
            "pose": config.pose_path,
        }
        if any(not path.is_file() for path in model_paths.values()):
            raise EngineNotReady("required_model_artifact_missing")
        if not config.manifest_path.is_file() or not config.signing_key_path.is_file():
            raise EngineNotReady("trusted_manifest_or_signing_key_missing")

        self.manifest = json.loads(config.manifest_path.read_text(encoding="utf-8"))
        for name, path in model_paths.items():
            if self.manifest.get("artifacts", {}).get(name) != "sha256:" + _sha256(path):
                raise EngineNotReady("model_artifact_digest_mismatch")
        required = ("modelArtifactId", "combinedModelDigest", "modelVersion",
                    "preprocessingVersion", "livenessMethodVersion",
                    "faceComparisonVersion", "thresholdPolicyVersion",
                    "evaluationReportVersion")
        if any(not isinstance(self.manifest.get(key), str) or not self.manifest[key].strip()
               for key in required):
            raise EngineNotReady("model_manifest_incomplete")
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", self.manifest["combinedModelDigest"]):
            raise EngineNotReady("model_manifest_digest_invalid")

        def session(path: Path) -> ort.InferenceSession:
            options = ort.SessionOptions()
            options.intra_op_num_threads = max(1, min(os.cpu_count() or 1, 4))
            options.inter_op_num_threads = 1
            options.enable_mem_pattern = False
            return ort.InferenceSession(str(path), sess_options=options,
                                        providers=["CPUExecutionProvider"])

        self.detector = session(config.detector_path)
        self.liveness = session(config.liveness_path)
        self.embedding = session(config.embedding_path)
        self.pose = session(config.pose_path)
        self.private_key = serialization.load_pem_private_key(
            config.signing_key_path.read_bytes(), password=None)
        if not isinstance(self.private_key, Ed25519PrivateKey):
            raise EngineNotReady("signing_key_must_be_ed25519")

    @staticmethod
    def _run(model: ort.InferenceSession, tensor: np.ndarray) -> np.ndarray:
        output = model.run(None, {model.get_inputs()[0].name: tensor})
        if not output:
            raise ValueError("model_output_missing")
        result = np.asarray(output[0])
        if not np.isfinite(result).all():
            raise ValueError("model_output_non_finite")
        return result

    def _face_crop(self, rgb: np.ndarray) -> np.ndarray:
        rows = self._run(self.detector, _tensor(rgb, 640)).reshape(-1, 6)
        h, w = rgb.shape[:2]
        faces = []
        for x1, y1, x2, y2, confidence, class_id in rows:
            if int(round(float(class_id))) != 0 or confidence < self.config.min_detection_confidence:
                continue
            if max(abs(x1), abs(y1), abs(x2), abs(y2)) <= 1.5:
                x1, x2, y1, y2 = x1 * w, x2 * w, y1 * h, y2 * h
            left, top = max(0, int(x1)), max(0, int(y1))
            right, bottom = min(w, int(x2)), min(h, int(y2))
            if right - left >= 80 and bottom - top >= 80:
                faces.append(rgb[top:bottom, left:right])
        if len(faces) != 1:
            raise ValueError("face_count_not_exactly_one")
        return faces[0]

    def _pose(self, crop: np.ndarray) -> tuple[float, float, float, float]:
        values = self._run(self.pose, _tensor(crop, 112)).reshape(-1)
        if values.size != 4:
            raise ValueError("invalid_pose_output")
        return tuple(float(x) for x in values)

    @staticmethod
    def _challenge_passed(poses: Sequence[tuple[float, float, float, float]],
                          actions: Sequence[str]) -> bool:
        if len(actions) != 2 or len(poses) < 8:
            return False
        midpoint = len(poses) // 2
        for action, segment in zip(actions, (poses[:midpoint], poses[midpoint:])):
            if len(segment) < 4:
                return False
            values = np.asarray(segment)
            baseline = np.median(values[:2], axis=0)
            yaw, pitch, _, ear = values.T
            if action == "turn_left" and np.min(yaw - baseline[0]) > -18:
                return False
            if action == "turn_right" and np.max(yaw - baseline[0]) < 18:
                return False
            if action == "look_up" and np.min(pitch - baseline[1]) > -12:
                return False
            if action == "look_down" and np.max(pitch - baseline[1]) < 12:
                return False
            if action == "blink" and np.min(ear) > baseline[3] * 0.72:
                return False
            if action not in {"turn_left", "turn_right", "look_up", "look_down", "blink"}:
                return False
        return True

    def evaluate(self, *, reference_image: bytes, capture_frames: Sequence[bytes],
                 tenant_id: str, subject: str, challenge_id: str,
                 challenge_actions: Sequence[str], purpose: str,
                 now_ms: int) -> dict[str, Any]:
        """Evaluate in memory; caller must authorize and delete source media."""
        if any(not isinstance(v, str) or not 1 <= len(v) <= 128
               for v in (tenant_id, subject, challenge_id)):
            raise ValueError("invalid_context")
        if purpose not in {"driver_onboarding", "passenger_identity"}:
            raise ValueError("invalid_purpose")
        if not isinstance(now_ms, int) or now_ms <= 0:
            raise ValueError("invalid_timestamp")
        if not 8 <= len(capture_frames) <= 40:
            raise ValueError("invalid_capture_frame_count")

        reference = self._face_crop(_image(reference_image))
        reference_embedding = self._run(self.embedding, _tensor(reference, 112)).reshape(-1)
        embeddings, liveness_scores, poses = [], [], []
        for frame_bytes in capture_frames:
            crop = self._face_crop(_image(frame_bytes))
            embeddings.append(self._run(self.embedding, _tensor(crop, 112)).reshape(-1))
            liveness_scores.append(_live_probability(self._run(self.liveness, _tensor(crop, 224))))
            poses.append(self._pose(crop))

        live_score = float(min(liveness_scores))
        frame_match_scores = [_cosine(reference_embedding, item) for item in embeddings]
        match_score = float(min(frame_match_scores))
        live_pass = live_score >= self.config.liveness_threshold and self._challenge_passed(
            poses, challenge_actions)
        match_pass = match_score >= self.config.face_match_threshold
        payload = {
            "issuer": self.config.issuer, "audience": self.config.audience,
            "tenantId": tenant_id, "subject": subject, "challengeId": challenge_id,
            "purpose": purpose, "issuedAt": now_ms, "expiresAt": now_ms + 60_000,
            "liveness": {"passed": bool(live_pass), "modelVersion": self.manifest["modelVersion"]},
            "faceMatch": {"passed": bool(match_pass), "modelVersion": self.manifest["modelVersion"]},
            "provenance": {
                "modelArtifactId": self.manifest["modelArtifactId"],
                "modelDigest": self.manifest["combinedModelDigest"],
                "modelVersion": self.manifest["modelVersion"],
                "preprocessingVersion": self.manifest["preprocessingVersion"],
                "livenessMethodVersion": self.manifest["livenessMethodVersion"],
                "faceComparisonVersion": self.manifest["faceComparisonVersion"],
                "thresholdPolicyVersion": self.manifest["thresholdPolicyVersion"],
                "evaluationReportVersion": self.manifest["evaluationReportVersion"],
            },
        }
        return payload

    def sign_evidence(self, payload: dict[str, Any], *, now_ms: int) -> dict[str, str]:
        """Sign only after the caller has confirmed deletion of every source object."""
        if not isinstance(payload, dict) or not isinstance(now_ms, int) or now_ms <= 0:
            raise ValueError("invalid_evidence_payload")
        claims = dict(payload)
        claims["issuedAt"] = now_ms
        claims["expiresAt"] = now_ms + 60_000
        signed_payload = json.dumps(claims, separators=(",", ":"), ensure_ascii=False)
        signature = self.private_key.sign(signed_payload.encode("utf-8"))
        return {"keyId": self.config.key_id, "signedPayload": signed_payload,
                "signature": base64.urlsafe_b64encode(signature).rstrip(b"=").decode("ascii")}
