import { fetchWithTimeout, parseResetTime, U } from "./shared.js";

const plan = "OpenCode Zen";
const unavailable = message => ({ plan, message });
const permissionHint = "Zen member budgets require Budgets › Read on a personal owner or admin key. Check Controls in OpenCode Console for other limits.";

function dollars(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) ? amount / 100_000_000 : null;
}

// Console's policy list contains limits but no spend. Its member usage API
// reports both for the monthly all-spend cap. Never expose other members' rows
// or present a workspace/model policy as a personal remaining balance.
export async function getOpenCodeZenUsage(apiKey = null, proxyOptions = null) {
  if (typeof apiKey !== "string" || !apiKey.trim()) return unavailable("Add a Zen API key to view usage.");
  const { url, memberBudgetsUrl } = U("opencode-zen");
  const read = endpoint => fetchWithTimeout(endpoint, {
    headers: { Authorization: `Bearer ${apiKey.trim()}`, Accept: "application/json" },
    redirect: "error", cache: "no-store",
  }, 10000, proxyOptions);
  try {
    const me = await read(url);
    if (me.status === 401) return unavailable("OpenCode Zen authentication failed. Check the API key.");
    if (me.status === 403) return unavailable(permissionHint);
    if (!me.ok) return unavailable(`OpenCode Console identity API error (${me.status}).`);
    const { credential, scopes } = await me.json();
    const id = credential?.user?.id;
    if (!id || !Array.isArray(scopes) || !scopes.includes("budgets:read")) return unavailable(permissionHint);
    const response = await read(memberBudgetsUrl);
    if (response.status === 403) return unavailable(permissionHint);
    if (!response.ok) return unavailable(`OpenCode Console member budget API error (${response.status}).`);
    const members = await response.json();
    const member = Array.isArray(members) && members.find(row => row?.user_id === id);
    if (!member) return unavailable("No matching Zen member budget found.");
    const used = dollars(member.spent_micro_cents);
    if (used === null) return unavailable("Zen did not report valid monthly spend.");
    if (member.limit_micro_cents === null) {
      return unavailable(`Zen member spend this month: $${used}. No individual monthly cap. Shared or model-specific limits may apply.`);
    }
    const total = dollars(member.limit_micro_cents);
    if (total === null) return unavailable("Zen did not report a valid monthly limit.");
    const remainingPercentage = member.exceeded || !total ? 0 : Math.max(0, (1 - used / total) * 100);
    return { plan, quotas: { "Member monthly budget": {
      used, total, unit: "USD", remainingPercentage, resetAt: parseResetTime(member.resets_at), unlimited: false,
    } } };
  } catch {
    return unavailable("Could not read OpenCode Console member usage.");
  }
}
