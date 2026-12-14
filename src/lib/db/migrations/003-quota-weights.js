// Older templates used ordered independent balances followed by a shared base.
// Keep each quota's ID: the usage ledger references it, not its position.
export function upgradeQuotaSet(set) {
  if (!Array.isArray(set?.quotas) || set.baseWeight !== undefined ||
      !set.quotas.every(q => q && ["overlap", "separate", "fallback"].includes(q.mode) && q.weight === undefined)) return set;
  let weight = set.quotas.length;
  return {
    ...set,
    baseWeight: 0,
    quotas: set.quotas.map(({ mode, ...quota }) => ({
      ...quota, weight: mode === "overlap" ? 0 : weight--, stopOnExhaustion: mode === "separate",
    })),
  };
}

export default {
  version: 3,
  name: "quota-weights",
  up(db) {
    if (!db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'quotaSets'")) return;
    for (const { id, data } of db.all("SELECT id, data FROM quotaSets")) {
      const set = JSON.parse(data);
      const upgraded = upgradeQuotaSet(set);
      if (upgraded !== set) db.run("UPDATE quotaSets SET data = ? WHERE id = ?", [JSON.stringify(upgraded), id]);
    }
  },
};
