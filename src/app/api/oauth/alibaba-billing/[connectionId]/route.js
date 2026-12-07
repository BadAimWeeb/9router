import { getProviderConnectionById } from "@/lib/db/index.js";
import { getAlibabaBillingGrant, removeAlibabaBillingGrant, saveAlibabaBillingGrant } from "@/lib/db/repos/alibabaBalanceRepo.js";
import { parseAlibabaBillingCredentials, queryAlibabaBalance } from "@/lib/alibabaBalance.js";
import { ALIBABA_STUDIO_PROVIDER } from "open-sse/config/alibabaStudio.js";
import remoteLogin from "../../../../../../realtime/web-login-websocket.cjs";

export const dynamic = "force-dynamic";

const json = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const notFound = () => json({ error: "Model Studio connection not found." }, 404);
const sameOrigin = (request) => remoteLogin.isSameOrigin(request.headers.get("origin"), request.headers.get("host"));

async function getStudioId(params) {
  const { connectionId } = await params;
  const connection = await getProviderConnectionById(connectionId);
  return connection?.provider === ALIBABA_STUDIO_PROVIDER ? connectionId : null;
}

export async function GET(_request, { params }) {
  const id = await getStudioId(params);
  if (!id) return notFound();
  return json({ configured: Boolean(await getAlibabaBillingGrant(id)) });
}

export async function PUT(request, { params }) {
  if (!sameOrigin(request)) return json({ error: "Same-origin request required." }, 403);
  const id = await getStudioId(params);
  if (!id) return notFound();
  const credentials = parseAlibabaBillingCredentials(await request.json().catch(() => null));
  if (!credentials) return json({ error: "Enter a valid Alibaba Cloud AccessKey ID and secret, and an STS token if required." }, 400);
  try {
    await queryAlibabaBalance(credentials);
  } catch {
    return json({ error: "Could not read the Alibaba Cloud account balance. Check the account site, credentials, and billing read permission." }, 422);
  }
  if (!await saveAlibabaBillingGrant(id, credentials)) return notFound();
  return json({ configured: true });
}

export async function DELETE(request, { params }) {
  if (!sameOrigin(request)) return json({ error: "Same-origin request required." }, 403);
  const id = await getStudioId(params);
  if (!id) return notFound();
  await removeAlibabaBillingGrant(id);
  return json({ configured: false });
}
