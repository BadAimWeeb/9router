import { label, readBalances } from "./quotas.js";

export default function (pi) {
  pi.registerCommand("9router-usage", {
    description: "Show the active 9Router key's local budgets",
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
          const amount = row.type === "usd" ? n => `$${n}` : n => `${n.toLocaleString()} tokens`;
          const limit = row.total == null ? "" : ` / ${amount(row.total)}`;
          const reset = row.resets_at ? ` · resets ${new Date(row.resets_at).toLocaleString()}` : "";
          return `${label(row)}: ${amount(row.used)}${limit}${reset}`;
        });
        ctx.ui.notify(lines.join("\n"), "info");
      } catch {
        ctx.ui.notify("Could not read 9Router quotas. Check the provider URL, API key and Show local quotas permission.", "error");
      }
    },
  });
}
