import { fetchWithTimeout, U } from "./shared.js";

// https://docs.sailresearch.com/usage-endpoints - all amounts are fractional USD cents.
export async function getSailUsage(apiKey, proxyOptions) {
  if (!apiKey?.trim()) return { message: "Add a Sail API key to view usage." };
  const response = await fetchWithTimeout(U("sail").url, {
    headers: { Authorization: `Bearer ${apiKey.trim()}` },
  }, 10000, proxyOptions);
  if (!response.ok) return { message: `Sail usage API error (${response.status}).` };

  const data = await response.json();
  if (data?.available === false || data?.has_metronome_customer === false) {
    return { message: "Sail billing data is unavailable for this organization." };
  }
  const balanceKnown = !data?.balance_unavailable && Number.isFinite(data?.balance);
  const details = [];
  if (!balanceKnown) details.push("Sail credit balance unavailable.");
  const range = data?.effective_range || data?.range;
  if (Number.isFinite(data?.period_spend)) {
    const usd = cents => `$${(cents / 100).toFixed(2)}`;
    const inference = data.product_spend?.inference;
    details.push(`Organization spend${range ? ` (${range})` : ""}: ${usd(data.period_spend)}${Number.isFinite(inference) ? ` including ${usd(inference)} for inference` : ""}.`);
  }
  if (Number.isFinite(data?.total_requests)) details.push(`${data.total_requests.toLocaleString("en-US")} billed requests.`);
  if (Number.isFinite(data?.tokens?.total)) details.push(`${data.tokens.total.toLocaleString("en-US")} tokens.`);
  return {
    ...(balanceKnown && { quotas: {
      "Organization credit": { used: 0, total: data.balance / 100, isCreditBalance: true, currency: "USD", detailUrl: "https://app.sailresearch.com" },
    } }),
    message: details.join(" ") || null,
  };
}
