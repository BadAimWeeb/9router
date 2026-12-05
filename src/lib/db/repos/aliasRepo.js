import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";

const aliasKv = makeKv("modelAliases");
const customKv = makeKv("customModels");
const displayNameKv = makeKv("modelDisplayNames");
const mitmKv = makeKv("mitmAlias");

// JSON tuple keys avoid collisions when either component contains a separator.
function displayNameKey(providerAlias, id) {
  return JSON.stringify([providerAlias, id]);
}

export async function getModelDisplayNames() {
  const entries = await displayNameKv.getAll();
  const names = {};
  for (const [key, displayName] of Object.entries(entries)) {
    try {
      const [providerAlias, id] = JSON.parse(key);
      if (providerAlias && id) names[`${providerAlias}/${id}`] = displayName;
    } catch { /* ignore malformed legacy/manual KV entries */ }
  }
  return names;
}

export async function setModelDisplayName(providerAlias, id, displayName) {
  const key = displayNameKey(providerAlias, id);
  if (displayName === null) await displayNameKv.remove(key);
  else await displayNameKv.set(key, displayName);
}

// modelAliases: key=alias, value=modelString
export async function getModelAliases() {
  return await aliasKv.getAll();
}

export async function setModelAlias(alias, model) {
  await aliasKv.set(alias, model);
}

export async function deleteModelAlias(alias) {
  await aliasKv.remove(alias);
}

// customModels: key=`${providerAlias}|${id}|${type}`, value=full model object
function customKey(providerAlias, id, type) {
  return `${providerAlias}|${id}|${type}`;
}

export async function getCustomModels() {
  const all = await customKv.getAll();
  return Object.values(all);
}

// Atomic upsert inside transaction to prevent duplicate races.
// Re-adding an existing model updates caps/name/transport without resetting omitted fields.
export async function addCustomModel({ providerAlias, id, type = "llm", name, displayName, caps, transport, upstreamModelId, upstreamFormat }) {
  const k = customKey(providerAlias, id, type);
  const db = await getAdapter();
  const cleanUpstream = typeof upstreamModelId === "string" && upstreamModelId.trim().length <= 256 && !/[\r\n\0]/.test(upstreamModelId)
    ? upstreamModelId.trim() : null;
  let added = false;
  db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [k]);
    if (row) {
      const prev = parseJson(row.value) || {};
      const next = {
        ...prev,
        ...(name ? { name } : {}),
        ...(caps !== undefined ? { caps } : {}),
        ...(transport ? { transport } : {}),
        ...(cleanUpstream ? { upstreamModelId: cleanUpstream } : {}),
        ...(upstreamFormat !== undefined ? { upstreamFormat } : {}),
      };
      if (displayName !== undefined) {
        if (displayName) next.displayName = displayName;
        else delete next.displayName;
      }
      db.run(`UPDATE kv SET value = ? WHERE scope = 'customModels' AND key = ?`, [stringifyJson(next), k]);
      return;
    }
    const value = stringifyJson({
      providerAlias,
      id,
      type,
      name: name || id,
      ...(displayName ? { displayName } : {}),
      ...(caps ? { caps } : {}),
      ...(transport ? { transport } : {}),
      ...(cleanUpstream ? { upstreamModelId: cleanUpstream } : {}),
      ...(upstreamFormat !== undefined ? { upstreamFormat } : {}),
    });
    db.run(`INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?)`, [k, value]);
    added = true;
  });
  return added;
}

export async function updateCustomModelDisplayName({ providerAlias, id, type = "llm", displayName }) {
  const k = customKey(providerAlias, id, type);
  const db = await getAdapter();
  let updated = null;
  db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [k]);
    if (!row) return;
    updated = parseJson(row.value) || {};
    if (displayName) updated.displayName = displayName;
    else delete updated.displayName;
    db.run(`UPDATE kv SET value = ? WHERE scope = 'customModels' AND key = ?`, [stringifyJson(updated), k]);
  });
  return updated;
}

export async function deleteCustomModel({ providerAlias, id, type = "llm" }) {
  await customKv.remove(customKey(providerAlias, id, type));
}

// mitmAlias: key=toolName, value=mappings object
export async function getMitmAlias(toolName) {
  if (toolName) {
    const v = await mitmKv.get(toolName);
    return v || {};
  }
  return await mitmKv.getAll();
}

export async function setMitmAliasAll(toolName, mappings) {
  await mitmKv.set(toolName, mappings || {});
}
