import { label, readBalances } from "./quotas.js";

export default function (pi) {
  pi.registerProvider("9router", {
    usage: {
      id: "9router",
      cacheVersion: 1,
      usesRequestKey: true,
      validatesCredentials: false,
      retainLastGoodOnFailure: false,
      async fetchUsage({ provider, credential, baseUrl, signal }, ctx) {
        if (!baseUrl || credential.type !== "api_key" || !credential.apiKey) return null;
        const balances = await readBalances(baseUrl, credential.apiKey, ctx.fetch, signal);
        return {
          provider,
          fetchedAt: Date.now(),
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
                remaining: row.total == null ? undefined : Math.max(0, row.total - row.used),
                remainingFraction: usedFraction == null ? undefined : 1 - usedFraction,
              },
            };
          }),
        };
      },
    },
  });
}
