import { getProviderConnectionById } from "@/lib/localDb";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { disconnectAlibabaQuota, hasAlibabaQuotaSession } from "@/lib/alibabaQuota.js";
import { beginAlibabaQuotaLogin, cancelAlibabaQuotaLogin, getAlibabaQuotaLoginStatus } from "@/lib/alibabaQuotaLogin.js";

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
  const status = getAlibabaQuotaLoginStatus(connection.id);
  return json({ status: status === "connected" ? "idle" : status, connected: await hasAlibabaQuotaSession(connection) });
}

export async function POST(_request, { params }) {
  const connection = await getConnection(params);
  if (!connection) return json({ error: "Alibaba connection not found." }, 404);
  try {
    return json({ url: await beginAlibabaQuotaLogin(connection) });
  } catch {
    return json({ error: "Could not start the local Alibaba console callback." }, 503);
  }
}

export async function DELETE(_request, { params }) {
  const connection = await getConnection(params);
  if (!connection) return json({ error: "Alibaba connection not found." }, 404);
  cancelAlibabaQuotaLogin(connection.id);
  await disconnectAlibabaQuota(connection.id);
  return json({ connected: false });
}
