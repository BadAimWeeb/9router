import assert from "node:assert/strict";
import { mock } from "node:test";

// Run: node --experimental-test-module-mocks tests/unit/openrouter-audio-check.mjs

let request;
const fetchMock = async (url, options) => {
  request = { url, ...options, body: JSON.parse(options.body) };
  if (url.endsWith("/audio/speech")) return new Response(new Uint8Array(128), { headers: { "Content-Type": "audio/mpeg" } });
  return Response.json({ choices: [{ message: { content: "Hello" } }] });
};
globalThis.fetch = fetchMock;
mock.module("../../open-sse/utils/proxyFetch.js", { namedExports: { proxyAwareFetch: fetchMock } });
const { handleSttCore } = await import("../../open-sse/handlers/sttCore.js");
const { handleTtsCore } = await import("../../open-sse/handlers/ttsCore.js");
const { PROVIDER_MEDIA } = await import("../../open-sse/providers/index.js");
const formData = new FormData();
formData.set("file", new Blob(["audio"], { type: "audio/mpeg" }), "test.mp3");
const args = { provider: "openrouter", model: "vendor/audio-model", formData, credentials: { apiKey: "secret", providerSpecificData: { baseUrl: "https://attacker.invalid" } }, sttConfig: PROVIDER_MEDIA.openrouter.sttConfig };
let result = await handleSttCore(args);
assert.deepEqual(await result.response.json(), { text: "Hello" });
assert.equal(request.url, "https://openrouter.ai/api/v1/chat/completions");
assert.equal(request.body.model, "vendor/audio-model");
assert.deepEqual(request.body.messages[0].content[1].input_audio, { data: "YXVkaW8=", format: "mp3" });
formData.set("response_format", "text");
result = await handleSttCore(args);
assert.equal(await result.response.text(), "Hello");
formData.set("response_format", "srt");
assert.equal((await handleSttCore(args)).status, 400);
result = await handleTtsCore({ provider: "openrouter", model: "vendor/custom-model", options: { voice: "custom-voice" }, input: "Hello", credentials: { apiKey: "secret" }, responseFormat: "json" });
assert.equal(result.success, true);
assert.equal(request.body.model, "vendor/custom-model");
assert.equal(request.body.voice, "custom-voice");
assert.equal(request.url, "https://openrouter.ai/api/v1/audio/speech");