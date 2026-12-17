import { handleSttStatus } from "@/sse/handlers/stt.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export const maxDuration = 300;

export function OPTIONS() {
  return asyncOptions(["GET", "OPTIONS"]);
}

export async function GET(request, { params }) {
  return handleSttStatus(request, (await params).id);
}
