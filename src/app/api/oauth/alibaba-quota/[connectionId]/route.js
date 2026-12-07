import { getProviderConnectionById } from "@/lib/localDb";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { disconnectAlibabaQuota, hasAlibabaQuotaSession } from "@/lib/alibabaQuota.js";
import { cancelAlibabaQuotaLogin, getManagedAlibabaQuotaLogin, startManagedAlibabaQuotaLogin } from "@/lib/alibabaQuotaLogin.js";
import remoteLogin from "../../../../../../realtime/web-login-websocket.cjs";

const sameOrigin = (request) => remoteLogin.isSameOrigin(request.headers.get("origin"), request.headers.get("host"));

export const dynamic = "force-dynamic";

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function getConnection(params) {
  const { connectionId } = await params;
  const connection = await getProviderConnectionById(connectionId);
  return ALIBABA_CATALOG_PROVIDERS.includes(connection?.provider) ? connection : null;
}

export async function GET(_request, { params }) {
  const connection = await getConnection(params);
  if (!connection) return json({ error: "Alibaba connection not found." }, 404);
  return json({ ...getManagedAlibabaQuotaLogin(connection.id), connected: await hasAlibabaQuotaSession(connection) });
}

export async function POST(request, { params }) {
  if (!sameOrigin(request)) return json({ error: "Same-origin request required." }, 403);
  const connection = await getConnection(params);
  if (!connection) return json({ error: "Alibaba connection not found." }, 404);
  try {
    const { profile = "default" } = await request.json();
    return json(await startManagedAlibabaQuotaLogin(connection, profile), 202);
  } catch (error) {
    return json({ error: error.status ? error.message : "Could not start the Alibaba sign-in browser." }, error instanceof SyntaxError ? 400 : error.status || 503);
  }
}

export async function DELETE(request, { params }) {
  if (!sameOrigin(request)) return json({ error: "Same-origin request required." }, 403);
  const connection = await getConnection(params);
  if (!connection) return json({ error: "Alibaba connection not found." }, 404);
  cancelAlibabaQuotaLogin(connection.id);
  if (new URL(request.url).searchParams.get("cancel") === "1") {
    return json({ connected: await hasAlibabaQuotaSession(connection), status: "idle" });
  }
  await disconnectAlibabaQuota(connection.id);
  return json({ connected: false });
}
