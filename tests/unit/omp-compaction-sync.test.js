import { afterEach, expect, it, vi } from "vitest";
import extension from "../../integrations/9router-usage/omp.js";

const base = "https://router.example/proxy/v1";
const chat = { id: "cx/model", provider: "9router", api: "openai-completions", baseUrl: base,
  contextWindow: 200000, compat: { disableStrictTools: true }, name: "My model" };
const responses = { supported: true, protocol: "openai-responses", endpoint: "/v1/responses/compact",
  streaming: true, trigger: true, automatic: false };
const messages = { supported: true, protocol: "anthropic-messages", endpoint: "/v1/messages",
  streaming: true, trigger: false, automatic: false };
const disabled = { supported: false, protocol: null, endpoint: null, streaming: false, trigger: false, automatic: false };
const row = (id, compaction) => ({ id, capabilities: { compaction } });
const listing = (...data) => Response.json({ data });

function session(model = chat) {
  const events = new Map(), commands = new Map();
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const ctx = {
    model,
    modelRegistry: {
      getProviderBaseUrl: provider => provider === "9router" ? `${base}/` : undefined,
      getApiKey: vi.fn(async active => active.provider === "9router" ? "private-key" : undefined),
    },
    ui: { notify: vi.fn() },
  };
  const setModel = vi.fn(async next => { ctx.model = next; return true; });
  const registerProvider = vi.fn();
  extension({ registerProvider, setModel,
    on: (name, listener) => events.set(name, listener),
    registerCommand: (name, command) => commands.set(name, command),
  });
  return { ctx, request, setModel, registerProvider,
    emit: type => events.get(type)({ type }, ctx),
    refresh: () => commands.get("9router-sync").handler("", ctx),
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

it("picks up gateway changes on the next due prompt without YAML overrides or a sync command", async () => {
  const { ctx, request, emit } = session();
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  try {
    request.mockResolvedValueOnce(listing(row(chat.id, disabled)))
      .mockResolvedValueOnce(listing(row(chat.id, responses)))
      .mockResolvedValueOnce(listing(row(chat.id, disabled)));
    await emit("session_start");
    expect(ctx.model.remoteCompaction.enabled).toBe(false);
    clock.mockReturnValue(300000);
    await emit("before_agent_start");
    expect(ctx.model).toMatchObject({ api: "openai-responses", remoteCompaction: { enabled: true, v2StreamingEnabled: true } });
    clock.mockReturnValue(600000);
    await emit("before_agent_start");
    expect(ctx.model).toMatchObject({ api: chat.api, remoteCompaction: { enabled: false } });
  } finally {
    clock.mockRestore();
  }
});

it("uses the selected model's exact route and refreshes V2, V1 and local mode without replacing the user's roster", async () => {
  const { ctx, request, setModel, registerProvider, emit, refresh } = session();
  request.mockResolvedValueOnce(listing(row("other/model", disabled), row(chat.id, responses)))
    .mockResolvedValueOnce(listing(row(chat.id, { ...responses, trigger: false })))
    .mockResolvedValueOnce(listing(row(chat.id, disabled)))
    .mockResolvedValueOnce(listing(row(chat.id, responses)));
  await emit("session_start");
  expect(request).toHaveBeenCalledWith(`${base}/models`, expect.objectContaining({
    headers: expect.objectContaining({ Authorization: "Bearer private-key" }), redirect: "error", signal: expect.any(AbortSignal),
  }));
  expect(ctx.model).toMatchObject({ ...chat, api: "openai-responses", remoteCompaction: {
    enabled: true, api: "openai-responses", endpoint: `${base}/responses/compact`, v2StreamingEnabled: true,
  } });
  await emit("before_agent_start");
  expect(request).toHaveBeenCalledTimes(1);
  await refresh();
  expect(ctx.model.remoteCompaction).toMatchObject({ enabled: true, v2StreamingEnabled: false });
  await refresh();
  expect(ctx.model).toEqual({ ...chat, remoteCompaction: { enabled: false, v2StreamingEnabled: false } });
  await refresh();
  expect(ctx.model.remoteCompaction.v2StreamingEnabled).toBe(true);
  expect(registerProvider).toHaveBeenCalledTimes(1);
  expect(JSON.stringify([ctx.ui.notify.mock.calls, registerProvider.mock.calls, setModel.mock.calls])).not.toContain("private-key");
});

it("reconciles switches before the next prompt, using the Messages root but the provider's /v1 discovery URL", async () => {
  const { ctx, request, emit, refresh, setModel } = session({ ...chat, provider: "another" });
  await emit("session_start");
  expect(ctx.modelRegistry.getApiKey).not.toHaveBeenCalled();
  ctx.model = { ...chat, id: "anthropic/claude" };
  request.mockResolvedValueOnce(listing(row(chat.id, responses), row(ctx.model.id, messages)))
    .mockResolvedValueOnce(listing(row(ctx.model.id, messages)));
  await emit("before_agent_start");
  expect(ctx.model).toMatchObject({ api: "anthropic-messages", baseUrl: "https://router.example/proxy",
    compat: { disableStrictTools: true, supportsServerCompaction: true },
    remoteCompaction: { enabled: true, api: "anthropic-messages", v2StreamingEnabled: false } });
  await refresh();
  expect(request.mock.calls[1][0]).toBe(`${base}/models`);
  expect(setModel).toHaveBeenCalledTimes(1);
});

it.each([
  { ...responses, endpoint: "https://untrusted.example/compact" },
  { ...responses, protocol: "unknown" },
  { ...disabled, supported: true, automatic: true },
])("does not enable remote compaction for unknown or in-band-only metadata: %o", async caps => {
  const { ctx, request, emit } = session();
  request.mockResolvedValueOnce(listing(row(chat.id, caps)));
  await emit("session_start");
  expect(ctx.model).toEqual({ ...chat, remoteCompaction: { enabled: false, v2StreamingEnabled: false } });
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  { baseUrl: "https://different.example/v1" },
  { baseUrl: "https://router.example/other-tenant/v1" },
  { api: "openai-images" },
  { remoteCompaction: { enabled: false } },
  { remoteCompaction: { enabled: true, endpoint: "https://custom.example/compact" } },
])("leaves unrelated routes and explicit settings alone: %o", async fields => {
  const { ctx, request, setModel, emit } = session({ ...chat, ...fields });
  await emit("session_start");
  expect(ctx.modelRegistry.getApiKey).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();
});

it("does not apply a late discovery result to a new selection or expose discovery errors", async () => {
  const { ctx, request, setModel, emit, refresh } = session();
  request.mockImplementationOnce(async () => {
    ctx.model = { ...chat, provider: "other" };
    return listing(row(chat.id, responses));
  }).mockRejectedValueOnce(new Error("private-key"));
  await emit("session_start");
  expect(ctx.model.provider).toBe("other");
  ctx.model = chat;
  await refresh();
  expect(setModel).not.toHaveBeenCalled();
  expect(ctx.ui.notify).toHaveBeenCalledWith(expect.not.stringContaining("private-key"), "warning");
});

it("continues to report usage on hosts without a session model registry", async () => {
  const { ctx, emit, request, registerProvider } = session();
  delete ctx.modelRegistry;
  await emit("session_start");
  expect(request).not.toHaveBeenCalled();
  const [, { usage }] = registerProvider.mock.calls[0];
  const result = await usage.fetchUsage({ baseUrl: base, provider: "9router", credential: { type: "api_key", apiKey: "private-key" } },
    { fetch: async () => Response.json({ data: { local_quotas: [{ id: "monthly", name: "Monthly", type: "usd", used: 1, total: 4 }] } }) });
  expect(result.limits[0].amount).toMatchObject({ usedFraction: 0.25, remaining: 3 });
});

it("refreshes only 9router usage even when the model opts out of compaction", async () => {
  const { ctx, request, refresh, emit } = session({ ...chat, remoteCompaction: { enabled: false } });
  let cached = true;
  const usage = {
    invalidate: vi.fn(async provider => { if (provider === "9router") cached = false; }),
    reports: vi.fn(async ({ provider, baseUrlResolver }) => {
      expect(cached).toBe(false);
      expect(baseUrlResolver(provider)).toBe(`${base}/`);
      cached = true;
      return [{ provider, limits: [{}, {}] }];
    }),
  };
  ctx.modelRegistry.authStorage = { usage };
  await refresh();
  expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("2 balances"), expect.any(String));
  expect(request).not.toHaveBeenCalled();
  ctx.hasUI = true;
  await emit("agent_end");
  expect(cached).toBe(false);
  expect(usage.reports).toHaveBeenCalledTimes(1);
  ctx.model = { ...chat, provider: "other" };
  await emit("agent_end");
  expect(usage.invalidate.mock.calls).toEqual([["9router"], ["9router"]]);
});

it("retains a successful compaction refresh when the usage endpoint fails without exposing credentials", async () => {
  const { ctx, request, refresh } = session();
  ctx.modelRegistry.authStorage = { usage: {
    invalidate: async () => {}, reports: async () => { throw new Error("private-key"); },
  } };
  request.mockResolvedValueOnce(listing(row(chat.id, responses)));
  await refresh();
  expect(ctx.model.remoteCompaction.enabled).toBe(true);
  expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("usage: not updated"), "warning");
  expect(JSON.stringify(ctx.ui.notify.mock.calls)).not.toContain("private-key");
});
