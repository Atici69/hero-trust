"""Private inference HTTP boundary. No public or default app is created.

The deployment must inject a real one-time private media resolver and an
independently evaluated NativeBiometricEngine. This module never accepts raw
biometric bytes from the network request.
"""
from __future__ import annotations
import asyncio
import hmac
import re
from dataclasses import dataclass
from typing import Protocol, Sequence

from fastapi import FastAPI, Header, HTTPException, Request\nfrom starlette.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .engine import NativeBiometricEngine


@dataclass(frozen=True)
class MediaBundle:
    reference_image: bytes
    capture_frames: Sequence[bytes]
    challenge_actions: Sequence[str]


class PrivateMediaResolver(Protocol):
    def consume(self, *, media_handle: str, tenant_id: str, subject: str,
                challenge_id: str, purpose: str) -> MediaBundle:
        """Atomically authorize and consume a one-time media handle."""
        ...

    def delete(self, *, media_handle: str, tenant_id: str, subject: str,
               challenge_id: str) -> bool:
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
                return __import__("starlette.responses", fromlist=["JSONResponse"]).JSONResponse(
                    {"detail": "request_rejected"}, status_code=413)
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
            if not 8 <= len(bundle.capture_frames) <= 40 or len(bundle.challenge_actions) != 2:
                raise ValueError("media_bundle_invalid")
            result = await asyncio.to_thread(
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
                )
            except Exception:
                deleted = False

        if not deleted:
            raise HTTPException(status_code=503, detail="media_deletion_unconfirmed")
        if not isinstance(result, dict) or set(result) != {"keyId", "signedPayload", "signature"}:
            raise HTTPException(status_code=503, detail="inference_unavailable")
        return result

    return app
