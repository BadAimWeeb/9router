import { randomUUID } from "node:crypto";
import { API_KEY_NAME_MAX_LENGTH, KEY_LIMIT_MAX, QUOTA_WEIGHT_MAX } from "@/shared/constants/apiKeys.js";
import { KEY_ACCESS_MAX_ENTRIES } from "@/shared/constants/keyAccess.js";
import { validateKeyAccessInput } from "@/shared/utils/keyAccess.js";
import { validateKeyLimitInput } from "@/shared/utils/keyLimits.js";
import { getAdapter } from "../driver.js";
import { stringifyJson } from "../helpers/jsonCol.js";
import { readKeyModelGroups } from "./keyModelGroupsRepo.js";
import { limitToColumns } from "./apiKeysRepo.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODEL = /^[^@/*\s]+\/(?:\*|[^/*\s]+(?:\/[^/*\s]+)*)$/;
const validId = (id) => typeof id === "string" && UUID.test(id);
const validName = (name) => typeof name === "string" && name.trim() && !name.includes("\0") && name.length <= API_KEY_NAME_MAX_LENGTH;
const validPrice = (value) => Number.isFinite(value) && value >= 0 && value <= KEY_LIMIT_MAX.usd;
const validWeight = value => Number.isInteger(value) && value >= 0 && value <= QUOTA_WEIGHT_MAX;
const validPair = (prices) => validPrice(prices.input) && validPrice(prices.output);
const invalid = (error) => ({ ok: false, error });

function onlyFields(obj, fields) {
  return obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every((key) => fields.includes(key));
}

function validateScope(scope, groupRefs) {
  // Never normalize a malformed/blank entry into an empty (all models) scope.
  if (!Array.isArray(scope)) return invalid("scope must be an array");
  const access = validateKeyAccessInput({ restricted: true, allow: scope });
  if (!access.ok) return access;
  for (const raw of scope) {
    const entry = raw.trim();
    if (/^@group\//i.test(entry)) {
      if (!groupRefs.has(entry.toLowerCase())) return invalid("Unknown model group");
    } else if (!MODEL.test(entry) || entry.includes("\0")) {
      return invalid("Scope entries must be provider/model, provider/* or @group/<id>");
    }
  }
  return { ok: true, value: access.value.allow };
}

// Imports must carry their original IDs. On edits, an omitted quota ID denotes a new balance.
export function validateQuotaSet(input, { groups = [], action = "import" } = {}) {
  const create = action === "create";
  const fields = ["name", "quotas", "rates", "synthetic", "baseWeight"];
  if (!create) fields.push("id");
  if (!onlyFields(input, fields)) return invalid("Invalid quota set or unexpected field");
  const { baseWeight = 0 } = input;
  if (!validWeight(baseWeight)) return invalid(`Base weight must be an integer from 0 to ${QUOTA_WEIGHT_MAX}`);
  if (!create && !validId(input.id)) return invalid("Invalid quota set id");
  if (!validName(input.name)) return invalid(`Quota set name must be between 1 and ${API_KEY_NAME_MAX_LENGTH} characters`);
  for (const field of ["quotas", "rates"]) {
    if (!Array.isArray(input[field]) || input[field].length > KEY_ACCESS_MAX_ENTRIES) {
      return invalid(`${field} must be an array of at most ${KEY_ACCESS_MAX_ENTRIES} entries`);
    }
  }
  if (!onlyFields(input.synthetic, ["input", "output"]) || !validPair(input.synthetic)) {
    return invalid(`Synthetic input and output prices must be between 0 and ${KEY_LIMIT_MAX.usd}`);
  }

  const groupRefs = new Set(groups.map((group) => `@group/${group.id}`.toLowerCase()));
  const ids = new Set();
  const quotas = [];
  for (const quota of input.quotas) {
    if (!onlyFields(quota, ["id", "name", "mode", "weight", "stopOnExhaustion", "scope", "type", "value", "reset"])) return invalid("Invalid quota or unexpected field");
    if (!validName(quota.name)) return invalid(`Quota name must be between 1 and ${API_KEY_NAME_MAX_LENGTH} characters`);
    const hard = quota.mode === "hard";
    if ((!hard || quota.weight !== undefined) && !validWeight(quota.weight)) return invalid(`Weight must be an integer from 0 to ${QUOTA_WEIGHT_MAX}`);
    if (quota.stopOnExhaustion !== undefined && typeof quota.stopOnExhaustion !== "boolean") return invalid("stopOnExhaustion must be a boolean");
    if (quota.id !== undefined || action === "import") {
      if (!validId(quota.id)) return invalid("Invalid quota id");
      const id = quota.id.toLowerCase();
      if (ids.has(id)) return invalid("Duplicate quota id");
      ids.add(id);
    }
    if (typeof quota.value !== "number") return invalid("Quota value must be a number");
    const limit = validateKeyLimitInput({ limit: quota });
    if (!limit.ok) return limit;
    const scope = validateScope(quota.scope, groupRefs);
    if (!scope.ok) return scope;
    quotas.push({
      id: create || !quota.id ? randomUUID() : quota.id,
      name: quota.name.trim(), weight: hard ? 0 : quota.weight, stopOnExhaustion: hard || !!quota.stopOnExhaustion,
      scope: scope.value, ...limit.value.limit,
    });
  }

  const rates = [];
  for (const rate of input.rates) {
    const perMillion = rate?.mode === "perMillion";
    const fields = perMillion ? ["scope", "mode", "input", "output"] : ["scope", "mode", "value"];
    if (!onlyFields(rate, fields)) return invalid("Invalid rate or unexpected field");
    if (!perMillion && !["fixed", "multiplier"].includes(rate.mode)) return invalid("Invalid rate mode");
    if (perMillion ? !validPair(rate) : !validPrice(rate.value)) return invalid(`Rates must be between 0 and ${KEY_LIMIT_MAX.usd}`);
    const scope = validateScope(rate.scope, groupRefs);
    if (!scope.ok) return scope;
    rates.push({ ...rate, scope: scope.value });
  }
  return {
    ok: true,
    value: { id: create ? randomUUID() : input.id, name: input.name.trim(), baseWeight, quotas, rates, synthetic: input.synthetic },
  };
}

