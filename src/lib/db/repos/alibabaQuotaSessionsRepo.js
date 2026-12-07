import { openAlibabaSecret, sealAlibabaSecret } from "../helpers/alibabaSecrets.js";
import { getAdapter } from "../driver.js";
import { ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_PROVIDER, supportsAlibabaStudioConsole } from "../../../../open-sse/config/alibabaStudio.js";

function associatedData({ id, provider }) {
  return JSON.stringify(["alibaba-quota/v1", id, provider]);
}

export async function getAlibabaQuotaSession(connection) {
  const db = await getAdapter();
  return db.get("SELECT sealed FROM alibabaQuotaSessions WHERE connectionId = ? AND provider = ?", [connection.id, connection.provider])?.sealed;
}

export async function listAlibabaQuotaConnections(provider) {
  const db = await getAdapter();
  return db.all(`SELECT c.id, COALESCE(NULLIF(c.name, ''), c.id) AS name, c.provider
    FROM providerConnections c JOIN alibabaQuotaSessions s ON c.id = s.connectionId AND c.provider = s.provider
    WHERE c.provider = ? AND (c.provider <> ? OR COALESCE(json_extract(c.data, '$.providerSpecificData.region'), ?) = ?)
    ORDER BY c.priority, c.id`, [provider, ALIBABA_STUDIO_PROVIDER, ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_DEFAULT_REGION]);
}

export function decryptAlibabaQuotaToken(connection, sealed) {
  return openAlibabaSecret(sealed, associatedData(connection));
}

export async function saveAlibabaQuotaSession(connection, token, isCurrent, source) {
  const db = await getAdapter();
  const sealed = await sealAlibabaSecret(token, associatedData(connection));
  if (isCurrent && !isCurrent()) throw new Error("Console login is no longer pending.");
  if (connection.provider === ALIBABA_STUDIO_PROVIDER) {
    const row = db.get("SELECT data FROM providerConnections WHERE id = ? AND provider = ?", [connection.id, connection.provider]);
    if (!row || !supportsAlibabaStudioConsole(JSON.parse(row.data).providerSpecificData)) {
      throw Object.assign(new Error("Alibaba Studio quota tracking is only available in Singapore."), { status: 409 });
    }
  }
  if (source) {
    // Copy only the grant the operator selected, and never overwrite a login
    // that connected the destination while Alibaba was verifying the copy.
    const { changes } = db.run(`INSERT INTO alibabaQuotaSessions(connectionId, provider, sealed)
      SELECT ?, ?, ? FROM alibabaQuotaSessions WHERE connectionId = ? AND provider = ? AND sealed = ?
      ON CONFLICT(connectionId) DO NOTHING`,
    [connection.id, connection.provider, sealed, source.id, source.provider, source.sealed]);
    if (!changes) throw Object.assign(new Error("The saved quota sessions changed. Reopen Edit Connection and try again."), { status: 409 });
    return sealed;
  }
  db.run(`INSERT INTO alibabaQuotaSessions(connectionId, provider, sealed) VALUES(?, ?, ?)
    ON CONFLICT(connectionId) DO UPDATE SET provider = excluded.provider, sealed = excluded.sealed`, [connection.id, connection.provider, sealed]);
  return sealed;
}

export async function removeAlibabaQuotaSession(id, sealed) {
  const db = await getAdapter();
  if (sealed === undefined) db.run("DELETE FROM alibabaQuotaSessions WHERE connectionId = ?", [id]);
  else db.run("DELETE FROM alibabaQuotaSessions WHERE connectionId = ? AND sealed = ?", [id, sealed]);
}
