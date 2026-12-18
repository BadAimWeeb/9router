import { afterEach, expect, it, vi } from "vitest";
import omp from "../../integrations/9router-usage/omp.js";
import pi from "../../integrations/9router-usage/pi.js";
import { readBalances } from "../../integrations/9router-usage/quotas.js";

const baseUrl = "https://gateway.example/prefix/v1";
const credential = { type: "api_key", apiKey: "test-key" };
const reset = "2030-01-02T00:00:00.000Z";
const refill = "2030-01-01T00:00:00.000Z";
const response = () => Response.json({ data: {
  local_quotas: [], usage: 2,
  upstream_quotas: {
    mode: "anonymized-aggregate",
    aggregated: [{ provider: "codex", label: "codex (2)", quotas: { weekly: {
      used: 10, total: 200, nextReplenishment: { at: refill, amount: 4 },
    } } }],
    connections: [
      { provider: "openrouter", id: "conn-abc", name: "conn-abc", quotas: {
        weekly: { used: 3, total: 8, unit: "requests", resetAt: reset, nextReplenishment: { at: refill, amount: 2 } },
        credits: { used: 0, total: 9, isCreditBalance: true, currency: "USD" },
      } },
      { provider: "cloudflare", id: "conn-def", name: "conn-def", quotas: {
        daily: { used: 30, total: 500, unit: "neurons" },
      } },
    ],
    errors: [{ connectionId: "conn-ghi", provider: "github", error: "unavailable" }],
  },
} });

afterEach(() => vi.unstubAllGlobals());

it("renders independent upstream windows, units, credits and partial failures alongside spend in omp", async () => {
  const registerProvider = vi.fn();
  omp({ registerProvider });
  const { usage } = registerProvider.mock.calls[0][1];
  const fetch = vi.fn(response);
  const report = await usage.fetchUsage({ baseUrl, provider: "9router", credential }, { fetch });
  expect(fetch).toHaveBeenCalledExactlyOnceWith("https://gateway.example/prefix/api/v1/key", expect.objectContaining({ redirect: "error" }));
  expect(report.limits).toMatchObject([
    { label: "Spend", amount: { unit: "usd", used: 2 } },
    { label: "Next refill: +4 (2%) · Upstream · codex (2) · weekly", amount: { unit: "unknown", usedFraction: 0.05 },
      notes: [expect.stringContaining("Upstream · codex (2) · weekly: Next refill: +4 (2%) at")] },
    { label: "Next refill: +2 requests (25%) · Upstream · openrouter · conn-abc · weekly", amount: { unit: "requests", remaining: 5 },
      window: { resetsAt: Date.parse(refill), resetLabel: "replenishes" }, notes: [expect.stringContaining(`window resets ${new Date(reset).toLocaleString()}`)] },
    { label: "Upstream · openrouter · conn-abc · credits", amount: { unit: "usd", remaining: 9 } },
    { label: "Upstream · cloudflare · conn-def · daily (neurons)", amount: { unit: "unknown", used: 30, limit: 500 } },
  ]);
  expect(report.limits[1].window).toMatchObject({ resetsAt: Date.parse(refill), resetLabel: "replenishes" });
  expect(report.limits[3].amount.usedFraction).toBeUndefined();
  expect(report.limits[1].id).not.toBe(report.limits[2].id);
  expect(report.notes[0]).toContain("unavailable");
  expect(JSON.stringify(report)).not.toContain(credential.apiKey);
});

it("does not describe provider requests as tokens or a wallet as a spending limit in pi", async () => {
  const registerCommand = vi.fn();
  pi({ registerCommand });
  vi.stubGlobal("fetch", vi.fn(response));
  const notify = vi.fn();
  await registerCommand.mock.calls[0][1].handler("", {
    ui: { notify }, model: { provider: "9router", baseUrl },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: credential.apiKey }) },
  });
  const [message, level] = notify.mock.calls[0];
  expect(level).toBe("info");
  expect(message).toContain("Spend: $2");
  expect(message).toContain("weekly: 3 requests / 8 requests");
  expect(message).toContain("credits: $9 remaining");
  expect(message).toContain("daily (neurons): 30 / 500");
  expect(message).toContain(`Next refill: +4 (2%) at ${new Date(refill).toLocaleString()}`);
  expect(message).toContain(`resets ${new Date(reset).toLocaleString()} · Next refill: +2 requests (25%) at ${new Date(refill).toLocaleString()}`);
  expect(message).not.toMatch(/tokens|test-key/);
});

