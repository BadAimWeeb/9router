import { createHash, createHmac, randomUUID } from "node:crypto";
import { fetch } from "undici";
import { getAlibabaBillingGrant, openAlibabaBillingGrant } from "./db/repos/alibabaBalanceRepo.js";

const endpoints = {
  international: "business.ap-southeast-1.aliyuncs.com",
  china: "business.aliyuncs.com",
};
const ALGORITHM = "ACS3-HMAC-SHA256";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const EMPTY_SHA256 = sha256("");
const UNAVAILABLE = "Alibaba Cloud account balance is unavailable. Check the billing credentials and permission in Edit Connection.";
const cache = new Map();

export function parseAlibabaBillingCredentials(body) {
  const { site = "international", accessKeyId, accessKeySecret, securityToken = "" } = body || {};
  if (typeof site !== "string" || !Object.hasOwn(endpoints, site)) return null;
  const id = typeof accessKeyId === "string" ? accessKeyId.trim() : "";
  const secret = typeof accessKeySecret === "string" ? accessKeySecret.trim() : "";
  const token = typeof securityToken === "string" ? securityToken.trim() : null;
  if (!/^[A-Za-z0-9]{8,128}$/.test(id) || !/^[A-Za-z0-9+/=_-]{8,128}$/.test(secret)
    || token === null || token.length > 16384 || /[^\x21-\x7e]/.test(token)) return null;
  return { site, accessKeyId: id, accessKeySecret: secret, ...(token ? { securityToken: token } : {}) };
}

function money(value) {
  // Keep decimal strings exact, including zero and a negative available amount.
  if (typeof value === "number" && Number.isFinite(value)) value = String(value);
  return typeof value === "string" && /^-?\d{1,32}(?:\.\d{1,12})?$/.test(value) ? value : undefined;
}

export async function queryAlibabaBalance({ site, accessKeyId, accessKeySecret, securityToken }) {
  const host = endpoints[site];
  const headers = {
    host,
    "x-acs-action": "QueryAccountBalance",
    "x-acs-content-sha256": EMPTY_SHA256,
    "x-acs-date": new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    "x-acs-signature-nonce": randomUUID(),
    "x-acs-version": "2017-12-14",
  };
  if (securityToken) headers["x-acs-security-token"] = securityToken;
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]}\n`).join("");
  const canonical = ["POST", "/", "", canonicalHeaders, signedHeaders, EMPTY_SHA256].join("\n");
  const signature = createHmac("sha256", accessKeySecret).update(`${ALGORITHM}\n${sha256(canonical)}`).digest("hex");
  headers.authorization = `${ALGORITHM} Credential=${accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`;
  headers.accept = "application/json";

  const response = await fetch(`https://${host}/`, { method: "POST", headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(UNAVAILABLE);
  }
  const body = await response.json();
  const currency = body?.Data?.Currency;
  const availableAmount = money(body?.Data?.AvailableAmount);
  const cashAmount = money(body?.Data?.AvailableCashAmount);
  if (body?.Success !== true || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) || (availableAmount === undefined && cashAmount === undefined)) {
    throw new Error(UNAVAILABLE);
  }
  return { currency, ...(availableAmount !== undefined ? { availableAmount } : {}), ...(cashAmount !== undefined ? { cashAmount } : {}) };
}

export async function getAlibabaBalance(id, { force = false } = {}) {
  let sealed;
  try { sealed = await getAlibabaBillingGrant(id); }
  catch { return { balanceMessage: UNAVAILABLE }; }
  if (!sealed) return null;
  let entry = cache.get(id);
  if (entry?.sealed === sealed) {
    if (entry.pending) return entry.pending;
    if (!force && entry.expiresAt > Date.now()) return entry.result;
  } else {
    entry = { sealed };
    if (!cache.has(id) && cache.size >= 128) cache.delete(cache.keys().next().value);
    cache.set(id, entry);
  }
  entry.pending = (async () => {
    try {
      entry.result = { balance: await queryAlibabaBalance(await openAlibabaBillingGrant(id, sealed)) };
    } catch {
      entry.result = { balanceMessage: UNAVAILABLE };
    } finally {
      entry.expiresAt = Date.now() + 60_000;
      entry.pending = null;
    }
    return entry.result;
  })();
  return entry.pending;
}
