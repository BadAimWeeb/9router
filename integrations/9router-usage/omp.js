import { ompModelOverride } from "./compaction.js";
import { label, readBalances, replenishmentLabel } from "./quotas.js";

function gatewayBase(url) {
  if (!url) return null;
  const base = new URL(url);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) return null;
  base.search = base.hash = "";
  base.pathname = base.pathname.replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1";
  return base.href;
}

// Custom compaction and explicit compaction opt-outs do not disable video discovery.
function canSyncCompaction(model, base) {
  const remote = model.remoteCompaction;
  return remote?.enabled !== false && !remote?.model && !remote?.v2Endpoint && !remote?.streamingEndpoint &&
    (!remote?.api || remote.api === model.api) &&
    (!remote?.endpoint || remote.endpoint === `${base}/responses/compact`);
}

function hasClientVideoRead(row) {
  const caps = row?.capabilities?.videoRead;
  return row?.owned_by !== "combo" && caps?.protocol === "openai-responses" && caps.endpoint === "/v1/responses" &&
    Array.isArray(caps.execution) && caps.execution.includes("client");
}

async function discover(registry, model, base) {
  const signal = AbortSignal.timeout(5000);
  const key = await registry.getApiKey(model, undefined, { signal });
  if (!key || gatewayBase(registry.getProviderBaseUrl(model.provider)) !== base) return;
  const headers = { Accept: "application/json" };
  // omp's auth:none sentinel isn't a credential.
  if (key !== "N/A") headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${base}/models`, { headers, signal, redirect: "error" });
  if (!response.ok) return;
  const { data } = await response.json();
  if (!Array.isArray(data)) return;
  return data.find(entry => entry?.id === (model.requestModelId ?? model.id)) ?? null;
}

async function withModelOverride(model, override) {
  const next = { ...model, ...override };
  if (override.compat) {
    next.compat = { ...model.compat, ...override.compat };
    next.compatConfig = { ...model.compatConfig, ...override.compat };
  }
  // Current omp materializes protocol-specific policy on Model, unlike older
  // releases with just a sparse compat block. Rebuild it on a wire API change.
  if (next.api !== model.api && "compatConfig" in model) {
    const { buildModel } = await import("@oh-my-pi/pi-catalog/build");
    return buildModel({ ...next, compat: next.compatConfig });
  }
  return next;
}

// omp projects an exhausted window onto every shorter window in the same
// model/tier scope, even across account IDs. Upstream meters and alternative
// budgets are observations, not limits on every model served by the router.
function usageScope(row, provider, accountId, windowId, multipleBudgets) {
  const scope = { provider, accountId, windowId };
  if (row.id.startsWith("upstream:") || row.conditional || (multipleBudgets && row.mode !== "hard")) {
    scope.modelId = `${provider}:quota:${row.id}`;
  } else {
    scope.shared = true;
  }
  return scope;
}

async function refreshUsage(registry, provider) {
  const usage = registry?.authStorage?.usage;
  if (!usage?.invalidate || !usage.reports || !registry.getProviderBaseUrl?.(provider)) return null;
  await usage.invalidate(provider);
  const reports = await usage.reports({
    provider,
    baseUrlResolver: id => registry.getProviderBaseUrl(id),
  });
  return reports?.find(report => report.provider === provider) ?? null;
}

function registerModelSync(pi, usageSession, provider) {
  if (typeof pi.on !== "function" || typeof pi.setModel !== "function") return;

  // registerProvider({models}) would replace the user's entire roster and key.
  // Keep the original behind each replacement so reselecting it can still undo our changes.
  const managed = new WeakMap();
  let lastAttempt, refreshAt = 0;
  async function sync(ctx, force = false) {
    const current = ctx.model;
    const registry = ctx.modelRegistry;
    if (current?.provider !== provider || !registry?.getProviderBaseUrl || !registry.getApiKey) return null;
    if (!force && current === lastAttempt && Date.now() < refreshAt) return null;
    const previous = managed.get(current);
    const source = previous?.source ?? current;
    const base = gatewayBase(registry.getProviderBaseUrl(provider));
    if (!base || gatewayBase(source.baseUrl) !== base || (current !== source && gatewayBase(current.baseUrl) !== base) ||
        source.transport || !["openai-completions", "openai-responses", "anthropic-messages"].includes(source.api)) return null;
    const syncCompaction = canSyncCompaction(source, base);
    const configuredCompat = "compatConfig" in source ? source.compatConfig : source.compat;
    const syncVideo = configuredCompat?.supportsVideoRead !== false;
    if (!syncCompaction && !syncVideo) return null;

    // Avoid delaying every prompt if the gateway is offline or too old.
    lastAttempt = current;
    refreshAt = Date.now() + 60000;
    const row = await discover(registry, current, base);
    if (row === undefined) return null;
    let compaction = previous?.compaction;
    let compactionUpdated = false;
    if (syncCompaction && typeof row?.capabilities?.compaction?.supported === "boolean") {
      const update = ompModelOverride(row, base);
      if (update.api !== "anthropic-messages" || source.compatConfig?.supportsServerCompaction !== false) {
        if (update.api === "openai-responses") update.baseUrl = base;
        if (source.remoteCompaction?.v2StreamingEnabled === false) update.remoteCompaction.v2StreamingEnabled = false;
        compaction = update;
        compactionUpdated = true;
      }
    }
    const video = syncVideo && compaction?.api !== "anthropic-messages" && hasClientVideoRead(row);
    if (!compactionUpdated && !video && !previous?.video) return null;

    const override = video ? { ...compaction, api: "openai-responses", baseUrl: base,
      compat: { ...compaction?.compat, supportsVideoRead: true } } : compaction;
    const remote = override?.remoteCompaction ?? source.remoteCompaction;
    const oldRemote = current.remoteCompaction;
    const changed = current.api !== (override?.api ?? source.api) || current.baseUrl !== (override?.baseUrl ?? source.baseUrl) ||
      oldRemote?.enabled !== remote?.enabled || oldRemote?.v2StreamingEnabled !== remote?.v2StreamingEnabled ||
      oldRemote?.api !== remote?.api || oldRemote?.endpoint !== remote?.endpoint ||
      Boolean(current.compat?.supportsServerCompaction) !== Boolean(override?.compat?.supportsServerCompaction ?? source.compat?.supportsServerCompaction) ||
      Boolean(current.compat?.supportsVideoRead) !== Boolean(override?.compat?.supportsVideoRead ?? source.compat?.supportsVideoRead);
    const next = changed ? (override ? await withModelOverride(source, override) : source) : current;
    // ctx.model is live: the operator may have selected another model during discovery.
    if (ctx.model !== current || gatewayBase(registry.getProviderBaseUrl(provider)) !== base) return null;
    if (changed && !await pi.setModel(next)) return null;
    if (next !== source) managed.set(next, { source, compaction, video });
    lastAttempt = next;
    refreshAt = Date.now() + 300000;
    return { compaction: compactionUpdated ? (remote.enabled ? compaction.api : "local") : "not updated", video };
  }

  // omp has no model-select event. Reconcile the selected model before its
  // first prompt and periodically thereafter, without touching other providers.
  const auto = async (event, ctx) => {
    await sync(ctx, event.type !== "before_agent_start").catch(() => false);
  };
  pi.on("session_start", async (event, ctx) => {
    const usage = ctx.modelRegistry?.authStorage?.usage;
    if (ctx.hasUI && usage?.invalidate && ctx.setTimeout) {
      // With polling enabled, omp's dashboard reuses the last report even on
      // Refresh. Drop only the gateway snapshot after omp has stored it. The
      // timer never fetches: the next dashboard read or scheduled poll does.
      const expire = () => usage.invalidate(provider);
      usageSession.afterRead = () => ctx.setTimeout(expire, 0);
      await expire();
    }
    await auto(event, ctx);
  });
  pi.on("session_shutdown", () => { usageSession.afterRead = undefined; });
  pi.on("session_switch", auto);
  pi.on("before_agent_start", auto);
  // Expire only this gateway's cached snapshot after a completed interactive
  // turn. Let omp fetch on the next usage read instead of polling per request.
  pi.on("agent_end", async (_event, ctx) => {
    if (!ctx.hasUI || ctx.model?.provider !== provider) return;
    const usage = ctx.modelRegistry?.authStorage?.usage;
    if (usage?.invalidate) await usage.invalidate(provider).catch(() => {});
  });
  pi.registerCommand?.("9router-sync", {
    description: "Refresh 9Router quotas and the active model's capabilities",
    async handler(_args, ctx) {
      const [result, report] = await Promise.all([
        sync(ctx, true).catch(() => null),
        refreshUsage(ctx.modelRegistry, provider).catch(() => null),
      ]);
      const mode = result?.compaction ?? "not updated";
      const status = report ? `${report.limits.length} ${report.limits.length === 1 ? "balance" : "balances"}` : "not updated";
      const warning = report?.notes?.join(" ");
      const video = result?.video ? " Video read: client." : "";
      ctx.ui.notify(`9Router usage: ${status}. Compaction: ${mode}.${video}${warning ? ` ${warning}` : ""}`,
        report && !warning && (result || ctx.model?.provider !== provider) ? "info" : "warning");
    },
  });
}

export default function nineRouterExtension(pi, provider = "9router") {
  const usageSession = {};
  pi.registerProvider(provider, {
    usage: {
      id: "9router",
      cacheVersion: 7,
      usesRequestKey: true,
      validatesCredentials: false,
      retainLastGoodOnFailure: false,
      async fetchUsage({ provider, credential, baseUrl, signal }, ctx) {
        if (!baseUrl || credential.type !== "api_key" || !credential.apiKey) return null;
        const balances = await readBalances(baseUrl, credential.apiKey, ctx.fetch, signal);
        const warning = balances.at(-1)?.unavailable ? balances.pop() : null;
        let weighted = 0;
        for (const row of balances) {
          if (row.id.startsWith("upstream:")) break;
          if (row.mode === "weighted" && ++weighted === 2) break;
        }
        usageSession.afterRead?.();
        return {
          provider,
          fetchedAt: Date.now(),
          ...(warning ? { notes: [label(warning)] } : {}),
          limits: balances.map(row => {
            const usedFraction = row.total == null ? undefined : row.total === 0 ? 1 : Math.min(1, row.used / row.total);
            const windowId = row.reset_interval ?? undefined;
            const refill = replenishmentLabel(row);
            const title = label(row);
            const resetAt = row.resets_at ? Date.parse(row.resets_at) : undefined;
            const nextAt = row.nextReplenishment?.at;
            const nextWindowId = windowId ?? (nextAt !== undefined ? "refill" : undefined);
            return {
              id: `${provider}:${row.id}`,
              // Overview truncates row titles and doesn't render per-limit notes.
              label: refill ? `${replenishmentLabel(row, { includeTime: false })} · ${title}` : title,
              scope: usageScope(row, provider, credential.accountId, windowId, weighted > 1),
              window: nextWindowId ? { id: nextWindowId, label: nextWindowId, resetsAt: nextAt ?? resetAt,
                ...(nextAt !== undefined && { resetLabel: "replenishes" }) } : undefined,
              ...(refill && { notes: [`${title}: ${refill}${resetAt && resetAt !== nextAt ? `; window resets ${new Date(resetAt).toLocaleString()}` : ""}`] }),
              amount: {
                unit: row.type, used: row.used, limit: row.total, usedFraction,
                remaining: row.total == null ? row.remaining : Math.max(0, row.remaining ?? row.total - row.used),
                remainingFraction: usedFraction == null ? undefined : 1 - usedFraction,
              },
            };
          }),
        };
      },
    },
  });
  registerModelSync(pi, usageSession, provider);
}
