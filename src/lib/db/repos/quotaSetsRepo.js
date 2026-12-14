import { randomUUID } from "node:crypto";
import { API_KEY_NAME_MAX_LENGTH, KEY_LIMIT_MAX, QUOTA_WEIGHT_MAX } from "@/shared/constants/apiKeys.js";
import { KEY_ACCESS_MAX_ENTRIES } from "@/shared/constants/keyAccess.js";
import { validateKeyAccessInput } from "@/shared/utils/keyAccess.js";
import { validateKeyLimitInput } from "@/shared/utils/keyLimits.js";
import { getAdapter } from "../driver.js";
import { stringifyJson } from "../helpers/jsonCol.js";
import { readKeyModelGroups } from "./keyModelGroupsRepo.js";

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
    if (!onlyFields(quota, ["id", "name", "weight", "stopOnExhaustion", "scope", "type", "value", "reset"])) return invalid("Invalid quota or unexpected field");
    if (!validName(quota.name)) return invalid(`Quota name must be between 1 and ${API_KEY_NAME_MAX_LENGTH} characters`);
    if (!validWeight(quota.weight)) return invalid(`Weight must be an integer from 0 to ${QUOTA_WEIGHT_MAX}`);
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
      name: quota.name.trim(), weight: quota.weight, stopOnExhaustion: quota.stopOnExhaustion ?? false,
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
      const existing = new Set(JSON.parse(row.data).quotas.map((quota) => quota.id));
      if (input.quotas.some((quota) => quota.id && !existing.has(quota.id))) {
        return { error: "Unknown quota id; omit the id for a new quota", status: 400 };
      }
      db.run(`UPDATE quotaSets SET name = ?, data = ? WHERE id = ?`, [set.name, stringifyJson(set), set.id]);
    }
    return { set };
  });
}

export async function deleteQuotaSet(id) {
  if (!validId(id)) return { error: "Invalid quota set id", status: 400 };
  const db = await getAdapter();
  return db.transaction(() => {
    if (db.get(`SELECT 1 FROM apiKeys WHERE quotaSetId = ? LIMIT 1`, [id])) {
      return { error: "Unlink all API keys before deleting this quota set", status: 409 };
    }
    const { changes } = db.run(`DELETE FROM quotaSets WHERE id = ?`, [id]);
    return changes ? { ok: true } : { error: "Quota set not found", status: 404 };
  });
}

export async function assignQuotaSet(input) {
  if (!onlyFields(input, ["keyIds", "quotaSetId"])) return { error: "Invalid assignment or unexpected field", status: 400 };
  const { keyIds, quotaSetId } = input;
  if (quotaSetId !== null && !validId(quotaSetId)) return { error: "Invalid quota set id", status: 400 };
  if (!Array.isArray(keyIds) || !keyIds.length || keyIds.some((id) => typeof id !== "string" || !id.trim() || id.includes("\0"))) {
    return { error: "keyIds must be a non-empty array of key ids", status: 400 };
  }
  if (new Set(keyIds).size !== keyIds.length) return { error: "Duplicate key id", status: 400 };

  const db = await getAdapter();
  return db.transaction(() => {
    if (quotaSetId !== null && !db.get(`SELECT 1 FROM quotaSets WHERE id = ?`, [quotaSetId])) {
      return { error: "Quota set not found", status: 404 };
    }
    // A single bound array works even for batches larger than SQLite's parameter limit.
    const ids = stringifyJson(keyIds);
    const { count } = db.get(`SELECT COUNT(*) AS count FROM apiKeys WHERE id IN (SELECT value FROM json_each(?))`, [ids]);
    if (count !== keyIds.length) return { error: "API key not found", status: 404 };
    db.run(`UPDATE apiKeys SET quotaSetId = ? WHERE id IN (SELECT value FROM json_each(?))`, [quotaSetId, ids]);
    return { ok: true };
  });
}
