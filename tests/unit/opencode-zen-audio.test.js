import { beforeEach, expect, it, vi } from "vitest";
import { FormData as UndiciFormData } from "undici";
import { POST as speech } from "@/app/api/v1/audio/speech/route.js";
import { POST as transcriptions } from "@/app/api/v1/audio/transcriptions/route.js";

const mocks = vi.hoisted(() => ({
  credentials: vi.fn(), clear: vi.fn(), mark: vi.fn(), refresh: vi.fn(), fetch: vi.fn(), save: vi.fn(), key: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({ requireApiKey: true }), getCustomModels: async () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: mocks.key }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: mocks.save }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: (request) => request.headers.get("Authorization")?.slice(7),
  isValidApiKey: async (key) => key === "router-key",
  getProviderCredentials: mocks.credentials,
  markAccountUnavailable: mocks.mark,
  clearAccountError: mocks.clear,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: mocks.refresh }));
vi.mock("@/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: async () => ({ proxyPoolId: "audio" }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: mocks.fetch }));

const api = "https://opencode.ai/inference/openai/v1/audio";
const audio = Uint8Array.of(1, 2, 3, 4);
const account = { connectionId: "zen", apiKey: "upstream-key", providerSpecificData: { baseUrl: "https://unused.invalid" } };
function post(path, body, key = "router-key") {
  return new Request(`http://localhost/v1/audio/${path}`, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body });
}
function speak(model, options = {}, key) {
  return speech(post("speech", JSON.stringify({ model, input: "Hello!", ...options }), key));
}
function transcribe(model, fields = {}, key) {
  const form = new FormData();
  form.append("model", model);
  form.append("file", new File([audio], "recording.wav", { type: "audio/wav" }));
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return transcriptions(post("transcriptions", form, key));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.credentials.mockResolvedValue(account);
  mocks.save.mockResolvedValue(undefined);
  mocks.mark.mockResolvedValue({ shouldFallback: false });
});

it.each([
  ["grok-voice-tts-1.0", "mp3", "eve"],
  ["sonic-3", "mp3", "f786b574-daa5-4673-aa0c-cbe3e8534c02"],
  ["kokoro-82m", "mp3", "af_heart"],
  ["gemini-3.8-flash-tts", "wav", "Zephyr"],
  ["gemini-3.8-flash-lite-tts", "wav", "Zephyr"],
  ["voxtral-tts-3", "mp3", "gb_jane_neutral"],
])("sends a native voice and playable codec for bare ocz/%s", async (model, format, voice) => {
  mocks.fetch.mockResolvedValueOnce(new Response(audio));
  const response = await speak(`ocz/${model}`);
  expect(response.headers.get("content-type")).toBe(format === "mp3" ? "audio/mpeg" : "audio/wav");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
  const [url, init, proxy] = mocks.fetch.mock.calls[0];
  expect(url).toBe(`${api}/speech`);
  expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: "Bearer upstream-key", "Content-Type": "application/json" } });
  expect(proxy.proxyPoolId).toBe("audio");
  expect(JSON.parse(init.body)).toEqual({ model, voice, input: "Hello!", response_format: format });
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ model, provider: "opencode-zen", apiKey: "router-key", tokens: {} }));
});

it("checks the actual model, not its voice suffix, and wraps Gemini WAV in the local JSON envelope", async () => {
  mocks.key.mockResolvedValue({ id: "restricted", access: { restricted: true, allow: ["ocz/gemini-3.8-flash-tts"] } });
  mocks.fetch.mockResolvedValueOnce(new Response(audio, { headers: { "Content-Type": "audio/wav" } }));
  const response = await speak("opencode-zen/gemini-3.8-flash-tts/Kore", {
    language: "es", response_format: "json", instructions: "Softly", speed: 1.2,
  });
  expect(await response.json()).toEqual({ audio: "AQIDBA==", format: "wav" });
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({
    model: "gemini-3.8-flash-tts", input: "Hello!", voice: "Kore", response_format: "wav", language: "es", instructions: "Softly", speed: 1.2,
  });
  expect(mocks.save.mock.calls[0][0].model).toBe("gemini-3.8-flash-tts");
});

