import { randomUUID } from "node:crypto";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { getModelInfo } from "../services/model.js";
import { enforceModelBudget } from "./keyAccess.js";
import { getProviderCredentials } from "../services/auth.js";
import { resolveDecisionSelector } from "./systemoneModel.js";
import { isCustomSystemoneProvider } from "@/shared/constants/providers";
import { checkAndRefreshToken } from "../services/tokenRefresh.js";
import { handleSystemoneCore } from "open-sse/handlers/systemoneCore.js";
import {
  DEFAULT_SYSTEMONE_ROUTER_MODEL,
  DEFAULT_SYSTEMONE_TIMEOUT_MS,
  extractPromptState,
  buildChoiceCriteria,
  parseSystemOneRouteAnswer,
} from "open-sse/services/systemoneRouter.js";

/**
 * Dispatch an in-process System One decision evaluation for a combo request.
 * Resolves the configured router model's provider and credentials, sends the choice
 * query with a short timeout, and returns the parsed routing decision.
 *
 * Never throws: on missing credentials, timeout, or upstream failure, returns null
 * so combo dispatch fails open to standard model ordering.
 *
 * @param {object} opts
 * @param {object} opts.body - Client request body
 * @param {string[]} opts.models - Combo model candidate array
 * @param {string} [opts.routerModel] - System One router model (defaults to oc/jev-1.13-free)
 * @param {string} [opts.routingInstructions] - Combo-wide routing preferences
 * @param {Record<string, string>} [opts.modelHints] - Preferred tasks by candidate ID
 * @param {object} [opts.log] - Logger
 * @param {number} [opts.timeoutMs=DEFAULT_SYSTEMONE_TIMEOUT_MS] - Hard ceiling for router evaluation
 * @returns {Promise<{ choice: string, confidence: number|null, probabilities: Record<string, number>|null } | null>}
 */
export async function resolveSmartChoice({
  body,
  models,
  routerModel = DEFAULT_SYSTEMONE_ROUTER_MODEL,
  routingInstructions,
  modelHints,
  log,
  timeoutMs = DEFAULT_SYSTEMONE_TIMEOUT_MS,
  apiKey,
  budget,
  endpoint = "/v1/systemone",
}) {
  if (!Array.isArray(models) || models.length <= 1) return null;

  const targetModel = (typeof routerModel === "string" && routerModel.trim())
    ? routerModel.trim()
    : DEFAULT_SYSTEMONE_ROUTER_MODEL;

  const state = extractPromptState(body);
  if (!state) {
    log?.debug?.("COMBO", "smart-router: empty prompt state, skipping classification");
    return null;
  }

  const criteria = buildChoiceCriteria(models, modelHints);
  if (Object.keys(criteria).length === 0) return null;
  const instructions = "Which of these configured models is the most appropriate for this request?";
  const preferences = typeof routingInstructions === "string" ? routingInstructions.trim().slice(0, 2000) : "";

  try {
    const modelInfo = await getModelInfo(targetModel);
    if (!modelInfo?.provider) {
      log?.warn?.("COMBO", `smart-router: unrecognized router model "${targetModel}"`);
      return null;
    }

    const { provider, model } = modelInfo;
    const upstreamModelId = isCustomSystemoneProvider(provider) || provider === "inference-net"
      ? await resolveDecisionSelector(modelInfo) : undefined;
    if (provider === "parallel") {
      // Parallel requires a description for every choice, including seats without hints.
      for (const id of Object.keys(criteria)) criteria[id] ??= id;
    }
    if (budget && await enforceModelBudget(budget, provider, model)) return null;
    const credentials = await getProviderCredentials(provider, new Set(), model);
    if (!credentials || credentials.allRateLimited) {
      log?.warn?.("COMBO", `smart-router: no credentials available for router provider "${provider}"`);
      return null;
    }

    const refreshedCredentials = credentials.id === "noauth" ? credentials : await checkAndRefreshToken(provider, credentials);
    const systemoneBody = {
      model,
      state,
      questions: {
        route: {
          type: "choice",
          instructions: preferences ? `${instructions}\n\nRouting preferences:\n${preferences}` : instructions,
          criteria,
        },
      },
    };

    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(`System One router timed out after ${timeoutMs}ms`)), timeoutMs);
    });

    const startedAt = Date.now();
    const corePromise = handleSystemoneCore({
      body: systemoneBody,
      signal: provider === "parallel" ? AbortSignal.timeout(timeoutMs) : undefined,
      modelInfo: { provider, model, upstreamModelId },
      credentials: refreshedCredentials,
      log,
      onRequestSuccess: () => {},
    });

    let result;
    try {
      result = await Promise.race([corePromise, timeoutPromise]);
    } finally {
      clearTimeout(timeoutId);
      await saveRequestUsage({
        requestId: randomUUID(), provider, model,
        connectionId: credentials.connectionId, apiKey, endpoint,
        timestamp: new Date(startedAt).toISOString(), latencyMs: Date.now() - startedAt,
        tokens: result?.usage || {},
        status: result?.success ? "success" : String(result?.status || 504),
      });
    }

    if (!result?.success || !result.response) {
      log?.warn?.("COMBO", `smart-router: evaluation failed (${result?.status || "error"})`);
      return null;
    }

    const json = await result.response.json();
    const route = parseSystemOneRouteAnswer(json);
    if (!route || !route.choice) {
      log?.warn?.("COMBO", "smart-router: response missing valid route choice");
      return null;
    }

    return route;
  } catch (err) {
    log?.warn?.("COMBO", `smart-router: evaluation aborted (${err?.message || String(err)})`);
    return null;
  }
}
