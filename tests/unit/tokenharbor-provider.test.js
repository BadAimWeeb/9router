import { afterEach, describe, expect, it, vi } from "vitest";

import REGISTRY from "../../open-sse/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../open-sse/providers/index.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { detectFormatByEndpoint } from "../../open-sse/translator/formats.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...await importOriginal(), proxyAwareFetch: vi.fn(),
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  resolveRequestCost: vi.fn(async () => ({ cost: 0, costSource: "estimate" })),
}));

afterEach(() => vi.clearAllMocks());

describe("Token Harbor provider", () => {
  const entry = REGISTRY.find((e) => e.id === "tokenharbor");

  it("is registered as an OpenAI-compatible apikey provider", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("apikey");
    expect(entry.authType).toBe("apikey");
    expect(entry.alias).toBe("tokenharbor");
    expect(entry.aliases).toContain("th");
  });

  it("points at the verified OpenAI-compatible base URL", () => {
    expect(PROVIDERS.tokenharbor.baseUrl).toBe("https://tokenharbor.ai/v1/chat/completions");
    expect(PROVIDERS.tokenharbor.validateUrl).toBe("https://tokenharbor.ai/v1/models");
    // transport.format defaults to "openai" via the shared provider default
    expect(PROVIDERS.tokenharbor.format).toBe("openai");
  });

  it("declares no provider-wide thinkingFormat so each model resolves its own", () => {
    // Token Harbor forwards bodies verbatim. A provider-wide thinkingFormat
    // would override capabilities.js and force one wire format (e.g.
    // claude-adaptive) onto every model, which an OpenAI endpoint rejects.
    expect(PROVIDERS.tokenharbor.thinkingFormat).toBeUndefined();
  });

  it("supports passthrough without advertising a public model catalog", () => {
    expect(entry.passthroughModels).toBe(true);
    expect(entry.modelsFetcher).toBeUndefined();
  });

  it("exposes a small seed of bare (unprefixed) model ids", () => {
    const ids = (PROVIDER_MODELS.tokenharbor || []).map((m) => m.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toContain("claude-opus-5.5");
    // Token Harbor does not prefix ids by upstream vendor
    expect(ids.every((id) => !id.includes("/"))).toBe(true);
  });

  it("routes through the shared DefaultExecutor (no custom adapter)", () => {
    expect(getExecutor("tokenharbor")).toBeInstanceOf(DefaultExecutor);
  });

  it("resolves per-model capabilities from the shared tables", () => {
    // Bare ids must still reach the canonical family patterns.
    expect(getCapabilitiesForModel("tokenharbor", "claude-opus-5.5")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "claude-adaptive",
    });
    expect(getCapabilitiesForModel("tokenharbor", "gpt-6-astra")).toMatchObject({
      reasoning: true,
      thinkingFormat: "openai",
    });
  });

  it("does not invent capabilities for an uncatalogued model", () => {
    // Vision/reasoning must not be blanket-granted across the provider.
    const caps = getCapabilitiesForModel("tokenharbor", "some-unknown-model-x");
    expect(caps.vision).toBe(false);
    expect(caps.reasoning).toBe(false);
    expect(caps.thinkingFormat).toBeNull();
  });

  it("keeps every registry id unique after adding tokenharbor", () => {
    const ids = REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("Token Harbor HTTP routing", () => {
  const model = "claude-opus-5.5";
  const messages = [{ role: "user", content: "Reply OK" }];
  const content = [{ type: "text", text: "OK" }];
  const message = { id: "msg_upstream", type: "message", role: "assistant", model, content, stop_reason: "end_turn" };
  const output = [{ id: "msg_native", type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] }];
  const response = { id: "resp_upstream", object: "response", model, status: "completed", output };

  async function route(path, fields, upstream) {
    const endpoint = `/v1/${path}`;
    const body = { model: `tokenharbor/${model}`, ...fields };
    proxyAwareFetch.mockResolvedValueOnce(upstream);
    const result = await handleChatCore({
      body, modelInfo: { provider: "tokenharbor", model }, credentials: { apiKey: "upstream-key" },
      sourceFormatOverride: detectFormatByEndpoint(endpoint, body),
      clientRawRequest: { endpoint, headers: {}, body },
    });
    expect(result.success).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [url, init] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe(`https://tokenharbor.ai${endpoint}`);
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    if (path === "messages") {
      expect(headers.get("x-api-key")).toBe("upstream-key");
      expect(headers.get("anthropic-version")).toBe("2023-06-01");
    } else {
      expect(headers.get("authorization")).toBe("Bearer upstream-key");
      expect(headers.has("anthropic-version")).toBe(false);
    }
    const sent = JSON.parse(init.body);
    expect(sent.model).toBe(model);
    return { sent, reply: result.response };
  }

  it("keeps Chat Completions on its existing endpoint", async () => {
    const choices = [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }];
    const { sent, reply } = await route("chat/completions", { messages, stream: false }, Response.json({ id: "chatcmpl_upstream", choices }));
    expect(sent).toMatchObject({ messages, stream: false });
    expect(await reply.json()).toMatchObject({ id: "chatcmpl_upstream", choices });
  });

  it("preserves native Messages request and reply shapes without opting into streaming", async () => {
    const { sent, reply } = await route("messages", { messages, max_tokens: 32 }, Response.json(message));
    expect(sent).toMatchObject({ messages, max_tokens: 32 });
    expect(sent.stream).not.toBe(true);
    expect(await reply.json()).toMatchObject(message);
  });

  it("preserves native Responses input and response IDs for JSON calls", async () => {
    const fields = { input: "Reply OK", instructions: "Be brief", max_output_tokens: 32, reasoning: { effort: "high", summary: "auto" } };
    const { sent, reply } = await route("responses", fields, Response.json(response));
    expect(sent).toMatchObject(fields);
    expect(sent).not.toHaveProperty("messages");
    expect(sent.stream).not.toBe(true);
    expect(await reply.json()).toMatchObject(response);
  });

  it.each([
    ["messages", { messages, max_tokens: 32 }, [
      { type: "message_start", message: { ...message, content: [] } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
      { type: "message_stop" },
    ]],
    ["responses", { input: "Reply OK" }, [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_text.delta", item_id: "msg_native", output_index: 0, content_index: 0, delta: "OK" },
      { type: "response.completed", response },
    ]],
  ])("preserves native %s stream events", async (path, fields, events) => {
    const text = events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
    const upstream = new Response(text, { headers: { "Content-Type": "text/event-stream" } });
    const { sent, reply } = await route(path, { ...fields, stream: true }, upstream);
    expect(sent.stream).toBe(true);
    expect(reply.headers.get("Content-Type")).toContain("text/event-stream");
    const output = await reply.text();
    expect(output.match(/^event: .+$/gm)).toEqual(events.map(event => `event: ${event.type}`));
    expect(output).toContain('"OK"');
    expect(output).not.toContain("chat.completion.chunk");
  });
});
