import { afterEach, expect, it, vi } from "vitest";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getRemainingPercentage, parseQuotaData } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
const proxy = { connectionProxyEnabled: true };
function usage(provider, data, status = 200) {
  proxyAwareFetch.mockResolvedValueOnce(Response.json(data, { status }));
  return getUsageForProvider({ provider, apiKey: "key" }, proxy);
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("keeps Sail organization credit separate from spend, using the plan-limited range and fractional cents", async () => {
  const result = await usage("sail", {
    available: true, balance: 73795.09, period_spend: 105392.94, product_spend: { inference: 87200.31 },
    range: "30d", effective_range: "7d", plan_limited: true, total_requests: 1200, tokens: { total: 34567 },
  });
  expect(proxyAwareFetch).toHaveBeenCalledWith("https://api.sailresearch.com/v2/usage/summary?range=30d",
    expect.objectContaining({ headers: { Authorization: "Bearer key" } }), proxy);
  const [credit] = parseQuotaData("sail", result);
  expect(credit).toMatchObject({ isCreditBalance: true, used: 0, currency: "USD" });
  expect(credit.total).toBeCloseTo(737.9509, 6);
  expect(result.message).toMatch(/7d.*\$1053\.93.*\$872\.00.*1,200.*34,567/);
});

it.each([{ available: false }, { has_metronome_customer: false }, { balance_unavailable: true }])(
  "does not turn Sail billing placeholders into balances: %j", async flags => {
    const result = await usage("sail", { ...flags, balance: 0, period_spend: 0 });
    expect(result.quotas).toBeUndefined();
    expect(result.message).toMatch(/unavailable/);
  },
);

it("retains reported Sail spend when only the balance lookup failed, and respects an actual zero", async () => {
  const unavailable = await usage("sail", { balance_unavailable: true, balance: 0, period_spend: 150 });
  expect(unavailable.message).toContain("$1.50");
  const empty = await usage("sail", { balance: 0, empty: true });
  expect(parseQuotaData("sail", empty)[0]).toMatchObject({ isCreditBalance: true, total: 0 });
});

it("shows Inference Pass percent and USD windows separately without inventing in-flight counts", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-31T23:59:00Z"));
  const result = await usage("inference-net", {
    object: "plan_usage", plan: { plan: "pro" },
    allowances: [{ id: "usage", window: "week", used_percent: 42.5, resets_at: "2027-01-05T00:00:00Z" }],
    overage: { enabled: true, spent_usd: 12.5, cap_usd: 25 }, in_flight: { limit: 2, in_use: null },
  });
  expect(proxyAwareFetch).toHaveBeenCalledWith("https://api.inference.net/v1/usage",
    expect.objectContaining({ headers: { Authorization: "Bearer key" } }), proxy);
  const rows = parseQuotaData("inference-net", result);
  expect(rows).toMatchObject([
    { unit: "%", used: 42.5, total: 100, resetAt: "2027-01-05T00:00:00.000Z" },
    { unit: "USD", used: 12.5, total: 25, resetAt: "2027-01-01T00:00:00.000Z" },
  ]);
  expect(rows.map(getRemainingPercentage)).toEqual([100 - Math.round(42.5), 50]);
});

it("directs no-plan keys to billing rather than claiming a prepaid quota", async () => {
  const result = await usage("inference-net", { error: { code: "no_plan" } }, 404);
  expect(result.quotas).toBeUndefined();
  expect(result.message).toContain("https://inference.net/dashboard/billing/");
});
