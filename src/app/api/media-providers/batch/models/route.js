import { AI_PROVIDERS } from "@/shared/constants/providers";
import { loadBatchModelCatalog } from "@/sse/handlers/asyncBatches.js";

const headers = { "Cache-Control": "no-store" };

export async function GET(request) {
  const provider = new URL(request.url).searchParams.get("provider");
  if (!AI_PROVIDERS[provider]?.serviceKinds?.includes("batch")) {
    return Response.json({ error: "Unsupported Batch provider" }, { status: 400, headers });
  }

  try {
    const models = await loadBatchModelCatalog(request, provider);
    return Response.json({ models }, { headers });
  } catch {
    return Response.json({ error: "Could not load the Batch model pool" }, { status: 502, headers });
  }
}
