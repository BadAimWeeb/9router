import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../src/app/api/provider-nodes/validate/route.js";

const baseUrl = "https://provider.example.com/v1";

async function validate(fields = {}) {
  return POST(new Request("https://dashboard.example.com/api/provider-nodes/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseUrl, apiKey: "test-key", ...fields }),
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe("provider-node validation", () => {
  it.each([
    { apiType: "chat", path: "chat/completions", method: "chat", input: { messages: [{ role: "user", content: "ping" }], max_tokens: 1 } },
    { apiType: "responses", path: "responses", method: "responses", input: { input: "ping" } },
    { type: "anthropic-compatible", path: "messages", method: "messages", input: { messages: [{ role: "user", content: "ping" }], max_tokens: 1 } },
  ])("checks $path with the selected model and custom body", async ({ type = "openai-compatible", apiType, path, method, input }) => {
    const upstream = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const response = await validate({
      type, apiType, baseUrl: type === "anthropic-compatible" ? `${baseUrl}/messages/` : baseUrl,
      modelId: " model-id ", customBody: { "metadata.region": "eu" },
    });

    expect(await response.json()).toEqual({ valid: true, method });
    expect(upstream).toHaveBeenCalledTimes(1);
    const [[url, request]] = upstream.mock.calls;
    expect(url).toBe(`${baseUrl}/${path}`);
    expect(request.method).toBe("POST");
    expect(request.headers.Authorization).toBe("Bearer test-key");
    if (type === "anthropic-compatible") {
      expect(request.headers["x-api-key"]).toBe("test-key");
      expect(request.headers["anthropic-version"]).toBe("2023-06-01");
    }
    expect(JSON.parse(request.body)).toEqual({ model: "model-id", ...input, metadata: { region: "eu" } });
  });

  it("checks the catalog instead of making an inference request when no model is selected", async () => {
    const upstream = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const response = await validate({ apiType: "responses" });

    expect(await response.json()).toEqual({ valid: true });
    expect(upstream).toHaveBeenCalledExactlyOnceWith(`${baseUrl}/models`, expect.objectContaining({ headers: { Authorization: "Bearer test-key" } }));
  });

  it("reports inference failures without treating a working catalog as a valid inference check", async () => {
    vi.stubGlobal("fetch", vi.fn((url) => Promise.resolve(new Response(null, { status: url.endsWith("/models") ? 200 : 404 }))));
    const response = await validate({ apiType: "responses", modelId: "model-id" });

    expect(await response.json()).toEqual({ valid: false, method: "responses", error: "Inference endpoint not found" });
  });

  it("keeps remote validation from fetching a private endpoint", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const response = await validate({ baseUrl: "http://127.0.0.1/v1", apiType: "responses", modelId: "model-id" });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "URL not allowed" });
    expect(upstream).not.toHaveBeenCalled();
  });
});
