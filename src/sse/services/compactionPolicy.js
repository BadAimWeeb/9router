import { modelCompaction } from "open-sse/providers/compaction.js";
import { claudeCompactionBeta, usesResponsesCompaction } from "open-sse/services/responsesCompaction.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";

export function compactionError(body, provider, model, connection, settings, standalone = false) {
  const responses = standalone || usesResponsesCompaction(body);
  const messages = !standalone && claudeCompactionBeta(body);
  if (!responses && !messages) return null;
  const cap = modelCompaction(provider, stripThinkingSuffix(model), settings.compactionOverrides, connection.providerSpecificData?.apiType);
  if (!cap.supported) return "Native compaction is disabled or unavailable for this model.";
  if (messages && cap.protocol !== "anthropic-messages") return "This model does not support Messages compaction.";
  if (responses && cap.protocol !== "openai-responses") return "This model does not support Responses compaction.";
  if (standalone) return cap.endpoint ? null : "This model supports only automatic compaction on /v1/responses.";
  if (Array.isArray(body.input) && body.input.some(item => item?.type === "compaction_trigger") && !cap.trigger) {
    return "This model does not support a compaction trigger.";
  }
  if (Array.isArray(body.context_management) && body.context_management.some(rule => rule?.type === "compaction") && !cap.automatic) {
    return "This model does not support automatic compaction. Use /v1/responses/compact instead.";
  }
  return null;
}
