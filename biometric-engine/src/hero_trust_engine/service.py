"""Private inference HTTP boundary. No public or default app is created.

The deployment must inject a real one-time private media resolver and an
independently evaluated NativeBiometricEngine. This module never accepts raw
biometric bytes from the network request.
"""
from __future__ import annotations
import asyncio
import hmac
import re
import time
import hashlib
import json
import struct
import urllib.error
import urllib.request
from urllib.parse import urlsplit
from dataclasses import dataclass
from typing import Protocol, Sequence

from fastapi import FastAPI, Header, HTTPException, Request
from starlette.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .engine import NativeBiometricEngine


@dataclass(frozen=True)
class MediaBundle:
    reference_image: bytes
    capture_frames: Sequence[bytes]
    challenge_actions: Sequence[str]


class WorkerPrivateMediaResolver:
    """Fetch a one-time bundle from the authenticated Worker internal API.

    The only public inference request carries an opaque handle. Raw media crosses
    the network only over TLS on the service-authenticated internal endpoint.
    """
    def __init__(self, *, worker_internal_url: str, bearer_token: str, timeout: float = 20.0):
        parsed = urlsplit(worker_internal_url)
        if (parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password or
            parsed.path not in {"", "/"} or parsed.query or parsed.fragment or len(bearer_token) < 32):
            raise ValueError("private_media_resolver_configuration_invalid")
        self.base_url = worker_internal_url.rstrip("/")
        self.token = bearer_token
        self.timeout = timeout

    def _request(self, path: str, payload: dict) -> bytes:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        request = urllib.request.Request(
            self.base_url + path, data=body, method="POST",
            headers={"Authorization": "Bearer " + self.token,
                     "Content-Type": "application/json",
                     "Accept": "application/octet-stream"})
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None
        try:
            opener = urllib.request.build_opener(NoRedirect)
            with opener.open(request, timeout=self.timeout) as response:
                if response.status != 200:
                    raise ValueError("private_media_transport_failed")
                data = response.read(70 * 1024 * 1024 + 1)
                if len(data) > 70 * 1024 * 1024:
                    raise ValueError("private_media_bundle_too_large")
                return data
        except (urllib.error.URLError, TimeoutError, OSError):
            raise ValueError("private_media_transport_failed") from None

    def consume(self, *, media_handle: str, tenant_id: str, subject: str,
                challenge_id: str, purpose: str) -> MediaBundle:
        packed = self._request("/internal/v1/media/consume", {
            "mediaHandle": media_handle, "tenantId": tenant_id, "subject": subject,
            "challengeId": challenge_id, "purpose": purpose
        })
        if len(packed) < 4:
            raise ValueError("private_media_bundle_invalid")
        header_size = struct.unpack(">I", packed[:4])[0]
        if header_size < 2 or header_size > 16_384 or 4 + header_size > len(packed):
            raise ValueError("private_media_bundle_invalid")
        header = json.loads(packed[4:4 + header_size].decode("utf-8"))
        expected_hash = hashlib.sha256(challenge_id.encode("utf-8")).hexdigest()
        if (header.get("protocol") != "hero-trust-private-media-v1" or
            header.get("tenantId") != tenant_id or header.get("subject") != subject or
            header.get("purpose") != purpose or header.get("challengeIdHash") != expected_hash):
            raise ValueError("private_media_context_mismatch")
        media = header.get("media")
        actions = header.get("challengeActions")
        if (not isinstance(media, list) or not 9 <= len(media) <= 41 or
            not isinstance(actions, list) or len(actions) != 2):
            raise ValueError("private_media_bundle_invalid")
        offset = 4 + header_size
        objects = []
        for item in media:
            if offset + 4 > len(packed):
                raise ValueError("private_media_bundle_invalid")
            size = struct.unpack(">I", packed[offset:offset + 4])[0]
            offset += 4
            if size < 1 or size > 8 * 1024 * 1024 or offset + size > len(packed):
                raise ValueError("private_media_bundle_invalid")
            objects.append(packed[offset:offset + size])
            offset += size
        if offset != len(packed):
            raise ValueError("private_media_bundle_invalid")
        if media[0].get("role") != "reference" or any(
            item.get("role") != "frame" or item.get("frameIndex") != index
            for index, item in enumerate(media[1:])
        ):
            raise ValueError("private_media_order_invalid")
        return MediaBundle(
            reference_image=objects[0], capture_frames=tuple(objects[1:]),
            challenge_actions=tuple(actions)
        )

    def delete(self, *, media_handle: str, tenant_id: str, subject: str,
               challenge_id: str, purpose: str) -> bool:
        try:
            response = self._request("/internal/v1/media/delete", {
                "mediaHandle": media_handle, "tenantId": tenant_id, "subject": subject,
                "challengeId": challenge_id,
                "purpose": purpose
            })
            result = json.loads(response.decode("utf-8"))
            return isinstance(result, dict) and result.get("deleted") is True
        except Exception:
            return False


