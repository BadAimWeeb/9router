import { describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchMock }));
const { DefaultExecutor } = await import("open-sse/executors/default.js");

describe("compatible node custom body", () => {
  it.each([
    ["openai-compatible-chat-node", "chat", "https://example.com/v1/chat/completions"],
    ["openai-compatible-responses-node", "responses", "https://example.com/v1/responses"],
    ["anthropic-compatible-node", undefined, "https://example.com/v1/messages"],
  ])("merges custom JSON into outgoing %s requests", async (provider, apiType, url) => {
    fetchMock.mockResolvedValueOnce(new Response("{}"));
    const body = { model: "test-model", messages: [], temperature: 1, metadata: { original: true } };
    const customBody = { temperature: 0, metadata: { custom: true }, chat_template_kwargs: { enable_thinking: false } };
    const result = await new DefaultExecutor(provider).execute({
      model: "test-model", body, stream: false,
      credentials: { apiKey: "test-key", providerSpecificData: { baseUrl: "https://example.com/v1", apiType, customBody } },
    });
    const [actualUrl, options] = fetchMock.mock.lastCall;
    expect(actualUrl).toBe(url);
    expect(JSON.parse(options.body)).toMatchObject(customBody);
    expect(JSON.parse(options.body).metadata).toEqual({ custom: true });
    expect(result.transformedBody).toMatchObject(customBody);
    expect(body.temperature).toBe(1);
    expect(body.metadata).toEqual({ original: true });
  });
});