it("forwards a custom voice and raw PCM without adding a WAV header", async () => {
  mocks.fetch.mockResolvedValueOnce(new Response(audio));
  const response = await speak("ocz/kokoro-82m", { voice: "af_bella", response_format: "pcm" });
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).voice).toBe("af_bella");
  expect(response.headers.get("Content-Type")).toBe("audio/pcm");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
});

it.each([
  "gpt-transcribe", "grok-voice-transcribe-2.0", "gemini-transcribe-1", "voxtral-mini-transcribe-3",
  "voxtral-small-transcribe-3", "whisper-large-v3", "whisper-large-v3-turbo",
])("routes %s through authenticated multipart transcription and records only returned usage", async (model) => {
  const transcript = { text: "Hello!", usage: { input_tokens: 7, cost: 0.001, private: "not usage" } };
  mocks.fetch.mockResolvedValueOnce(Response.json(transcript));
  const response = await transcribe(`ocz/${model}`, { language: "en", prompt: "Greeting", response_format: "json" });
  expect(await response.json()).toEqual(transcript);
  const [url, init, proxy] = mocks.fetch.mock.calls[0];
  expect(url).toBe(`${api}/transcriptions`);
  expect(proxy.proxyPoolId).toBe("audio");
  expect(init.headers).toEqual({ Authorization: "Bearer upstream-key" });
  expect(init.body).toBeInstanceOf(UndiciFormData);
  expect(init.body.get("model")).toBe(model);
  expect(init.body.get("prompt")).toBe("Greeting");
  expect(init.body.getAll("languages[]")).toEqual(model === "gpt-transcribe" ? ["en"] : []);
  expect(init.body.get("language")).toBe(model === "gpt-transcribe" ? null : "en");
  expect(init.body.get("file").name).toBe("recording.wav");
  expect(new Uint8Array(await init.body.get("file").arrayBuffer())).toEqual(audio);
  expect(mocks.save.mock.calls[0][0].tokens).toEqual({ input_tokens: 7, cost: 0.001, cost_source: "upstream" });
});

it("preserves Whisper timestamps and zero-cost usage, but ignores estimated charges", async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json({ text: "Hello", usage: { cost: 0 } }));
  await transcribe("opencode-zen/whisper-large-v3", { response_format: "verbose_json", timestamp_granularities: "word,segment", temperature: "0" });
  const { body } = mocks.fetch.mock.calls[0][1];
  expect(body.getAll("timestamp_granularities[]")).toEqual(["word", "segment"]);
  expect(body.get("temperature")).toBe("0");
  expect(mocks.save.mock.calls[0][0].tokens).toEqual({ cost: 0, cost_source: "upstream" });
  mocks.fetch.mockResolvedValueOnce(Response.json({ text: "Hello", usage: { cost: 42, opencode: { estimated: true } } }));
  await transcribe("ocz/gpt-transcribe");
  expect(mocks.save.mock.calls[1][0].tokens).toEqual({});
});

it.each(["speech", "transcriptions"])("refreshes a rejected OAuth token once for %s, metering both attempts", async (route) => {
  mocks.credentials.mockResolvedValue({ connectionId: "zen", accessToken: "expired", refreshToken: "refresh" });
  mocks.refresh.mockImplementation(async (_, credentials, options) => options?.force ? { ...credentials, accessToken: "new" } : credentials);
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: "Expired" } }, { status: 401 }))
    .mockResolvedValueOnce(route === "speech" ? new Response(audio) : Response.json({ text: "Hello" }));
  const response = route === "speech" ? await speak("ocz/sonic-3") : await transcribe("ocz/gpt-transcribe");
  expect(response.status).toBe(200);
  expect(mocks.fetch.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(["Bearer expired", "Bearer new"]);
  expect(mocks.save.mock.calls.map(([entry]) => entry.status)).toEqual(["error", "success"]);
  expect(mocks.clear).toHaveBeenCalledOnce();
  expect(mocks.mark).not.toHaveBeenCalled();
});

