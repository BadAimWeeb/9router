import { asyncOptions } from "@/sse/services/asyncProvider.js";
import { submitOmpVideo } from "./adapter.js";

export function OPTIONS() {
  return asyncOptions("POST, OPTIONS");
}

export function POST(request) {
  return submitOmpVideo(request);
}
