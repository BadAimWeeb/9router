import { handleBatchFileResource } from "@/sse/handlers/asyncBatches.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export function OPTIONS() {
  return asyncOptions(["GET", "DELETE", "OPTIONS"]);
}

export async function GET(request, { params }) {
  return handleBatchFileResource(request, (await params).id);
}

export async function DELETE(request, { params }) {
  return handleBatchFileResource(request, (await params).id, "delete");
}