export async function getQuotaSet(id) {
  if (!id) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT data FROM quotaSets WHERE id = ?`, [id]);
  return row ? JSON.parse(row.data) : null;
}

export async function getQuotaSets() {
  const db = await getAdapter();
  return db.all(`SELECT data FROM quotaSets ORDER BY name COLLATE NOCASE, id`).map(({ data }) => JSON.parse(data));
}

export async function saveQuotaSet(input, action) {
  const db = await getAdapter();
  return db.transaction(() => {
    const checked = validateQuotaSet(input, { action, groups: readKeyModelGroups(db) });
    if (!checked.ok) return { error: checked.error, status: 400 };
    const set = checked.value;
    if (action === "create") {
      db.run(`INSERT INTO quotaSets(id, name, data) VALUES (?, ?, ?)`, [set.id, set.name, stringifyJson(set)]);
    } else {
      const row = db.get(`SELECT data FROM quotaSets WHERE id = ?`, [set.id]);
      if (!row) return { error: "Quota set not found", status: 404 };
      if (hasForeignQuota(input, JSON.parse(row.data))) return unknownQuota();
      db.run(`UPDATE quotaSets SET name = ?, data = ? WHERE id = ?`, [set.name, stringifyJson(set), set.id]);
    }
    return { set };
  });
}

export async function deleteQuotaSet(id) {
  if (!validId(id)) return { error: "Invalid quota set id", status: 400 };
  const db = await getAdapter();
  return db.transaction(() => {
    if (db.get(`SELECT 1 FROM apiKeys k, json_each(k.quotaSetIds) link WHERE link.value = ? LIMIT 1`, [id])) {
      return { error: "Unlink all API keys before deleting this quota set", status: 409 };
    }
    const { changes } = db.run(`DELETE FROM quotaSets WHERE id = ?`, [id]);
    return changes ? { ok: true } : { error: "Quota set not found", status: 404 };
  });
}

function hasForeignQuota(input, existing) {
  const ids = new Set(existing.quotas.map(q => q.id));
  return input.quotas.some(q => q.id && !ids.has(q.id));
}

const unknownQuota = () => ({ error: "Unknown quota id; omit the id for a new quota", status: 400 });

export function validQuotaSetIds(ids) {
  return Array.isArray(ids) && ids.length <= KEY_ACCESS_MAX_ENTRIES && ids.every(validId) && new Set(ids).size === ids.length;
}

// Personal rules precede linked templates. Never let SQL row order decide prices.
export function readAssignedQuotaSets(db, key) {
  const sets = key.personalQuotaSet ? [key.personalQuotaSet] : [];
  if (key.quotaSetIds?.length) {
    const rows = db.all(`SELECT s.data FROM json_each(?) link
      JOIN quotaSets s ON s.id = link.value ORDER BY link.key`, [stringifyJson(key.quotaSetIds)]);
    if (rows.length !== key.quotaSetIds.length) throw new Error("Assigned quota set not found");
    for (const row of rows) sets.push(JSON.parse(row.data));
  }
  return sets;
}

export async function hasQuotaBalances(key) {
  return readAssignedQuotaSets(await getAdapter(), key).some(set => set.quotas.length > 0);
}

export async function assignQuotaSet(input) {
  const bad = { error: "Invalid quota assignment", status: 400 };
  if (!onlyFields(input, ["keyIds", "action", "quotaSetId", "quotaSetIds", "personalQuotaSet", "limit"])) return bad;
  const { keyIds, action, quotaSetId, quotaSetIds, personalQuotaSet, limit } = input;
  const single = action !== undefined || quotaSetId !== undefined;
  const perKey = personalQuotaSet !== undefined || limit !== undefined;
  if (single) {
    if (!["link", "unlink"].includes(action) || !validId(quotaSetId) || quotaSetIds !== undefined || perKey) return bad;
  } else if (quotaSetIds === undefined ? !perKey : !validQuotaSetIds(quotaSetIds)) return bad;
  if (!Array.isArray(keyIds) || !keyIds.length || keyIds.some((id) => typeof id !== "string" || !id.trim() || id.includes("\0"))) {
    return { error: "keyIds must be a non-empty array of key ids", status: 400 };
  }
  if (new Set(keyIds).size !== keyIds.length) return { error: "Duplicate key id", status: 400 };
  if (perKey && keyIds.length !== 1) return bad;
  const checkedLimit = validateKeyLimitInput({ limit });
  if (!checkedLimit.ok) return { error: checkedLimit.error, status: 400 };

  const db = await getAdapter();
  return db.transaction(() => {
    const links = single ? [quotaSetId] : quotaSetIds;
    if (links?.length && db.get(`SELECT COUNT(*) AS n FROM quotaSets WHERE id IN (SELECT value FROM json_each(?))`, [stringifyJson(links)]).n !== links.length) {
      return { error: "Quota set not found", status: 404 };
    }
    const ids = stringifyJson(keyIds);
    const target = `id IN (SELECT value FROM json_each(?))`;
    const { count } = db.get(`SELECT COUNT(*) AS count FROM apiKeys WHERE ${target}`, [ids]);
    if (count !== keyIds.length) return { error: "API key not found", status: 404 };

    if (action === "link") {
      const missing = `NOT EXISTS (SELECT 1 FROM json_each(apiKeys.quotaSetIds) WHERE value = ?)`;
      if (db.get(`SELECT 1 FROM apiKeys WHERE ${target} AND ${missing} AND json_array_length(quotaSetIds) >= ? LIMIT 1`, [ids, quotaSetId, KEY_ACCESS_MAX_ENTRIES])) {
        return { error: `At most ${KEY_ACCESS_MAX_ENTRIES} templates per key`, status: 400 };
      }
      db.run(`UPDATE apiKeys SET quotaSetIds = json_insert(quotaSetIds, '$[#]', ?) WHERE ${target} AND ${missing}`, [quotaSetId, ids, quotaSetId]);
    } else if (action === "unlink") {
      db.run(`UPDATE apiKeys SET quotaSetIds = (SELECT json_group_array(value) FROM json_each(apiKeys.quotaSetIds) WHERE value != ?) WHERE ${target}`, [quotaSetId, ids]);
    } else if (personalQuotaSet !== undefined) {
      let data = null;
      if (personalQuotaSet !== null) {
        const row = db.get(`SELECT personalQuotaSet FROM apiKeys WHERE id = ?`, [keyIds[0]]);
        const existing = JSON.parse(row.personalQuotaSet);
        const checked = validateQuotaSet(personalQuotaSet, { action: existing ? "update" : "create", groups: readKeyModelGroups(db) });
        if (!checked.ok) return { error: checked.error, status: 400 };
        if (existing && checked.value.id !== existing.id) return bad;
        if (existing && hasForeignQuota(personalQuotaSet, existing)) return unknownQuota();
        data = stringifyJson(checked.value);
      }
      db.run(`UPDATE apiKeys SET personalQuotaSet = ? WHERE id = ?`, [data, keyIds[0]]);
    }
    if (quotaSetIds !== undefined) db.run(`UPDATE apiKeys SET quotaSetIds = ? WHERE ${target}`, [stringifyJson(quotaSetIds), ids]);
    if (limit !== undefined) {
      db.run(`UPDATE apiKeys SET limitType = ?, limitValue = ?, limitReset = ?, limitMode = ? WHERE id = ?`,
        [...limitToColumns(checkedLimit.value.limit), keyIds[0]]);
    }
    return { ok: true };
  });
}
