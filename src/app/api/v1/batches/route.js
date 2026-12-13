import { handleBatchList, handleBatchSubmit } from "@/sse/handlers/asyncBatches.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export function OPTIONS() {
  return asyncOptions(["GET", "POST", "OPTIONS"]);
}

export async function GET(request) {
  return handleBatchList(request);
}

export async function POST(request) {
  return handleBatchSubmit(request);
}
