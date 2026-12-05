import { afterEach, describe, expect, it, vi } from "vitest";
import { handleSttCore } from "../../open-sse/handlers/sttCore.js";
import openrouter from "../../open-sse/providers/registry/openrouter.js";
import { FormData as UndiciFormData } from "undici";

const proxyAwareFetch = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch }));

afterEach(() => vi.restoreAllMocks());

function formWithFile() {
  const formData = new FormData();
  formData.set("file", new File(["audio"], "speech.wav", { type: "audio/wav" }));
  return formData;
}

describe("OpenRouter dedicated transcription transport", () => {
  it("uses the transcription endpoint with the selected model and file", async () => {
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ text: "transcribed" }));
    const file = new File(["audio"], "speech.wav", { type: "audio/wav" });
    const result = await handleSttCore({
      provider: "openrouter",
      model: "openai/gpt-4o-transcribe",
      transport: "openrouter-transcription",
      sttConfig: openrouter.sttConfig,
      credentials: { apiKey: "test-key" },
      formData: formWithFile(),
      onUsage: vi.fn(),
    });
    expect(result.response.status).toBe(200);
    expect(await result.response.json()).toEqual({ text: "transcribed" });
    expect(upstream).toHaveBeenCalledOnce();
    const [url, options] = upstream.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(options.headers.Authorization).toBe("Bearer test-key");
    expect(options.body).toBeInstanceOf(UndiciFormData);
    expect(options.body.get("model")).toBe("openai/gpt-4o-transcribe");
    expect(options.body.get("file")).toBeInstanceOf(File);
  });

  it("leaves audio-capable chat models on the existing chat transport", async () => {
    proxyAwareFetch.mockResolvedValue(Response.json({
      choices: [{ message: { content: "chat transcript" } }],
    }));
    const result = await handleSttCore({
      provider: "openrouter",
      model: "google/gemini-2.5-flash",
      sttConfig: openrouter.sttConfig,
      credentials: { apiKey: "test-key" },
      formData: formWithFile(),
    });
    expect(result.response.status).toBe(200);
    expect(proxyAwareFetch.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/chat/completions");
  });
});
