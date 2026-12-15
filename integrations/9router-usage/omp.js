import { ompModelOverride } from "./compaction.js";
import { label, readBalances } from "./quotas.js";

function gatewayBase(url) {
  if (!url) return null;
  const base = new URL(url);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) return null;
  base.search = base.hash = "";
  base.pathname = base.pathname.replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1";
  return base.href;
}

// Only manage the standard 9Router chat routes. A custom compaction service,
// pinned summary model or explicit opt-out belongs to the user's configuration.
function canSync(model, base) {
  const remote = model.remoteCompaction;
  return base && gatewayBase(model.baseUrl) === base && !model.transport &&
    ["openai-completions", "openai-responses", "anthropic-messages"].includes(model.api) &&
    remote?.enabled !== false && !remote?.model && !remote?.v2Endpoint && !remote?.streamingEndpoint &&
    (!remote?.api || remote.api === model.api) &&
    (!remote?.endpoint || remote.endpoint === `${base}/responses/compact`);
}

async function discover(registry, model, base) {
  const signal = AbortSignal.timeout(5000);
  const key = await registry.getApiKey(model, undefined, { signal });
  if (!key || gatewayBase(registry.getProviderBaseUrl("9router")) !== base) return null;
  const headers = { Accept: "application/json" };
  // omp's auth:none sentinel isn't a credential.
  if (key !== "N/A") headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${base}/models`, { headers, signal, redirect: "error" });
  if (!response.ok) return null;
  const { data } = await response.json();
  if (!Array.isArray(data)) return null;
  const row = data.find(entry => entry?.id === (model.requestModelId ?? model.id));
  return typeof row?.capabilities?.compaction?.supported === "boolean" ? row : null;
}

async function withCompaction(model, override) {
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

function registerCompaction(pi) {
  if (typeof pi.on !== "function" || typeof pi.setModel !== "function") return;

  // registerProvider({models}) would replace the user's entire roster and key.
  // Keep the original session model to undo our own adapter change on refresh.
  let applied, original, lastAttempt, refreshAt = 0;
  async function sync(ctx, force = false) {
    const current = ctx.model;
    const registry = ctx.modelRegistry;
    if (current?.provider !== "9router" || !registry?.getProviderBaseUrl || !registry.getApiKey) return false;
    if (!force && current === lastAttempt && Date.now() < refreshAt) return false;
    const source = current === applied ? original : current;
    const base = gatewayBase(registry.getProviderBaseUrl("9router"));
    if (!canSync(source, base) || gatewayBase(current.baseUrl) !== base) return false;
    // Avoid delaying every prompt if the gateway is offline or too old.
    lastAttempt = current;
    refreshAt = Date.now() + 60000;
    const row = await discover(registry, current, base);
    if (!row) return false;
    const override = ompModelOverride(row, base);
    if (override.api === "openai-responses") override.baseUrl = base;
    if (override.api === "anthropic-messages" && source.compatConfig?.supportsServerCompaction === false) return false;
    const remote = override.remoteCompaction;
    if (source.remoteCompaction?.v2StreamingEnabled === false) remote.v2StreamingEnabled = false;
    const previous = current.remoteCompaction;
    const changed = current.api !== (override.api ?? source.api) || current.baseUrl !== (override.baseUrl ?? source.baseUrl) ||
      previous?.enabled !== remote.enabled || previous?.v2StreamingEnabled !== remote.v2StreamingEnabled ||
      previous?.api !== remote.api || previous?.endpoint !== remote.endpoint ||
      (override.compat && !current.compat?.supportsServerCompaction);
    const next = changed ? await withCompaction(source, override) : current;
    // ctx.model is live: the operator may have selected another model during discovery.
    if (ctx.model !== current || gatewayBase(registry.getProviderBaseUrl("9router")) !== base) return false;
    if (changed && !await pi.setModel(next)) return false;
    original = source;
    lastAttempt = applied = next;
    refreshAt = Date.now() + 300000;
    return true;
  }

  // omp has no model-select event. Reconcile the selected model before its
  // first prompt and periodically thereafter, without touching other providers.
  const auto = async (event, ctx) => {
    await sync(ctx, event.type !== "before_agent_start").catch(() => false);
  };
  pi.on("session_start", auto);
  pi.on("session_switch", auto);
  pi.on("before_agent_start", auto);
  pi.registerCommand?.("9router-sync", {
    description: "Refresh native compaction for the active 9Router model",
    async handler(_args, ctx) {
      const ok = await sync(ctx, true).catch(() => false);
      if (!ok) {
        ctx.ui.notify("Could not sync 9Router compaction. Check the selected model, provider URL, key and overrides.", "warning");
        return;
      }
      const mode = applied.remoteCompaction.enabled ? applied.api : "local";
      ctx.ui.notify(`9Router compaction: ${mode}`, "info");
    },
  });
}

export default function nineRouterExtension(pi) {
  pi.registerProvider("9router", {
    usage: {
      id: "9router",
      cacheVersion: 2,
      usesRequestKey: true,
      validatesCredentials: false,
      retainLastGoodOnFailure: false,
      async fetchUsage({ provider, credential, baseUrl, signal }, ctx) {
        if (!baseUrl || credential.type !== "api_key" || !credential.apiKey) return null;
        const balances = await readBalances(baseUrl, credential.apiKey, ctx.fetch, signal);
        const warning = balances.at(-1)?.unavailable ? balances.pop() : null;
        return {
          provider,
          fetchedAt: Date.now(),
          ...(warning ? { notes: [label(warning)] } : {}),
          limits: balances.map(row => {
            const usedFraction = row.total == null ? undefined : row.total === 0 ? 1 : Math.min(1, row.used / row.total);
            const windowId = row.reset_interval ?? undefined;
            return {
              id: `${provider}:${row.id}`,
              label: label(row),
              scope: { provider, accountId: credential.accountId, windowId },
              window: windowId ? { id: windowId, label: windowId, resetsAt: row.resets_at ? Date.parse(row.resets_at) : undefined } : undefined,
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
  registerCompaction(pi);
}