it("labels coincident partial refills as replenishment and ignores malformed events", async () => {
  const registerProvider = vi.fn();
  omp({ registerProvider });
  const { usage } = registerProvider.mock.calls[0][1];
  const data = { usage: 0, upstream_quotas: { aggregated: [{ provider: "synthetic", label: "synthetic (2)", quotas: {
    Weekly: { used: 30, total: 200, unit: "%", resetAt: reset, nextReplenishment: { at: reset, amount: 2 } },
    Daily: { used: 30, total: 200, resetAt: reset, nextReplenishment: { at: "invalid", amount: 3 } },
  } }] } };
  const fetch = vi.fn(() => Response.json({ data }));
  const { limits: [, weekly, daily] } = await usage.fetchUsage({ baseUrl, provider: "9router", credential }, { fetch });
  expect(weekly).toMatchObject({
    window: { resetsAt: Date.parse(reset), resetLabel: "replenishes" },
    notes: [`Upstream · synthetic (2) · Weekly: Next refill: +2 (1%) at ${new Date(reset).toLocaleString()}`],
  });
  expect(daily).not.toHaveProperty("notes");
  expect(daily.window).not.toHaveProperty("resetLabel");
});

it("keeps local limits on upstream failure without a second request", async () => {
  const fetch = vi.fn(() => Response.json({ data: {
    local_quotas: [{ id: "base", name: "Local", type: "tokens", used: 11, total: 30 }],
    upstream_quotas: { mode: "full", error: "unavailable" },
  } }));
  expect(await readBalances(baseUrl, credential.apiKey, fetch)).toMatchObject([
    { id: "base", used: 11, total: 30 }, { unavailable: true },
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps an exhausted weekly account out of another account's session and the active model's limits", async () => {
  const registerProvider = vi.fn();
  omp({ registerProvider });
  const { usage } = registerProvider.mock.calls[0][1];
  const fetch = async () => Response.json({ data: {
    local_quotas: [{ id: "base", name: "Key cap", mode: "hard", type: "usd", used: 3, total: 10 }],
    upstream_quotas: { connections: [
      { provider: "codex", id: "a", name: "Same name", quotas: { weekly: { used: 100, total: 100, resetAt: reset } } },
      { provider: "codex", id: "b", name: "Same name", quotas: { session: { used: 0, total: 100, resetAt: "2030-01-01T00:00:00Z" } } },
    ] },
  } });
  const { limits } = await usage.fetchUsage({ baseUrl, provider: "9router", credential }, { fetch });
  const [cap, weekly, session] = limits;
  expect(weekly.amount.remainingFraction).toBe(0);
  expect(session.amount.remainingFraction).toBe(1);
  expect(weekly.scope.modelId).toBeTruthy();
  expect(session.scope.modelId).not.toBe(weekly.scope.modelId);
  expect(limits.filter(l => !l.scope.modelId || l.scope.modelId === "cx/gpt-5.4")).toEqual([cap]);
  expect(cap.scope.shared).toBe(true);
});

it("does not let spent fallback or conditional budgets veto a different local balance", async () => {
  const registerProvider = vi.fn();
  omp({ registerProvider });
  const { usage } = registerProvider.mock.calls[0][1];
  const fetch = async () => Response.json({ data: { local_quotas: [
    { id: "first", name: "First", mode: "weighted", type: "usd", used: 5, total: 5 },
    { id: "second", name: "Second", mode: "weighted", type: "usd", used: 0, total: 5 },
    { id: "limited", name: "Conditional", mode: "hard", conditional: true, type: "usd", used: 5, total: 5 },
  ] } });
  const { limits } = await usage.fetchUsage({ baseUrl, provider: "9router", credential }, { fetch });
  expect(limits.every(l => l.scope.modelId && !l.scope.shared)).toBe(true);
  expect(new Set(limits.map(l => l.scope.modelId)).size).toBe(3);
});
