import { asyncError } from "@/sse/services/asyncProvider.js";
import { POST as geminiPost } from "@/app/api/v1beta/models/[...path]/route.js";
import { modelVideoRead } from "open-sse/providers/videoRead.js";
import { resolveProviderAlias } from "open-sse/services/model.js";

export { OPTIONS } from "@/app/api/v1beta/models/[...path]/route.js";

export async function POST(request, { params }) {
  const { provider, model, clientModel } = await params;
  // Some Gemini clients reject arbitrary model names locally; the base URL pins the real target.
  const action = /:(streamGenerateContent|generateContent)$/.exec(clientModel)?.[0];
  if (!action || !modelVideoRead(resolveProviderAlias(provider), model)) {
    return asyncError(404, "Unknown Gemini-compatible Astra endpoint.");
  }
  return geminiPost(request, { params: { path: [provider, `${model}${action}`] } });
}
