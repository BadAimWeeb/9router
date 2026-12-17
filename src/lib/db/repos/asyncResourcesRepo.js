import { randomUUID } from "node:crypto";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const PREFIX = { response: "resp_9r_", batch: "batch_9r_", file: "file-9r-", video: "video_9r_", transcription: "stt_9r_" };

function decode(row) {
  return row && { ...row, metadata: parseJson(row.metadata, {}) };
}

export async function insertAsyncResource({ keyId, kind, provider, connectionId, credentialDigest, upstreamId, metadata }) {
  const db = await getAdapter();
  db.run(`INSERT INTO asyncResources (id, keyId, kind, provider, connectionId, credentialDigest, upstreamId, metadata, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (keyId, kind, connectionId, credentialDigest, upstreamId) DO NOTHING`,
    [PREFIX[kind] + randomUUID(), keyId, kind, provider, connectionId, credentialDigest, upstreamId, stringifyJson(metadata), Math.floor(Date.now() / 1000)]);
  return decode(db.get(`SELECT * FROM asyncResources WHERE keyId = ? AND kind = ? AND connectionId = ? AND credentialDigest = ? AND upstreamId = ?`,
    [keyId, kind, connectionId, credentialDigest, upstreamId]));
}

export async function readAsyncResource(keyId, kind, id) {
  const db = await getAdapter();
  return decode(db.get(`SELECT * FROM asyncResources WHERE keyId = ? AND kind = ? AND id = ?`, [keyId, kind, id]));
}

export async function readAsyncResources(keyId, kind) {
  const db = await getAdapter();
  return db.all(`SELECT * FROM asyncResources WHERE keyId = ? AND kind = ? ORDER BY createdAt DESC, id DESC`, [keyId, kind]).map(decode);
}

export async function removeAsyncResource(keyId, kind, id) {
  const db = await getAdapter();
  db.run(`DELETE FROM asyncResources WHERE keyId = ? AND kind = ? AND id = ?`, [keyId, kind, id]);
}

export async function hasAsyncUsageReceipt(id) {
  const db = await getAdapter();
  return !!db.get(`SELECT 1 FROM asyncUsageReceipts WHERE id = ?`, [id]);
}
