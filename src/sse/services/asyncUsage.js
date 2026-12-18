import { createHash } from "node:crypto";
import { canonicalizeUsage, getValidUsageCost } from "open-sse/utils/usageTracking.js";
import { hasQuotaRules } from "@/shared/utils/keyLimits.js";
import { saveRequestUsage } from "@/lib/db/repos/usageRepo.js";

const NANO_EMBEDDING_RATES = new Map([
  ["text-embedding-3-small", 0.01],
  ["text-embedding-3-large", 0.065],
  ["text-embedding-ada-002", 0.05],
]);

function batchModel(row) {
  const value = row.metadata.model;
  return value.startsWith(`${row.provider}/`) ? value.slice(row.provider.length + 1) : value;
}

function nanoEmbeddingModel(row) {
  const id = batchModel(row).toLowerCase();
  return id.startsWith("openai/") ? id.slice("openai/".length) : id;
}

// Use the authenticated owner and pinned model, never IDs or model names from
// the result body. A batch custom_id is unique inside its job, not across jobs.
async function debit(key, row, usage, item = null) {
  const batch = item !== null;
  const model = batch ? batchModel(row) : row.metadata.model;
  // DeepRelay's Anthropic Messages lane uses a vendor-specific charge field.
  const billable = batch && row.provider === "deeprelay" && getValidUsageCost(usage) === null &&
    Number.isFinite(usage?.deeprelay_cost) ? { ...usage, cost: usage.deeprelay_cost } : usage;
  const tokens = canonicalizeUsage(billable) || {};
  if (batch && row.provider === "sail") tokens.service_tier = "flex";
  if (batch && row.provider === "inference-net") tokens.service_tier = "batch";
  if (!tokens.prompt_tokens && !tokens.completion_tokens && Number.isSafeInteger(usage?.total_tokens) && usage.total_tokens > 0) {
    tokens.prompt_tokens = usage.total_tokens;
    tokens.total_tokens = usage.total_tokens;
  }
  if (batch && row.provider === "nanogpt-payg" && getValidUsageCost(tokens) === null) {
    const embeddingId = nanoEmbeddingModel(row);
    const embedding = row.metadata.endpoint === "/v1/embeddings" || NANO_EMBEDDING_RATES.has(embeddingId);
    if (embedding) {
      const rate = Number.isFinite(row.metadata.embeddingRate) && row.metadata.embeddingRate >= 0
        ? row.metadata.embeddingRate : NANO_EMBEDDING_RATES.get(embeddingId);
      if (rate !== undefined) {
        tokens.cost = (tokens.prompt_tokens || 0) * rate / 1_000_000;
        tokens.cost_source = "estimate";
      }
    }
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
    let usage = response.body?.usage;
    // Prefer NanoGPT's raw per-row charge when the result includes one.
    if (row.provider === "nanogpt-payg" && response.body) {
      if (getValidUsageCost(usage) === null && getValidUsageCost(response.body) !== null) {
        usage = {
          ...(usage && typeof usage === "object" && !Array.isArray(usage) ? usage : {}),
          cost: response.body.cost,
          ...(response.body.cost_source ? { cost_source: response.body.cost_source } : { cost_source: "upstream" }),
        };
      }
    }
    await debit(key, row, usage, custom_id);
  }
}
