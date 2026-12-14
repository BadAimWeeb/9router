import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { getLocalQuotaSnapshot } from "@/lib/db/repos/quotaUsageRepo.js";
import { isKeyExpired } from "@/shared/utils/keyLimits.js";
import { extractClientApiKey } from "../services/keyAccess.js";

const headers = { "Cache-Control": "private, no-store", "Access-Control-Allow-Origin": "*" };

export function quotaOptions() {
  return new Response(null, { status: 204, headers: {
    ...headers, "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-API-Key, X-Goog-API-Key, HTTP-Referer, X-Title",
  } });
}

function error(code, message) {
  return Response.json({ error: { code, message } }, { status: code, headers });
}

// No single active budget is knowable for a model-scoped set. Otherwise,
// select the tightest USD balance in the tier used by admission, not the sum.
function effectiveUsd({ base, choice }) {
  if (!choice) return null;
  if (choice.blocked) return choice.blocked.limit.type === "usd" ? choice.blocked : null;
  let best = choice.base && base?.status.limit.type === "usd" ? base.status : null;
  for (const { status } of choice.quotas) {
    if (status.limit.type !== "usd") continue;
    if (!best || status.limit.value - status.used < best.limit.value - best.used) best = status;
  }
  return best;
}

export async function localQuotaResponse(request, format) {
  try {
    const token = extractClientApiKey(request);
    const key = token && await getApiKeyByKey(token);
    const now = new Date();
    if (!key?.isActive || isKeyExpired(key, now)) return error(401, "Invalid API key");
    if (!key.localQuotaAccess) return error(403, "Local quota access is disabled for this key");
    const snapshot = await getLocalQuotaSnapshot(key, now);
    return Response.json(format(key, snapshot, effectiveUsd(snapshot)), { headers });
  } catch (err) {
    console.error("[Current key] Failed to read local quotas:", err);
    return error(500, "Failed to read local quotas");
  }
}
