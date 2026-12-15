// Per-API-key upstream visibility for /api/quota and /api/v1/key:
//   * "none"                 — local balances only; /api/quota returns 403.
//   * "full"                 — real connection names/emails and quota numbers.
//   * "anonymized-account"   — per-connection rows, identities replaced with
//                              stable one-way labels (conn-<hash>).
//   * "anonymized-aggregate" — same as anonymized-account, plus connections of
//                              the same provider are merged into one aggregate
//                              row per provider whenever every member carries
//                              numeric used/total.
// Local balances never depend on this setting.

export const QUOTA_ACCESS_NONE = "none";
export const QUOTA_ACCESS_FULL = "full";
export const QUOTA_ACCESS_ACCOUNT = "anonymized-account";
export const QUOTA_ACCESS_AGGREGATE = "anonymized-aggregate";
export const QUOTA_ACCESS_MODES = [
  QUOTA_ACCESS_NONE,
  QUOTA_ACCESS_FULL,
  QUOTA_ACCESS_ACCOUNT,
  QUOTA_ACCESS_AGGREGATE,
];

// Deny-by-default for anything arriving without a known value (legacy rows,
// bad backups, tampered PUT bodies) — upstream access must be explicit.
export function normalizeQuotaAccess(value) {
  return QUOTA_ACCESS_MODES.includes(value) ? value : QUOTA_ACCESS_NONE;
}

// null inherits the key's inference scope. An explicit list is independent;
// an empty list grants nothing, including when restored from a backup.
export function validateQuotaProviders(value) {
  if (value === null) return { ok: true, value: null };
  if (!Array.isArray(value) || value.length > 200 || value.some(id =>
    typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,255}$/i.test(id.trim()))) {
    return { ok: false, error: "quotaProviders must be null or an array of up to 200 provider IDs" };
  }
  return { ok: true, value: [...new Set(value.map(id => id.trim().toLowerCase()))] };
}

// Stable one-way label for a connection in anonymized mode. Salt makes the
// mapping different per 9router instance so ids can't be cross-indexed.
export function anonymizeConnectionLabel(connection, machineId) {
  if (!connection) return "conn-?";
  const input = `${connection.id || connection.name || "?"}`;
  let h = 0;
  const salted = `${machineId || "9r"}:${input}`;
  for (let i = 0; i < salted.length; i++) {
    h = (h * 31 + salted.charCodeAt(i)) >>> 0;
  }
  return `conn-${h.toString(36)}`;
}
