import { handleAsyncResponse } from "@/sse/handlers/asyncResponses.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export function OPTIONS() {
  return asyncOptions(["POST", "OPTIONS"]);
}

export async function POST(request, { params }) {
  const { id } = await params;
  return handleAsyncResponse(request, id, "POST");
}
