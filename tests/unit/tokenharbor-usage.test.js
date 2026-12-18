import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { USAGE_APIKEY_PROVIDERS, USAGE_SUPPORTED_PROVIDERS } from "@/shared/constants/providers.js";
import { getRemainingPercentage, parseQuotaData } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const provider = "tokenharbor";
const connection = { provider, apiKey: " thk_live_fixture " };
const active = {
  plan_name: "Office Pass",
  on_plan: true,
  plan_used_pct: 37,
  plan_exhausted: false,
  used_pct: 12,
  exhausted: false,
  activated: true,
  period_started_at: "2026-11-05T09:12:44.512+00:00",
  period_ends_at: "2026-11-12T09:12:44.512+00:00",
  reset_at: "2026-11-12T09:12:44.512+00:00",
  models: ["deepseek-v4.1-flash:free"],
  models_enabled: true,
};
const resetAt = "2026-11-12T09:12:44.512Z";

async function load(overrides) {
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ ...active, ...overrides }));
  const data = await getUsageForProvider(connection);
  return { data, rows: parseQuotaData(provider, data) };
}

beforeEach(() => vi.resetAllMocks());

describe("Token Harbor allowance tracking", () => {
  it("tracks Pass and free percentages from the account's Bearer-authenticated endpoint", async () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain(provider);
    expect(USAGE_APIKEY_PROVIDERS).toContain(provider);
    const proxy = { connectionProxyEnabled: true, connectionProxyUrl: "https://proxy.test" };
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ ...active, wallet_balance_usd: 72.5 }));
    const usage = await getUsageForProvider(connection, proxy);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(proxyAwareFetch).toHaveBeenCalledWith("https://tokenharbor.ai/api/cli/free-tier", expect.objectContaining({
      method: "GET", headers: { Authorization: "Bearer thk_live_fixture", Accept: "application/json" }, redirect: "error",
    }), proxy);
    expect(usage).toMatchObject({ plan: "Office Pass", quotas: {
      pass: { used: 37, total: 100, unit: "%", resetAt, windowStart: "2026-11-05T09:12:44.512Z" },
      free: { used: 12, total: 100, unit: "%", resetAt },
    } });
    const rows = parseQuotaData(provider, usage);
    expect(rows.map(({ name }) => name)).toEqual(["Office Pass", "Free allowance"]);
    expect(rows.map(getRemainingPercentage)).toEqual([63, 88]);
    expect(usage).not.toHaveProperty("wallet_balance_usd");
  });

  it("shows only the free allowance when no Pass is active", async () => {
    const { data, rows } = await load({ plan_name: null, on_plan: false, plan_used_pct: 0, reset_at: undefined });
    expect(data).toMatchObject({ plan: null, message: "No active Token Harbor Pass." });
    expect(rows).toMatchObject([{ name: "Free allowance", remainingPercentage: 88, resetAt }]);
  });

  it("shows an inactive window as not started without a reset or measured quota", async () => {
    const { rows } = await load({ activated: false, period_started_at: null, period_ends_at: null, reset_at: null, used_pct: 0, plan_used_pct: 0 });
    expect(rows).toMatchObject(["Office Pass", "Free allowance"].map(name => ({
      name, unavailable: true, emptyMessage: "The 7-day window starts with the first request.", resetAt: null,
    })));
    expect(rows.every(row => row.remainingPercentage === undefined)).toBe(true);
  });

  it.each([
    [{ models_enabled: false }, "Free models are disabled"],
    [{ free_unavailable: true, free_unavailable_note: "Add a balance to keep working.", used_pct: 100, exhausted: true }, "Add a balance to keep working."],
  ])("does not display a reset for disabled or unavailable free allowance (%j)", async (flags, reason) => {
    const { rows } = await load(flags);
    expect(rows).toMatchObject([
      { name: "Office Pass", remainingPercentage: 63, resetAt },
      { name: "Free allowance", unavailable: true, emptyMessage: expect.stringContaining(reason), resetAt: null },
    ]);
    expect(rows[1]).not.toHaveProperty("remainingPercentage");
  });

  it("distinguishes rounded 100% from the explicit exhaustion flag even at the same displayed usage", async () => {
    const { rows } = await load({ plan_used_pct: 100, used_pct: 100, exhausted: true });
    expect(rows).toMatchObject([
      { exhausted: false, remainingLabel: "<1% left", resetAt },
      { exhausted: true, remainingLabel: "Exhausted", resetAt },
    ]);
    const inverse = await load({ plan_used_pct: 99, plan_exhausted: true, used_pct: 100 });
    expect(inverse.rows).toMatchObject([
      { exhausted: true, remainingLabel: "Exhausted", remainingPercentage: 0 },
      { exhausted: false, remainingLabel: "<1% left" },
    ]);
  });

  it.each([
    [401, { error: "unauthorized" }, "rejected the API key"],
    [403, { error: "email_verification_required" }, "Verify your email address"],
    [403, { error: "unknown" }, "HTTP 403"],
    [500, { error: "lookup_failed" }, "HTTP 500"],
    [200, { ...active, used_pct: null }, "invalid allowance response"],
  ])("shows upstream HTTP %s / invalid data as an error, not a quota state", async (status, body, message) => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(body, { status }));
    const result = await getUsageForProvider(connection);
    expect(result).toEqual({ message: expect.stringContaining(message) });
    expect(parseQuotaData(provider, result)).toEqual([]);
  });

  it("distinguishes missing credentials from a network failure without exposing them", async () => {
    await expect(getUsageForProvider({ ...connection, apiKey: " " })).resolves.toEqual({ message: expect.stringContaining("Add a Token Harbor API key") });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    proxyAwareFetch.mockRejectedValueOnce(new Error("Connection failed for thk_live_fixture"));
    await expect(getUsageForProvider(connection)).resolves.toEqual({ message: "Could not reach Token Harbor to check allowances." });
  });
});
