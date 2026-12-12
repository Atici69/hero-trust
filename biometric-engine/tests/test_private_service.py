import asyncio
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"src"))

import pytest
from fastapi import HTTPException
from hero_trust_engine.service import create_private_inference_app, MediaBundle


class FakeEngine:
    def __init__(self):
        self.deleted = False
        self.signed = False
    def evaluate(self, **kwargs):
        return {"liveness": {"passed": True}, "faceMatch": {"passed": True}}
    def sign_evidence(self, payload, *, now_ms):
        assert self.deleted, "evidence must not be signed before deletion confirmation"
        self.signed = True
        return {"keyId":"test-key","signedPayload":"{}","signature":"a"*86}


class FakeResolver:
    def __init__(self, *, delete_ok=True, fail_consume=False):
        self.delete_ok=delete_ok;self.fail_consume=fail_consume;self.deleted=[];self.engine=None;self.engine=None
    def consume(self, **kwargs):
        if self.fail_consume: raise RuntimeError("no media")
        return MediaBundle(b"reference",[b"frame"]*8,["turn_left","blink"])
    def delete(self, **kwargs):
        self.deleted.append(kwargs["media_handle"])
        if self.engine is not None and self.delete_ok:
            self.engine.deleted = True
        return self.delete_ok


def test_private_app_requires_long_secret():
    with pytest.raises(ValueError):
        create_private_inference_app(engine=FakeEngine(),media_resolver=FakeResolver(),bearer_token="short")


def test_private_app_has_no_docs_or_public_root():
    app=create_private_inference_app(engine=FakeEngine(),media_resolver=FakeResolver(),bearer_token="x"*40)
    assert app.openapi_url is None
    assert app.docs_url is None
    assert app.redoc_url is None
    assert [route.path for route in app.routes if hasattr(route,"methods")]==["/internal/v1/inference-evidence"]


def test_media_bundle_is_deleted_even_when_engine_fails():
    resolver=FakeResolver()
    class BrokenEngine:
        def evaluate(self,**kwargs): raise RuntimeError("private error")
    app=create_private_inference_app(engine=BrokenEngine(),media_resolver=resolver,bearer_token="x"*40)
    route=next(r for r in app.routes if getattr(r,"path",None)=="/internal/v1/inference-evidence")
    async def invoke():
        from hero_trust_engine.service import InferenceRequest
        return await route.endpoint(InferenceRequest(protocol="hero-trust-inference-v1",
          requestId="req-1",tenantId="tenant-1",subject="subject-1",challengeId="challenge-1",
          purpose="driver_onboarding",mediaHandle="handle-1"),"Bearer "+"x"*40)
    with pytest.raises(HTTPException) as exc: asyncio.run(invoke())
    assert exc.value.status_code==503
    assert resolver.deleted==["handle-1"]


def test_deletion_failure_blocks_signed_result():
    resolver=FakeResolver(delete_ok=False)
    engine=FakeEngine(); resolver.engine=engine
    app=create_private_inference_app(engine=engine,media_resolver=resolver,bearer_token="x"*40)
    route=next(r for r in app.routes if getattr(r,"path",None)=="/internal/v1/inference-evidence")
    async def invoke():
        from hero_trust_engine.service import InferenceRequest
        return await route.endpoint(InferenceRequest(protocol="hero-trust-inference-v1",
          requestId="req-1",tenantId="tenant-1",subject="subject-1",challengeId="challenge-1",
          purpose="driver_onboarding",mediaHandle="handle-1"),"Bearer "+"x"*40)
    with pytest.raises(HTTPException) as exc: asyncio.run(invoke())
    assert exc.value.status_code==503
    assert engine.signed is False


def test_success_signs_only_after_delete_confirmation():
    resolver=FakeResolver()
    engine=FakeEngine(); resolver.engine=engine
    app=create_private_inference_app(engine=engine,media_resolver=resolver,bearer_token="x"*40)
    route=next(r for r in app.routes if getattr(r,"path",None)=="/internal/v1/inference-evidence")
    async def invoke():
        from hero_trust_engine.service import InferenceRequest
        return await route.endpoint(InferenceRequest(protocol="hero-trust-inference-v1",
          requestId="req-1",tenantId="tenant-1",subject="subject-1",challengeId="challenge-1",
          purpose="driver_onboarding",mediaHandle="handle-1"),"Bearer "+"x"*40)
    result=asyncio.run(invoke())
    assert result["keyId"]=="test-key"
    assert engine.signed is True
    assert resolver.deleted==["handle-1"]


def test_invalid_protocol_rejected_before_media_consumption():
    resolver=FakeResolver()
    app=create_private_inference_app(engine=FakeEngine(),media_resolver=resolver,bearer_token="x"*40)
    route=next(r for r in app.routes if getattr(r,"path",None)=="/internal/v1/inference-evidence")
    async def invoke():
        from hero_trust_engine.service import InferenceRequest
        return await route.endpoint(InferenceRequest(protocol="wrong",requestId="req-1",
          tenantId="tenant-1",subject="subject-1",challengeId="challenge-1",
          purpose="driver_onboarding",mediaHandle="handle-1"),"Bearer "+"x"*40)
    with pytest.raises(HTTPException) as exc: asyncio.run(invoke())
    assert exc.value.status_code==400
    assert resolver.deleted==[]
