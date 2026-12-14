import { TABLES } from "../schema.js";

export default {
  version: 5,
  name: "composable-quotas",
  up(db) {
    const columns = db.all("PRAGMA table_info(apiKeys)");
    if (!columns.some(c => c.name === "quotaSetId")) return;
    // The runner syncs missing columns after migrations. Create the list now
    // so the original set IDs (and their usage balances) survive the cutover.
    if (!columns.some(c => c.name === "quotaSetIds")) {
      db.exec(`ALTER TABLE apiKeys ADD COLUMN quotaSetIds ${TABLES.apiKeys.columns.quotaSetIds}`);
    }
    db.run("UPDATE apiKeys SET quotaSetIds = json_array(quotaSetId) WHERE quotaSetId IS NOT NULL AND quotaSetIds = '[]'");
    db.exec("ALTER TABLE apiKeys DROP COLUMN quotaSetId");
  },
};
