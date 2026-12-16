import { createHash } from "node:crypto";
import { canonicalizeUsage, getValidUsageCost } from "open-sse/utils/usageTracking.js";
import { hasQuotaRules } from "@/shared/utils/keyLimits.js";
import { saveRequestUsage } from "@/lib/db/repos/usageRepo.js";

// Use the authenticated owner and pinned model, never IDs or model names from
// the result body. A batch custom_id is unique inside its job, not across jobs.
async function debit(key, row, usage, item = null) {
  const batch = item !== null;
  const model = batch ? row.metadata.model.slice(row.provider.length + 1) : row.metadata.model;
  const tokens = canonicalizeUsage(usage) || {};
  if (batch && row.provider === "sail") tokens.service_tier = "flex";
  if (batch && row.provider === "inference-net") tokens.service_tier = "batch";
  if (!tokens.prompt_tokens && !tokens.completion_tokens && Number.isSafeInteger(usage?.total_tokens) && usage.total_tokens > 0) {
    tokens.prompt_tokens = usage.total_tokens;
    tokens.total_tokens = usage.total_tokens;
  }
  // Some providers omit usage entirely. Fixed per-invocation rules still apply.
  if (!hasQuotaRules(key) && !tokens.prompt_tokens && !tokens.completion_tokens && getValidUsageCost(tokens) === null) return;
  const receipt = createHash("sha256").update(JSON.stringify([row.id, item])).digest("hex");
  await saveRequestUsage({
    apiKey: key.key, provider: row.provider, model, connectionId: row.connectionId, tokens,
    requestId: `async:${receipt}`, asyncReceipt: receipt,
    endpoint: batch ? "/v1/batches" : "/v1/responses",
  });
}

export async function debitAsyncResponse(key, row, result) {
  if (result.status === "completed" || (result.usage && result.status === "incomplete")) {
    const usage = row.provider === "sail"
      ? { ...result.usage, service_tier: result.service_tier || row.metadata.serviceTier || "balanced" }
      : result.usage;
    await debit(key, row, usage);
  }
}

export async function debitBatchPage(key, row, data) {
  for (const { custom_id, response, error } of data) {
    if (error || !response || response.status_code < 200 || response.status_code >= 300 || response.body?.error) continue;
    await debit(key, row, response.body?.usage, custom_id);
  }
}
