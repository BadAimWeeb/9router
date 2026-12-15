import { beforeEach, expect, it, vi } from "vitest";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { parseQuotaData, getRemainingPercentage } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
const provider = "opencode-zen";
const proxy = { strictProxy: true };
const read = () => getUsageForProvider({ provider, apiKey: "test-zen" }, proxy);
const me = { credential: { user: { id: "user_self" } }, scopes: ["budgets:read"] };
const member = { user_id: "user_self", email: "secret@example.org", spent_micro_cents: "125000000", limit_micro_cents: "500000000", resets_at: "2027-01-01T00:00:00Z" };
beforeEach(() => proxyAwareFetch.mockReset());

it("reports only the authenticated member's monthly USD budget, never other members' limits or identifiers", async () => {
  proxyAwareFetch.mockResolvedValueOnce(Response.json(me)).mockResolvedValueOnce(Response.json([
    { ...member, user_id: "user_other", spent_micro_cents: "0" }, member,
  ]));
  const result = await read();
  expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual([
    "https://opencode.ai/console/api/v2/me", "https://opencode.ai/console/api/v2/budgets/members",
  ]);
  for (const [, options, connectionProxy] of proxyAwareFetch.mock.calls) {
    expect(options).toMatchObject({ headers: { Authorization: "Bearer test-zen" }, redirect: "error", cache: "no-store" });
    expect(connectionProxy).toBe(proxy);
  }
  expect(parseQuotaData(provider, result)).toEqual([{ name: "Member monthly budget", used: 1.25, total: 5,
    unit: "USD", unlimited: false, remainingPercentage: 75, resetAt: "2027-01-01T00:00:00.000Z" }]);
  expect(JSON.stringify(result)).not.toMatch(/user_self|user_other|secret@/);
});

it.each(["0", "100000000"])("reports an exhausted limit of %s micro-cents without displaying unlimited", async limit => {
  proxyAwareFetch.mockResolvedValueOnce(Response.json(me)).mockResolvedValueOnce(Response.json([{ ...member, limit_micro_cents: limit }]));
  const [row] = parseQuotaData(provider, await read());
  expect(row.unlimited).toBe(false);
  expect(getRemainingPercentage(row)).toBe(0);
});

it.each([{ ...me, scopes: ["models:request"] }, { ...me, credential: { service_account: { id: "svcacct_one" } } }])(
  "does not request workspace budgets without both a member identity and scope", async identity => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(identity));
    expect((await read()).message).toContain("Budgets");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

it.each([undefined, { ...member, user_id: "user_other" }, { ...member, spent_micro_cents: "invalid" }, { ...member, limit_micro_cents: null }])(
  "does not guess a missing member budget %#", async row => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(me)).mockResolvedValueOnce(Response.json(row ? [row] : []));
    const result = await read();
    expect(result.quotas).toBeUndefined();
    expect(result.message).toMatch(/member|spend/);
  });