it("rejects invalid router keys and disallowed models before credential lookup", async () => {
  expect((await speak("ocz/sonic-3", {}, "bad-key")).status).toBe(401);
  expect((await transcribe("ocz/gpt-transcribe", {}, "bad-key")).status).toBe(401);
  mocks.key.mockResolvedValue({ id: "restricted", access: { restricted: true, allow: ["ocz/kokoro-82m"] } });
  expect((await speak("ocz/sonic-3/voice")).status).toBe(403);
  expect((await transcribe("ocz/gpt-transcribe")).status).toBe(403);
  expect(mocks.credentials).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("rejects cross-modality models, invalid codecs and conflicting languages without cooling down an account", async () => {
  expect((await speak("ocz/gpt-transcribe")).status).toBe(400);
  expect((await speak("ocz/sonic-3", { response_format: "pcm" })).status).toBe(400);
  expect((await transcribe("ocz/kokoro-82m")).status).toBe(400);
  expect((await transcribe("ocz/gpt-transcribe", { language: "en", "languages[]": "fr" })).status).toBe(400);
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.mark).not.toHaveBeenCalled();
});

it("preserves upstream 422 and 401, cooling down only the rejected provider key", async () => {
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: "Bad audio" } }, { status: 422 }))
    .mockResolvedValueOnce(Response.json({ error: { message: "Invalid token" } }, { status: 401 }));
  expect((await transcribe("ocz/gpt-transcribe")).status).toBe(422);
  expect(mocks.mark).not.toHaveBeenCalled();
  expect((await speak("ocz/sonic-3")).status).toBe(401);
  expect(mocks.mark).toHaveBeenCalledWith("zen", 401, "Invalid token", "opencode-zen", "sonic-3");
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it.each(["speech", "transcriptions"])("relays %s SSE bytes and accounts for fragmented terminal usage exactly once", async (route) => {
  const type = route === "speech" ? "speech.audio" : "transcript.text";
  const delta = `data: {"type":"${type}.delta","delta":"ñ"}\r\n\r\n`;
  const done = `data: {"type":"${type}.done","usage":{"cost":0.002,"input_tokens":6,"output_tokens":8}}`;
  const bytes = new TextEncoder().encode(delta + done);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, bytes.indexOf(0xc3) + 1));
      controller.enqueue(bytes.slice(bytes.indexOf(0xc3) + 1, -10));
      controller.enqueue(bytes.slice(-10));
      controller.close();
    },
  });
  mocks.fetch.mockResolvedValueOnce(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
  const response = route === "speech" ? await speak("ocz/sonic-3", { stream_format: "sse" }) : await transcribe("ocz/gpt-transcribe", { stream: "true" });
  const request = mocks.fetch.mock.calls[0][1];
  if (route === "speech") expect(JSON.parse(request.body).stream_format).toBe("sse");
  else expect(request.body.get("stream")).toBe("true");
  expect(mocks.save).not.toHaveBeenCalled();
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  expect(await response.text()).toBe(delta + done);
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.save.mock.calls[0][0]).toMatchObject({ status: "success", tokens: { cost: 0.002, cost_source: "upstream", input_tokens: 6, output_tokens: 8 } });
});

it("settles a cancelled stream without fabricating usage or a successful completion", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({ cancel });
  mocks.fetch.mockResolvedValueOnce(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
  const response = await speak("ocz/sonic-3", { stream_format: "sse" });
  await response.body.cancel();
  expect(cancel).toHaveBeenCalledOnce();
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.save.mock.calls[0][0]).toMatchObject({ status: "error", tokens: {} });
});

it("normalizes OpenAI transcription token details without storing arbitrary metadata", async () => {
  const usage = { input_tokens: 9, input_token_details: { audio_tokens: 7, text_tokens: 2, other: "private" } };
  mocks.fetch.mockResolvedValueOnce(Response.json({ text: "Hello", usage }));
  await transcribe("ocz/gpt-transcribe");
  expect(mocks.save.mock.calls[0][0].tokens).toEqual({ input_tokens: 9, input_tokens_details: { audio_tokens: 7, text_tokens: 2 } });
});
