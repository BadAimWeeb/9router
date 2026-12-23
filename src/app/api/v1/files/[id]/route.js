import { deleteHostedVideoFile, getHostedVideoFile, hostedVideoFileOptions } from "@/sse/services/hostedVideoFiles.js";

export const runtime = "nodejs";

export function OPTIONS() {
  return hostedVideoFileOptions("GET, DELETE, OPTIONS");
}

export async function GET(request, { params }) {
  return getHostedVideoFile(request, (await params).id);
}

export async function DELETE(request, { params }) {
  return deleteHostedVideoFile(request, (await params).id);
}
