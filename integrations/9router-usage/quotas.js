// Both clients pass the credential and URL belonging to the configured 9router
// provider. Never follow a redirect or try a different host with that key.
export async function readBalances(baseUrl, apiKey, request = fetch, signal) {
  const base = new URL(baseUrl);
  base.search = "";
  base.hash = "";
  base.pathname = base.pathname.replace(/\/(?:api\/)?v1\/?$|\/$/, "");
  const root = base.href.replace(/\/$/, "");
  const timeout = AbortSignal.timeout(10000);
  const options = {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  };
  const result = await request(`${root}/api/v1/key`, options);
  if (result.ok) {
    const { data } = await result.json();
    if (Array.isArray(data?.local_quotas)) {
      return data.local_quotas.length ? data.local_quotas : spendOnly(data.usage);
    }
  } else if (result.status !== 404 && result.status !== 405) {
    throw new Error(`Quota request failed (HTTP ${result.status})`);
  }

  // Older gateways may only expose LiteLLM. Never retry an access denial.
  const fallback = await request(`${root}/key/info`, options);
  if (!fallback.ok) throw new Error(`Quota request failed (HTTP ${fallback.status})`);
  const { info } = await fallback.json();
  if (!Number.isFinite(info?.max_budget)) return spendOnly(info?.spend);
  return [{ id: "litellm", name: "Key budget", type: "usd", used: info.spend, total: info.max_budget,
    reset_interval: info.budget_duration, resets_at: info.budget_reset_at }];
}

function spendOnly(used) {
  if (!Number.isFinite(used)) throw new Error("Missing quota data");
  return [{ id: "spend", name: "Spend", type: "usd", used }];
}

export function label(row) {
  const name = row.name.replace(/[\p{Cc}\p{Cf}]/gu, " ");
  if (row.mode === "hard") return `${name} · ${row.conditional ? "conditional cap" : "global cap"}`;
  return row.weight === undefined ? name : `${name} · ${row.weight}${row.stop_on_exhaustion ? " · hard stop" : ""}`;
}
