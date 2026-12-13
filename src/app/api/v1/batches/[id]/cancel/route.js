import { handleBatchResource } from "@/sse/handlers/asyncBatches.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export function OPTIONS() {
  return asyncOptions(["POST", "OPTIONS"]);
}

export async function POST(request, { params }) {
  return handleBatchResource(request, (await params).id, "cancel");
}
