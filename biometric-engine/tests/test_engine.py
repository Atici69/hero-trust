from pathlib import Path
import pytest
from hero_trust_engine import EngineConfig, EngineNotReady, NativeBiometricEngine


def make_config(tmp_path: Path, **overrides):
    values = {
        "detector_path": tmp_path / "detector.onnx",
        "liveness_path": tmp_path / "liveness.onnx",
        "embedding_path": tmp_path / "embedding.onnx",
        "pose_path": tmp_path / "pose.onnx",
        "manifest_path": tmp_path / "manifest.json",
        "signing_key_path": tmp_path / "signing.pem",
        "key_id": "local-test-key",
        "issuer": "hero-trust-native",
        "audience": "hero-trust",
        "liveness_threshold": 0.99,
        "face_match_threshold": 0.90,
        "min_detection_confidence": 0.90,
        "evaluation_approved": False,
    }
    values.update(overrides)
    return EngineConfig(**values)


def test_startup_is_blocked_until_independent_evaluation(tmp_path):
    with pytest.raises(EngineNotReady, match="independent_model_evaluation_not_approved"):
        NativeBiometricEngine(make_config(tmp_path))


def test_startup_is_blocked_when_model_artifacts_are_missing(tmp_path):
    with pytest.raises(EngineNotReady, match="required_model_artifact_missing"):
        NativeBiometricEngine(make_config(tmp_path, evaluation_approved=True))


def test_image_decoder_rejects_fake_header_and_accepts_static_png():
    import io
    import numpy as np
    from PIL import Image
    from hero_trust_engine.engine import _image

    with pytest.raises(ValueError, match="unsupported_image_format"):
        _image(b"\\xff\\xd8\\xff" + b"not-a-real-jpeg")

    output = io.BytesIO()
    Image.fromarray(np.zeros((160, 160, 3), dtype=np.uint8), "RGB").save(output, format="PNG")
    decoded = _image(output.getvalue())
    assert decoded.shape == (160, 160, 3)


def test_image_decoder_rejects_oversized_dimensions_before_opencv_decode():
    import io
    import numpy as np
    from PIL import Image
    from hero_trust_engine.engine import _image

    output = io.BytesIO()
    Image.fromarray(np.zeros((4097, 160, 3), dtype=np.uint8), "RGB").save(output, format="PNG")
    with pytest.raises(ValueError, match="unsupported_image_dimensions"):
        _image(output.getvalue())
