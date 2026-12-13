import { handleAsyncResponse } from "@/sse/handlers/asyncResponses.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export function OPTIONS() {
  return asyncOptions(["GET", "DELETE", "OPTIONS"]);
}

export async function GET(request, { params }) {
  const { id } = await params;
  return handleAsyncResponse(request, id, "GET");
}

export async function DELETE(request, { params }) {
  const { id } = await params;
  return handleAsyncResponse(request, id, "DELETE");
}
