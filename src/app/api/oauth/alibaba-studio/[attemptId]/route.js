import { provisionAlibabaStudio } from "@/lib/alibabaStudioOnboarding.js";
import { cancelAlibabaQuotaLogin, getManagedAlibabaQuotaLogin, startManagedAlibabaQuotaLogin } from "@/lib/alibabaQuotaLogin.js";
import { ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_PROVIDER, supportsAlibabaStudioConsole } from "open-sse/config/alibabaStudio.js";
import remoteLogin from "../../../../../../realtime/web-login-websocket.cjs";

export const dynamic = "force-dynamic";

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function sameOrigin(request) {
  return remoteLogin.isSameOrigin(request.headers.get("origin"), request.headers.get("host"));
}

async function attemptKey(params) {
  const { attemptId } = await params;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(attemptId) ? `studio-onboarding:${attemptId}` : null;
}

export async function GET(_request, { params }) {
  const id = await attemptKey(params);
  return id ? json(getManagedAlibabaQuotaLogin(id)) : json({ error: "Invalid sign-in attempt." }, 400);
}

export async function POST(request, { params }) {
  if (!sameOrigin(request)) return json({ error: "Same-origin request required." }, 403);
  const id = await attemptKey(params);
  if (!id) return json({ error: "Invalid sign-in attempt." }, 400);
  try {
    const { profile = "default", region = ALIBABA_STUDIO_DEFAULT_REGION } = await request.json();
    const providerSpecificData = { region };
    if (!supportsAlibabaStudioConsole(providerSpecificData)) return json({ error: "Model Studio browser onboarding is available for Singapore only." }, 400);
    return json(await startManagedAlibabaQuotaLogin({ id, provider: ALIBABA_STUDIO_PROVIDER, providerSpecificData }, profile, provisionAlibabaStudio), 202);
  } catch (error) {
    return json({ error: error.status ? error.message : "Could not start the Model Studio sign-in browser." }, error instanceof SyntaxError ? 400 : error.status || 503);
  }
}

export async function DELETE(request, { params }) {
  if (!sameOrigin(request)) return json({ error: "Same-origin request required." }, 403);
  const id = await attemptKey(params);
  if (!id) return json({ error: "Invalid sign-in attempt." }, 400);
  cancelAlibabaQuotaLogin(id);
  return json({ status: "idle" });
}
