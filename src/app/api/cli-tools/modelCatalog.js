import { buildModelsList } from "../v1/models/route.js";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { buildKeyAccessContext, filterModelsListForKey } from "@/sse/services/keyAccess.js";
import { isKeyExpired } from "@/shared/utils/keyLimits.js";

// Use the local listing rather than sending the key to a caller-supplied URL.
export async function cliModelCatalog(apiKey) {
  const key = apiKey && await getApiKeyByKey(apiKey);
  if (apiKey && (!key?.isActive || isKeyExpired(key))) return [];
  return filterModelsListForKey(key && await buildKeyAccessContext(key), await buildModelsList(["llm"]));
}
