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
    const local = data?.local_quotas;
    const balances = Array.isArray(local) && local.length ? local : spendOnly(data?.usage);
    if (data?.upstream_quotas) appendUpstream(balances, data.upstream_quotas);
    return balances;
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

// Keep providers' absolute counters separate from local budgets. A missing
// unit does not imply tokens, USD, or even percentages (e.g. 100 requests).
const units = new Set(["usd", "tokens", "requests", "credits", "minutes", "bytes", "percent"]);

function appendUpstream(balances, upstream) {
  function append(row, aggregate) {
    const account = aggregate ? row.label : `${row.provider} · ${row.name || row.email || row.id}`;
    for (const [key, q] of Object.entries(row.quotas || {})) {
      if (!Number.isFinite(q?.used) || !Number.isFinite(q.total)) continue;
      const unit = q.unit || q.currency || "";
      const type = unit === "$" ? "usd" : unit === "%" ? "percent" : unit.toLowerCase();
      const suffix = unit && !units.has(type) ? ` (${unit})` : "";
      const balance = q.isCreditBalance === true;
      const reset = q.resetAt || row.resetAt;
      const refill = q.nextReplenishment;
      const refillAt = typeof refill?.at === "string" ? Date.parse(refill.at) : NaN;
      const nextReplenishment = !balance && Number.isFinite(refillAt) && Number.isFinite(refill.amount) && refill.amount > 0
        ? { at: refillAt, amount: refill.amount, unit }
        : null;
      balances.push({
        id: `upstream:${JSON.stringify([row.provider, aggregate ? null : row.id, key])}`,
        name: `Upstream · ${account} · ${key}${suffix}`,
        type: units.has(type) ? type : "unknown",
        ...(balance ? { remaining: q.total } : { used: q.used, total: q.total, remaining: q.remaining }),
        ...(reset ? { reset_interval: clean(key), resets_at: reset } : {}),
        ...(nextReplenishment && { nextReplenishment,
          ...(refillAt === Date.parse(reset) && refill.amount < q.used && { partialReset: true }) }),
      });
    }
  }
  for (const row of upstream.aggregated || []) append(row, true);
  for (const row of upstream.connections || []) append(row, false);
  if (upstream.error || upstream.errors?.length) {
    balances.push({ id: "upstream:unavailable", unavailable: true,
      name: upstream.error ? "Upstream quotas unavailable" : `Upstream quotas unavailable for ${upstream.errors.length} ${upstream.errors.length === 1 ? "connection" : "connections"}` });
  }
}

function spendOnly(used) {
  if (!Number.isFinite(used)) throw new Error("Missing quota data");
  return [{ id: "spend", name: "Spend", type: "usd", used }];
}

const clean = text => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");

export function label(row) {
  const name = clean(row.name);
  if (row.mode === "hard") return `${name} · ${row.conditional ? "conditional cap" : "global cap"}`;
  return row.weight === undefined ? name : `${name} · ${row.weight}${row.stop_on_exhaustion ? " · hard stop" : ""}`;
}

export function replenishmentLabel(row, { includeTime = true } = {}) {
  const refill = row.nextReplenishment;
  if (!refill) return null;
  const value = refill.amount.toLocaleString(undefined, { maximumSignificantDigits: 8 });
  const amount = row.type === "usd" ? `$${value}` : row.type === "percent" ? value
    : `${value}${refill.unit ? ` ${clean(refill.unit)}` : ""}`;
  const fraction = row.total > 0 ? refill.amount / row.total : 0;
  const share = fraction > 0 && Number.isFinite(fraction)
    ? ` (${fraction.toLocaleString(undefined, { style: "percent", maximumSignificantDigits: 3 })})` : "";
  const gain = `Next refill: +${amount}${share}`;
  return includeTime ? `${gain} at ${new Date(refill.at).toLocaleString()}` : gain;
}
