import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", async importOriginal => ({ ...await importOriginal(), proxyAwareFetch: upstream }));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-compact-"));
let db, compact, responses, messages, owner, account;
const checkpoint = { type: "compaction", id: "cmp_test", encrypted_content: "opaque==" };
const usage = { input_tokens: 23, output_tokens: 5, input_tokens_details: { cached_tokens: 7 }, total_tokens: 28 };
const result = { object: "response.compaction", id: "resp_short", created_at: 300, output: [{ role: "user", content: "retain" }, checkpoint], usage };
const request = (body, key = owner.key, endpoint = "responses/compact", headers = {}) => new Request(`http://localhost/v1/${endpoint}`, {
  method: "POST", headers: { ...(key && { Authorization: `Bearer ${key}` }), "Content-Type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const sent = index => JSON.parse(upstream.mock.calls[index][1].body);
const input = [{ role: "user", content: "remember blue" }, { role: "assistant", content: "ok" }];
const api = { model: "openai/gpt-5.4", input };
const sse = (payload) => new Response(`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: payload })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", dir);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  compact = await import("@/app/api/v1/responses/compact/route.js");
  responses = await import("@/app/api/v1/responses/route.js");
  messages = await import("@/app/api/v1/messages/route.js");
  await db.updateSettings({ requireApiKey: true });
  owner = await db.createApiKey("Owner", "test");
  const connect = (provider, providerSpecificData) => db.createProviderConnection({
    provider, authType: "apikey", name: provider, apiKey: `upstream-${provider}`, providerSpecificData,
  });
  account = await connect("openai", { project: "p", organization: "o" });
  await db.createProviderConnection({ provider: "codex", authType: "oauth", name: "codex", accessToken: "oauth-codex",
    providerSpecificData: { chatgptAccountId: "workspace" } });
  await connect("azure", { azureEndpoint: "https://tenant.openai.azure.com/", deployment: "custom-gpt" });
  for (const provider of ["anthropic", "xai", "vercel-ai-gateway", "openrouter", "deeprelay", "nanogpt-payg", "nanogpt"]) await connect(provider);
  for (const apiType of ["responses", "chat"]) {
    const node = await db.createProviderNode({ id: `openai-compatible-${apiType}-test`, type: "openai-compatible", prefix: `custom-${apiType}`, apiType, name: apiType, baseUrl: "https://custom.example/v1/" });
    await connect(node.id, { apiType, baseUrl: node.baseUrl });
  }
  await db.updateSettings({ compactionOverrides: { "openai-compatible-responses-test/team/model": true } });
});
beforeEach(() => { upstream.mockReset().mockImplementation(async () => Response.json(result)); });
afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("preserves compacted items and exact counters, charges once and applies the next hard cap", async () => {
  const limited = await db.createApiKey("Capped", "test", { limit: { mode: "hard", type: "tokens", value: 28, reset: "never" } });
  const body = { ...api, instructions: "keep details", prompt_cache_key: "cache", stream: false, store: false, _compact: true };
  const response = await compact.POST(request(body, limited.key));
  expect(await response.json()).toEqual(result);
  const [url, options] = upstream.mock.calls[0];
  expect(url).toBe("https://api.openai.com/v1/responses/compact");
  expect(options.headers).toMatchObject({ Authorization: "Bearer upstream-openai", "OpenAI-Organization": "o", "OpenAI-Project": "p", Accept: "application/json" });
  expect(sent(0)).toEqual({ model: "gpt-5.4", input, instructions: "keep details", prompt_cache_key: "cache" });
  expect((await compact.POST(request(api, limited.key))).status).toBe(429);
  expect(upstream).toHaveBeenCalledTimes(1);
  const history = await db.getUsageHistory({ provider: "openai" });
  expect(history.at(-1)).toMatchObject({ endpoint: "/v1/responses/compact", tokens: { prompt_tokens: 23, completion_tokens: 5, cached_tokens: 7 } });
});

it("uses request-local Codex routing, OAuth and session headers without forcing SSE or changing normal turns", async () => {
  const body = { model: "cx/gpt-6.2-sol-1m", input: "remember", instructions: "stay concise", parallel_tool_calls: false };
  const response = await compact.POST(request(body, owner.key, "compact", { session_id: "session-compact" }));
  expect(await response.json()).toEqual(result);
  expect(upstream.mock.calls[0][0]).toBe("https://chatgpt.com/backend-api/codex/responses/compact");
  expect(upstream.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer oauth-codex", "ChatGPT-Account-ID": "workspace", session_id: "session-compact", Accept: "application/json" });
  expect(upstream.mock.calls[0][1].headers).not.toHaveProperty("x-openai-internal-codex-responses-lite");
  expect(sent(0)).toEqual({ ...body, model: "gpt-6.2-sol", input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "remember" }] }] });
  upstream.mockResolvedValueOnce(sse({ id: "resp_turn", output: [checkpoint], usage, status: "completed" }));
  const follow = await responses.POST(request({ model: "cx/gpt-6.2-sol", input: [checkpoint, ...input], stream: false }, owner.key, "responses", { session_id: "next-turn" }));
  expect((await follow.json()).output).toEqual([checkpoint]);
  expect(upstream.mock.calls[1][0]).toBe("https://chatgpt.com/backend-api/codex/responses");
  expect(upstream.mock.calls[1][1].headers.session_id).toBe("next-turn");
  expect(sent(1).input).toContainEqual(checkpoint);
});

it("uses a native Codex trigger only when the standalone operation is absent", async () => {
  upstream.mockResolvedValueOnce(new Response(null, { status: 405 })).mockResolvedValueOnce(sse({ id: "resp_trigger", output: [checkpoint], status: "completed", usage }));
  const response = await compact.POST(request({ ...api, model: "codex/gpt-5.4" }));
  expect(await response.json()).toMatchObject({ object: "response.compaction", output: [checkpoint], usage });
  expect(upstream.mock.calls[1][0]).toBe("https://chatgpt.com/backend-api/codex/responses");
  expect(sent(1).input.at(-1)).toEqual({ type: "compaction_trigger" });
});

it.each([
  ["azure/gpt-5.4", "https://tenant.openai.azure.com/openai/v1/responses", "custom-gpt"],
  ["xai/grok-4.7", "https://api.x.ai/v1/responses", "grok-4.7"],
  ["vercel-ai-gateway/openai/gpt-5.4", "https://ai-gateway.vercel.sh/v1/responses", "openai/gpt-5.4"],
  ["custom-responses/team/model", "https://custom.example/v1/responses", "team/model"],
  ["openai/gpt-5.4", "https://api.openai.com/v1/responses", "gpt-5.4"],
])("compacts and replays %s without pivoting via Chat Completions", async (model, endpoint, upstreamModel) => {
  const response = await compact.POST(request({ model, input }));
  expect(await response.json()).toEqual(result);
  expect(upstream.mock.calls[0][0]).toBe(`${endpoint}/compact`);
  expect(sent(0).model).toBe(upstreamModel);
  if (model.startsWith("azure/")) expect(upstream.mock.calls[0][1].headers["api-key"]).toBe("upstream-azure");
  const replay = [...result.output, { type: "configuration_update", reasoning: { effort: "low" } }, { role: "user", content: "Next" }];
  upstream.mockResolvedValueOnce(Response.json({ object: "response", id: "resp_next", output: [checkpoint], usage }));
  const next = await responses.POST(request({ model, input: replay, stream: false }, owner.key, "responses"));
  expect(next.status).toBe(200);
  expect(upstream.mock.calls[1][0]).toBe(endpoint);
  expect(sent(1)).toMatchObject({ model: upstreamModel, input: replay });
});

it("does not advertise or forward DeepRelay native compaction, even with an override", async () => {
  const { getCompactionCapability } = await import("open-sse/providers/compaction.js");
  expect(getCompactionCapability("deeprelay", "gpt-5.4", { override: true }).supported).toBe(false);
  expect((await compact.POST(request({ model: "dr/gpt-5.4", input }))).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});

it.each(["openai/gpt-5.4", "openrouter/openai/gpt-5.4[azure]", "nanogpt-payg/openai/gpt-5.4"])("keeps %s threshold compaction on Responses", async model => {
  const context_management = [{ type: "compaction", compact_threshold: 200000 }];
  upstream.mockResolvedValueOnce(Response.json({ object: "response", output: [checkpoint], usage }));
  if (model.startsWith("nanogpt-payg/")) upstream.mockReset().mockImplementation(async url => {
    if (url.endsWith("/models?detailed=true")) return Response.json({ data: [{ id: "openai/gpt-5.4" }] });
    if (url.endsWith("/api-keys/current")) return Response.json({ status: "active", budget_diagnostics: { effective_billing_mode: "payg_only" } });
    return Response.json({ object: "response", output: [checkpoint], usage });
  });
  const response = await responses.POST(request({ model, input, context_management }, owner.key, "responses"));
  const nano = model.startsWith("nanogpt-payg/");
  const call = nano ? upstream.mock.calls.findIndex(c => c[0].endsWith("/responses")) : 0;
  expect((await response.json()).output).toEqual([checkpoint]);
  expect(upstream.mock.calls[call][0]).toMatch(/\/v1\/responses$/);
  expect(sent(call)).toMatchObject({ context_management, input, stream: false, store: false });
  if (model.startsWith("openrouter/")) expect(sent(0).provider).toEqual({ only: ["azure"], allow_fallbacks: false });
  if (nano) {
    expect(upstream.mock.calls[call][0]).toBe("https://api.nano-gpt.com/api/v1/responses");
    expect(sent(call)).toMatchObject({ model: "openai/gpt-5.4", billing_mode: "paygo" });
    expect(sent(call)).not.toHaveProperty("messages");
  }
});

it("keeps stored history bound to its original owner and account", async () => {
  const { saveAsyncResource } = await import("@/sse/services/asyncProvider.js");
  const row = await saveAsyncResource({ key: owner }, "response", account, "resp_upstream", { model: "gpt-5.4" });
  const body = { model: api.model, previous_response_id: row.id };
  const other = await db.createApiKey("Other", "test");
  expect((await compact.POST(request(body, other.key))).status).toBe(404);
  expect((await compact.POST(request({ ...body, model: "cx/gpt-5.4" }))).status).toBe(400);
  upstream.mockResolvedValueOnce(Response.json({ ...result, previous_response_id: "resp_upstream" }));
  expect((await (await compact.POST(request(body))).json()).previous_response_id).toBe(row.id);
  expect(sent(0).previous_response_id).toBe("resp_upstream");
  expect(upstream).toHaveBeenCalledTimes(1);
});

it("rejects malformed, unowned, unsupported, expired and restricted requests before dispatch", async () => {
  const restricted = await db.createApiKey("Restricted", "test");
  await db.updateApiKey(restricted.id, { access: { restricted: true, allow: ["openai/other"] } });
  expect((await compact.POST(request(api, restricted.key))).status).toBe(403);
  await db.updateApiKey(restricted.id, { expiresAt: "2000-01-01T00:00:00Z" });
  expect((await compact.POST(request(api, restricted.key))).status).toBe(401);
  expect((await compact.POST(request(api, null))).status).toBe(401);
  for (const invalid of ["{", null, [], {}, { model: api.model }, { ...api, input: [] }, { ...api, stream: true },
    { ...api, previous_response_id: "resp_foreign" }, { ...api, input: [{ type: "item_reference", id: "msg_other" }] },
    { ...api, model: "anthropic/claude-sonnet-4-6" }, { ...api, model: "custom-chat/team/model" }]) {
    expect((await compact.POST(request(invalid))).status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
});

it("preserves rate limits without leaking provider content or billing invalid replies", async () => {
  const key = await db.createApiKey("Errors", "test");
  upstream.mockResolvedValueOnce(new Response("private detail", { status: 429, headers: { "retry-after": "40" } }))
    .mockResolvedValueOnce(Response.json({ object: "response", output: [], usage }));
  const res = await compact.POST(request({ ...api, model: "cx/gpt-5.4" }, key.key));
  expect(res.status).toBe(429);
  expect(res.headers.get("retry-after")).toBe("40");
  expect(await res.text()).not.toContain("private detail");
  expect((await compact.POST(request(api, key.key))).status).toBe(502);
  expect(await db.getApiKeyPeriodUsage(key.key, "never")).toEqual({ cost: 0, tokens: 0 });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("preserves signed Claude blocks and counts billed compaction iterations exactly once", async () => {
  const { extractUsage } = await import("open-sse/utils/usageTracking.js");
  const { extractUsageFromResponse } = await import("open-sse/handlers/chatCore/requestDetail.js");
  const { BedrockExecutor } = await import("open-sse/executors/bedrock.js");
  const block = { type: "compaction", content: "Summary", signature: "opaque" };
  const usage = { input_tokens: 0, output_tokens: 0, iterations: [{ type: "compaction", input_tokens: 200, output_tokens: 8 }] };
  const compacted = { type: "message", role: "assistant", content: [block], stop_reason: "compaction", usage };
  const body = { model: "anthropic/claude-sonnet-4-6", max_tokens: 500, messages: input, compaction: { type: "summarize" } };
  upstream.mockImplementation(async () => Response.json(compacted));
  const invoke = async payload => (await messages.POST(request(payload, owner.key, "messages"))).json();
  expect(await invoke(body)).toMatchObject(compacted);
  expect(upstream.mock.calls[0][1].headers["Anthropic-Beta"]).toContain("compact-2026-09-04");
  expect(sent(0).compaction).toEqual(body.compaction);
  const replay = { ...body, compaction: undefined, messages: [{ role: "assistant", content: [block] }, input[0]] };
  await invoke(replay);
  expect(sent(1).messages[0].content).toEqual([block]);
  expect(upstream.mock.calls[1][1].headers["Anthropic-Beta"]).toContain("compact-2026-09-04");
  const context_management = { edits: [{ type: "compact_20260112" }] };
  await invoke({ ...body, compaction: undefined, context_management });
  expect(sent(2).context_management).toEqual(context_management);
  expect(upstream.mock.calls[2][1].headers["Anthropic-Beta"]).toContain("compact-2026-01-12");
  const bedrock = new BedrockExecutor();
  expect(bedrock.transformRequest("anthropic.claude-sonnet-4-6", body, false, {})).toMatchObject({ anthropic_beta: ["compact-2026-09-04"], compaction: body.compaction });
  expect(extractUsageFromResponse(compacted)).toMatchObject({ prompt_tokens: 200, completion_tokens: 8 });
  const message = { type: "message", input_tokens: 15, output_tokens: 2 };
  expect(extractUsage({ type: "message_delta", usage: { ...message, iterations: [...usage.iterations, message] } })).toMatchObject({ prompt_tokens: 215, completion_tokens: 10 });
});

it("enforces model opt-outs across standalone, trigger, threshold, async and signed Messages requests", async () => {
  const settings = await import("@/app/api/models/compaction/route.js");
  const edit = (provider, model, enabled) => settings.PATCH(request({ provider, model, enabled }));
  const claude = "claude-sonnet-4-6";
  const blocked = [["openai", "gpt-5.4"], ["codex", "gpt-6.2-sol-1m"], ["anthropic", claude]];
  try {
    for (const [provider, model] of blocked) expect((await edit(provider, model, false)).status).toBe(200);
    for (const model of ["openai/gpt-5.4", "openai/gpt-5.4(high)", "cx/gpt-6.2-sol[1m]"]) {
      expect((await compact.POST(request({ model, input }))).status).toBe(400);
      expect((await responses.POST(request({ model, input: [...input, { type: "compaction_trigger" }] }, owner.key, "responses"))).status).toBe(400);
    }
    const context_management = [{ type: "compaction", compact_threshold: 100000 }];
    for (const background of [false, true]) {
      const res = await responses.POST(request({ ...api, context_management, background }, owner.key, "responses"));
      expect((await res.json()).error.message).toMatch(/compaction is disabled/);
    }
    expect((await messages.POST(request({ model: `anthropic/${claude}`, messages: input, max_tokens: 100,
      compaction: { type: "summarize" } }, owner.key, "messages"))).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
    expect((await compact.POST(request({ model: "cx/gpt-6.2-sol", input }))).status).toBe(200);
  } finally {
    for (const [provider, model] of blocked) await edit(provider, model, null);
  }
});

it("does not dispatch unsupported modes or change providers for opaque checkpoints", async () => {
  await db.createCombo({ name: "switching", models: ["openai/gpt-5.4", "cx/gpt-6.2-sol"] });
  const post = body => responses.POST(request(body, owner.key, "responses"));
  expect((await post({ model: "switching", input: [checkpoint, ...input] })).status).toBe(400);
  expect((await post({ model: "xai/grok-4.7", input: [...input, { type: "compaction_trigger" }] })).status).toBe(400);
  for (const model of ["openrouter/openai/gpt-5.4", "nanogpt-payg/openai/gpt-5.4"]) expect((await compact.POST(request({ ...api, model }))).status).toBe(400);
  expect((await post({ model: "nanogpt/openai/gpt-5.4", input, context_management: [{ type: "compaction", compact_threshold: 200000 }] })).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});
