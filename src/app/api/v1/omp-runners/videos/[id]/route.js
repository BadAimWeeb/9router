import { asyncOptions } from "@/sse/services/asyncProvider.js";
import { pollOmpVideo } from "../adapter.js";

export function OPTIONS() {
  return asyncOptions("GET, OPTIONS");
}

export async function GET(request, { params }) {
  return pollOmpVideo(request, (await params).id);
}
