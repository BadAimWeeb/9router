import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../../dataDir.js";
import { getAdapter } from "../driver.js";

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

export async function decryptAlibabaQuotaToken(connection, sealed) {
  const encrypted = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", await getKey(), encrypted.subarray(0, 12));
  decipher.setAAD(Buffer.from(associatedData(connection)));
  decipher.setAuthTag(encrypted.subarray(12, 28));
  return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString("utf8");
}

export async function saveAlibabaQuotaSession(connection, token, isCurrent) {
  const db = await getAdapter();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await getKey(), iv);
  cipher.setAAD(Buffer.from(associatedData(connection)));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
  if (!isCurrent()) throw new Error("Console login is no longer pending.");
  db.run(`INSERT INTO alibabaQuotaSessions(connectionId, provider, sealed) VALUES(?, ?, ?)
    ON CONFLICT(connectionId) DO UPDATE SET provider = excluded.provider, sealed = excluded.sealed`, [connection.id, connection.provider, sealed]);
  return sealed;
}

export async function removeAlibabaQuotaSession(id, sealed) {
  const db = await getAdapter();
  if (sealed === undefined) db.run("DELETE FROM alibabaQuotaSessions WHERE connectionId = ?", [id]);
  else db.run("DELETE FROM alibabaQuotaSessions WHERE connectionId = ? AND sealed = ?", [id, sealed]);
}