class PrivateMediaResolver(Protocol):
    def consume(self, *, media_handle: str, tenant_id: str, subject: str,
                challenge_id: str, purpose: str) -> MediaBundle:
        """Atomically authorize and consume a one-time media handle."""
        ...

    def delete(self, *, media_handle: str, tenant_id: str, subject: str,
               challenge_id: str, purpose: str) -> bool:
        """Delete all associated source media and confirm deletion."""
        ...


class InferenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    protocol: str = Field(min_length=1, max_length=64)
    requestId: str = Field(min_length=1, max_length=128)
    tenantId: str = Field(min_length=1, max_length=128)
    subject: str = Field(min_length=1, max_length=128)
    challengeId: str = Field(min_length=1, max_length=128)
    purpose: str = Field(min_length=1, max_length=64)
    mediaHandle: str = Field(min_length=1, max_length=256)

    @field_validator("requestId", "tenantId", "subject", "challengeId", "mediaHandle")
    @classmethod
    def opaque_ascii(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9._:-]+", value):
            raise ValueError("invalid_opaque_identifier")
        return value


def create_private_inference_app(*, engine: NativeBiometricEngine,
                                 media_resolver: PrivateMediaResolver,
                                 bearer_token: str) -> FastAPI:
    if not isinstance(bearer_token, str) or len(bearer_token) < 32:
        raise ValueError("private_inference_token_must_be_at_least_32_characters")
    if not callable(getattr(media_resolver, "consume", None)) or not callable(
        getattr(media_resolver, "delete", None)
    ):
        raise ValueError("private_media_resolver_contract_invalid")

    app = FastAPI(title="HERO TRUST Private Inference", docs_url=None,
                  redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def bound_request_size(request: Request, call_next):
        declared = request.headers.get("content-length")
        if declared is not None:
            if not declared.isdigit() or int(declared) > 16_384:
                return JSONResponse({"detail": "request_rejected"}, status_code=413)
        return await call_next(request)

    @app.post("/internal/v1/inference-evidence")
    async def infer(payload: InferenceRequest, authorization: str | None = Header(default=None)):
        expected_auth = "Bearer " + bearer_token
        if not isinstance(authorization, str) or not hmac.compare_digest(
            authorization.encode("utf-8"), expected_auth.encode("utf-8")
        ):
            raise HTTPException(status_code=401, detail="unauthorized")
        if payload.protocol != "hero-trust-inference-v1" or payload.purpose not in {
            "driver_onboarding", "passenger_identity"
        }:
            raise HTTPException(status_code=400, detail="request_rejected")

        bundle = None
        deleted = False
        try:
            bundle = await asyncio.to_thread(
                media_resolver.consume,
                media_handle=payload.mediaHandle,
                tenant_id=payload.tenantId,
                subject=payload.subject,
                challenge_id=payload.challengeId,
                purpose=payload.purpose,
            )
            if not isinstance(bundle, MediaBundle):
                raise ValueError("media_bundle_invalid")
            if (not 8 <= len(bundle.capture_frames) <= 40 or len(bundle.challenge_actions) != 2 or
                any(action not in {"turn_left", "turn_right", "look_up", "look_down", "blink"}
                    for action in bundle.challenge_actions) or
                bundle.challenge_actions[0] == bundle.challenge_actions[1] or
                not isinstance(bundle.reference_image, bytes) or
                any(not isinstance(frame, bytes) for frame in bundle.capture_frames)):
                raise ValueError("media_bundle_invalid")
            evidence_payload = await asyncio.to_thread(
                engine.evaluate,
                reference_image=bundle.reference_image,
                capture_frames=bundle.capture_frames,
                tenant_id=payload.tenantId,
                subject=payload.subject,
                challenge_id=payload.challengeId,
                challenge_actions=bundle.challenge_actions,
                purpose=payload.purpose,
                now_ms=time.time_ns() // 1_000_000,
            )
        except Exception:
            raise HTTPException(status_code=503, detail="inference_unavailable")
        finally:
            try:
                deleted = await asyncio.to_thread(
                    media_resolver.delete,
                    media_handle=payload.mediaHandle,
                    tenant_id=payload.tenantId,
                    subject=payload.subject,
                    challenge_id=payload.challengeId,
                    purpose=payload.purpose,
                )
            except Exception:
                deleted = False

        if not deleted:
            raise HTTPException(status_code=503, detail="media_deletion_unconfirmed")
        if not isinstance(evidence_payload, dict):
            raise HTTPException(status_code=503, detail="inference_unavailable")
        bundle = None  # Drop in-memory source-byte references before signing.
        return await asyncio.to_thread(
            engine.sign_evidence, evidence_payload, now_ms=time.time_ns() // 1_000_000
        )

    return app
