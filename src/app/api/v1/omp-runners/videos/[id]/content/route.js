import { asyncOptions } from "@/sse/services/asyncProvider.js";
import { downloadOmpVideo } from "../../adapter.js";

export function OPTIONS() {
  return asyncOptions("GET, OPTIONS");
}

export async function GET(request, { params }) {
  return downloadOmpVideo(request, (await params).id);
}
