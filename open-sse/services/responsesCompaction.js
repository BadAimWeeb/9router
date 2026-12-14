import { PROVIDERS } from "../config/providers.js";
import { FORMATS } from "../translator/formats.js";

// Opaque checkpoints and compaction triggers cannot survive a chat-format pivot.
export function usesResponsesCompaction(body) {
  return (Array.isArray(body?.context_management) && body.context_management.some(rule => rule?.type === "compaction")) ||
    (Array.isArray(body?.input) && body.input.some(item => item?.type === "compaction" || item?.type === "compaction_trigger"));
}

// Only switch these normally chat-based providers when a native checkpoint is needed.
export function compactionTransport(provider, credentials) {
  const config = PROVIDERS[provider];
  if (provider === "azure") {
    const endpoint = credentials?.providerSpecificData?.azureEndpoint || process.env.AZURE_ENDPOINT;
    if (!endpoint) return null;
    return { format: FORMATS.OPENAI_RESPONSES, baseUrl: `${endpoint.replace(/\/+$/, "").replace(/\/openai(?:\/v1)?$/, "")}/openai/v1/responses` };
  }
  if (!config?.responsesUrl || provider === "github") return null;
  return { format: FORMATS.OPENAI_RESPONSES, baseUrl: config.responsesUrl, headers: config.headers };
}

export function claudeCompactionBeta(body) {
  if (body?.compaction?.type === "summarize") return "compact-2026-09-04";
  if (Array.isArray(body?.context_management?.edits) && body.context_management.edits.some(edit => edit?.type === "compact_20260112")) return "compact-2026-01-12";
  if (!Array.isArray(body?.messages)) return null;
  for (const message of body.messages) {
    if (message?.role !== "assistant") continue;
    const block = Array.isArray(message.content) ? message.content.find(item => item?.type === "compaction") : message.content;
    if (block?.type === "compaction") return block.signature ? "compact-2026-09-04" : "compact-2026-01-12";
  }
  return null;
}
