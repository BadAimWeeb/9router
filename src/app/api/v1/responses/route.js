import { handleChat } from "@/sse/handlers/chat.js";
import { maybeCreateAsyncResponse } from "@/sse/handlers/asyncResponses.js";
import { asyncError } from "@/sse/services/asyncProvider.js";
import { initTranslators } from "open-sse/translator/index.js";
import { usesVideoRead } from "open-sse/translator/schema/videoRead.js";
import { handleHostedVideo, usesHostedVideo } from "@/sse/handlers/hostedVideo.js";

let initialized = false;

async function ensureInitialized() {
  if (!initialized) {
    await initTranslators();
    initialized = true;
  }
}

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, *"
    }
  });
}

/**
 * POST /v1/responses - native async Responses or the standard translation path.
 */
export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return asyncError(400, "Invalid JSON body.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return asyncError(400, "Expected a JSON object.");
  if (usesHostedVideo(body)) {
    await ensureInitialized();
    return handleHostedVideo(request, body, handleChat);
  }
  const nativeResponse = usesVideoRead(body) ? null : await maybeCreateAsyncResponse(request, body);
  if (nativeResponse) return nativeResponse;
  await ensureInitialized();
  return await handleChat(request, null, body);
}
