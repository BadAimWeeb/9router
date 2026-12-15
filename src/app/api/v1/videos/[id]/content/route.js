import { handleVideoGet } from "@/sse/handlers/videoGeneration.js";
import { asyncOptions } from "@/sse/services/asyncProvider.js";

export function OPTIONS() {
  return asyncOptions(["GET", "OPTIONS"]);
}

export async function GET(request, { params }) {
  const { id } = await params;
  return handleVideoGet(request, id, { content: true });
}
