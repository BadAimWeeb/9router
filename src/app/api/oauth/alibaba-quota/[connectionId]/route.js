import { getProviderConnectionById } from "@/lib/db/index.js";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { disconnectAlibabaQuota, getAlibabaQuotaPeerProvider, hasAlibabaQuotaSession, reuseAlibabaQuotaSession, supportsAlibabaQuota } from "@/lib/alibabaQuota.js";
import { cancelAlibabaQuotaLogin, getManagedAlibabaQuotaLogin, startManagedAlibabaQuotaLogin } from "@/lib/alibabaQuotaLogin.js";
import { listAlibabaQuotaConnections } from "@/lib/db/repos/alibabaQuotaSessionsRepo.js";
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
  if (!supportsAlibabaQuota(connection)) return json({ error: "Alibaba quota tracking is not available for this region." }, 400);
  const login = getManagedAlibabaQuotaLogin(connection.id);
  const connected = await hasAlibabaQuotaSession(connection);
  const peerProvider = getAlibabaQuotaPeerProvider(connection.provider);
  if (connected || !peerProvider || login.status === "pending" || login.status === "verifying") return json({ ...login, connected });
  return json({ ...login, connected, reusable: await listAlibabaQuotaConnections(peerProvider) });
}

export async function POST(request, { params }) {
  if (!sameOrigin(request)) return json({ error: "Same-origin request required." }, 403);
  const connection = await getConnection(params);
  if (!connection) return json({ error: "Alibaba connection not found." }, 404);
  if (!supportsAlibabaQuota(connection)) return json({ error: "Alibaba quota tracking is not available for this region." }, 400);
  let reusing = false;
  try {
    const { profile = "default", reuseFrom } = await request.json();
    if (reuseFrom !== undefined) {
      reusing = true;
      if (typeof reuseFrom !== "string" || !reuseFrom) return json({ error: "Select an Alibaba connection." }, 400);
      const source = await getProviderConnectionById(reuseFrom);
      if (!source) return json({ error: "Alibaba connection not found." }, 404);
      const connected = await hasAlibabaQuotaSession(connection);
      const { status } = getManagedAlibabaQuotaLogin(connection.id);
      if (connected || status === "pending" || status === "verifying") {
        return json({ error: "Cancel the current sign-in or disconnect quota before reusing another account." }, 409);
      }
      cancelAlibabaQuotaLogin(connection.id);
      await reuseAlibabaQuotaSession(connection, source);
      return json({ status: "idle", connected: true });
    }
    return json(await startManagedAlibabaQuotaLogin(connection, profile), 202);
  } catch (error) {
    const message = reusing ? "Could not use the saved Alibaba sign-in. Reconnect the account or sign in directly." : "Could not start the Alibaba sign-in browser.";
    return json({ error: error.status ? error.message : message }, error instanceof SyntaxError ? 400 : error.status || 503);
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
