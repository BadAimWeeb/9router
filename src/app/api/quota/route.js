import { getApiKeyByKey } from "@/lib/localDb";
import { isKeyExpired } from "@/shared/utils/keyLimits.js";
import { QUOTA_ACCESS_FULL } from "@/shared/utils/quotaAccess.js";
import { extractClientApiKey } from "@/sse/services/keyAccess.js";
import { getUpstreamQuota } from "@/sse/services/upstreamQuota.js";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request) {
  try {
    // Only this route supports keyless local/CLI callers authorized by the
    // dashboard guard. A presented key always limits the view.
    const token = extractClientApiKey(request);
    const key = token ? await getApiKeyByKey(token) : { quotaAccess: QUOTA_ACCESS_FULL };
    if (token && (!key?.isActive || isKeyExpired(key))) {
      return Response.json({ error: "Invalid API key" }, { status: 401, headers });
    }
    const payload = await getUpstreamQuota(key, request);
    if (!payload) {
      return Response.json({ error: "Quota access is disabled for this API key" }, { status: 403, headers });
    }
    return Response.json(payload, { headers });
  } catch {
    return Response.json({ error: "Failed to fetch quota" }, { status: 500, headers });
  }
}
