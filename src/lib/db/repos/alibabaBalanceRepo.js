import { getAdapter } from "../driver.js";
import { openAlibabaSecret, sealAlibabaSecret } from "../helpers/alibabaSecrets.js";
import { ALIBABA_STUDIO_PROVIDER } from "../../../../open-sse/config/alibabaStudio.js";

const associatedData = (id) => JSON.stringify(["alibaba-billing/v1", id]);

export async function getAlibabaBillingGrant(id) {
  const db = await getAdapter();
  return db.get("SELECT sealed FROM alibabaBillingCredentials WHERE connectionId = ?", [id])?.sealed;
}

export async function getAlibabaBillingConnectionIds() {
  const db = await getAdapter();
  return new Set(db.all("SELECT connectionId FROM alibabaBillingCredentials").map(({ connectionId }) => connectionId));
}

export async function openAlibabaBillingGrant(id, sealed) {
  return JSON.parse(await openAlibabaSecret(sealed, associatedData(id)));
}

export async function saveAlibabaBillingGrant(id, credentials) {
  const sealed = await sealAlibabaSecret(JSON.stringify(credentials), associatedData(id));
  const db = await getAdapter();
  const { changes } = db.run(`INSERT INTO alibabaBillingCredentials(connectionId, sealed)
    SELECT id, ? FROM providerConnections WHERE id = ? AND provider = ?
    ON CONFLICT(connectionId) DO UPDATE SET sealed = excluded.sealed`, [sealed, id, ALIBABA_STUDIO_PROVIDER]);
  return changes > 0;
}

export async function removeAlibabaBillingGrant(id) {
  const db = await getAdapter();
  db.run("DELETE FROM alibabaBillingCredentials WHERE connectionId = ?", [id]);
}
