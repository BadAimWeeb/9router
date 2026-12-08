import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../../dataDir.js";
import { getAdapter } from "../driver.js";
import { ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_PROVIDER, supportsAlibabaStudioConsole } from "../../../../open-sse/config/alibabaStudio.js";

const keyPath = path.join(DATA_DIR, "alibaba-quota.key");
let keyPromise;

async function loadKey() {
  try {
    return await readFile(keyPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(DATA_DIR, { recursive: true });
  const staging = await mkdtemp(path.join(DATA_DIR, ".alibaba-quota-"));
  try {
    const file = path.join(staging, "key");
    const key = randomBytes(32);
    await writeFile(file, key, { mode: 0o600 });
    try {
      // Publish the complete key without replacing one created by another worker.
      await link(file, keyPath);
      return key;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return await readFile(keyPath);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function getKey() {
  return keyPromise ??= loadKey().catch((error) => {
    keyPromise = undefined;
    throw error;
  });
}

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

export async function decryptAlibabaQuotaToken(connection, sealed) {
  const encrypted = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", await getKey(), encrypted.subarray(0, 12));
  decipher.setAAD(Buffer.from(associatedData(connection)));
  decipher.setAuthTag(encrypted.subarray(12, 28));
  return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString("utf8");
}

export async function saveAlibabaQuotaSession(connection, token, isCurrent, source) {
  const db = await getAdapter();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await getKey(), iv);
  cipher.setAAD(Buffer.from(associatedData(connection)));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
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
