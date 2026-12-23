import { hostedVideoFileOptions, uploadHostedVideoFile } from "@/sse/services/hostedVideoFiles.js";

export const runtime = "nodejs";

export function OPTIONS() {
  return hostedVideoFileOptions("POST, OPTIONS");
}

export async function POST(request) {
  return uploadHostedVideoFile(request);
}
