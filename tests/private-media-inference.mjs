import assert from "node:assert/strict";
import { isPrivateInferenceServiceRequest } from "../server/private-inference-media.mjs";

const secret = "s".repeat(48);
assert.equal(isPrivateInferenceServiceRequest(
  new Request("https://hero-trust.test/internal/v1/media/consume", {
    method: "POST", headers: { authorization: "Bearer " + secret }
  }), { INFERENCE_MEDIA_TOKEN: secret }), true);
assert.equal(isPrivateInferenceServiceRequest(
  new Request("https://hero-trust.test/internal/v1/media/consume", {
    method: "POST", headers: { authorization: "Bearer " + "x".repeat(48) }
  }), { INFERENCE_MEDIA_TOKEN: secret }), false);
assert.equal(isPrivateInferenceServiceRequest(
  new Request("https://hero-trust.test/internal/v1/media/consume", {
    method: "POST", headers: { authorization: "Bearer " + secret }
  }), { INFERENCE_MEDIA_TOKEN: "short" }), false);
console.log("private inference service authentication tests passed");
