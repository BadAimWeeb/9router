import { label, readBalances, replenishmentLabel } from "./quotas.js";

export default function nineRouterUsage(pi) {
  pi.registerCommand("9router-usage", {
    description: "Show local balances and authorized upstream quotas for the active 9Router key",
    async handler(_args, ctx) {
      const model = ctx.model;
      if (model?.provider !== "9router") {
        ctx.ui.notify("Select a model from the 9router provider first.", "warning");
        return;
      }
      const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
      if (!auth.ok || !auth.apiKey) {
        ctx.ui.notify("No API key configured for 9router.", "warning");
        return;
      }
      try {
        const baseUrl = auth.baseUrl ?? model.baseUrl ?? ctx.modelRegistry.getProvider(model.provider)?.baseUrl;
        const balances = await readBalances(baseUrl, auth.apiKey);
        const lines = balances.map(row => {
          if (row.unavailable) return label(row);
          const amount = n => {
            if (row.type === "usd") return `$${n}`;
            if (row.type === "percent") return `${n}%`;
            return `${n.toLocaleString()}${row.type === "unknown" ? "" : ` ${row.type}`}`;
          };
          if (row.used == null) return `${label(row)}: ${amount(row.remaining)} remaining`;
          const limit = row.total == null ? "" : ` / ${amount(row.total)}`;
          const reset = row.resets_at && !row.partialReset ? ` · resets ${new Date(row.resets_at).toLocaleString()}` : "";
          const refill = replenishmentLabel(row);
          return `${label(row)}: ${amount(row.used)}${limit}${reset}${refill ? ` · ${refill}` : ""}`;
        });
        ctx.ui.notify(lines.join("\n"), "info");
      } catch {
        ctx.ui.notify("Could not read 9Router quotas. Check the provider URL and that the API key is active and unexpired.", "error");
      }
    },
  });
}
