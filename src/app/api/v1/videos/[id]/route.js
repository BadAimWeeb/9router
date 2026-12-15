import { handleVideoGet } from "@/sse/handlers/videoGeneration.js";

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, *",
    },
  });
}

/** GET /v1/videos/{request_id} - poll async video job status */
export async function GET(request, { params }) {
  const { id } = await params;
  return await handleVideoGet(request, id);
}
