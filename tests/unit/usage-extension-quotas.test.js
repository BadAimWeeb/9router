import { afterEach, expect, it, vi } from "vitest";
import omp from "../../integrations/9router-usage/omp.js";
import pi from "../../integrations/9router-usage/pi.js";
import { readBalances } from "../../integrations/9router-usage/quotas.js";

const baseUrl = "https://gateway.example/prefix/v1";
const credential = { type: "api_key", apiKey: "test-key" };
const reset = "2030-01-02T00:00:00.000Z";
const response = () => Response.json({ data: {
  local_quotas: [], usage: 2,
  upstream_quotas: {
    mode: "anonymized-aggregate",
    aggregated: [{ provider: "codex", label: "codex (2)", quotas: { weekly: { used: 10, total: 200 } } }],
    connections: [
      { provider: "openrouter", id: "conn-abc", name: "conn-abc", quotas: {
        weekly: { used: 3, total: 8, unit: "requests", resetAt: reset },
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
    { label: "Upstream · codex (2) · weekly", amount: { unit: "unknown", usedFraction: 0.05 } },
    { label: "Upstream · openrouter · conn-abc · weekly", amount: { unit: "requests", remaining: 5 }, window: { resetsAt: Date.parse(reset) } },
    { label: "Upstream · openrouter · conn-abc · credits", amount: { unit: "usd", remaining: 9 } },
    { label: "Upstream · cloudflare · conn-def · daily (neurons)", amount: { unit: "unknown", used: 30, limit: 500 } },
  ]);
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
  expect(message).not.toMatch(/tokens|test-key/);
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
