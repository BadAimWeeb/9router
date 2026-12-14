import { TABLES } from "../schema.js";

export default {
  version: 4,
  name: "local-quota-access",
  up(db) {
    // Versioned migrations precede additive column sync. Older databases
    // without quotaAccess never had a local-only setting to migrate.
    const columns = db.all("PRAGMA table_info(apiKeys)");
    if (!columns.some(c => c.name === "quotaAccess")) return;
    if (!columns.some(c => c.name === "localQuotaAccess")) {
      db.exec(`ALTER TABLE apiKeys ADD COLUMN localQuotaAccess ${TABLES.apiKeys.columns.localQuotaAccess}`);
    }
    db.run("UPDATE apiKeys SET quotaAccess = 'none', localQuotaAccess = 1 WHERE quotaAccess = 'local'");
  },
};
