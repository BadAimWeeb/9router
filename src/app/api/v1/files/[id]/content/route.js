import { handleBatchFileResource } from "@/sse/handlers/asyncBatches.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export function OPTIONS() {
  return asyncOptions(["GET", "OPTIONS"]);
}

export async function GET(request, { params }) {
  return handleBatchFileResource(request, (await params).id, "content");
}
