const localQuotaMigration = {
  version: 4,
  name: "local-quota-access",
  up(db) {
    // Versioned migrations precede additive column sync. Older databases
    // without quotaAccess never had a local-only setting to migrate.
    const columns = db.all("PRAGMA table_info(apiKeys)");
    if (!columns.some(c => c.name === "quotaAccess")) return;
    // Local balances are now unconditional. On a skip-version upgrade just
    // retire the old upstream mode without creating an obsolete column.
    db.run("UPDATE apiKeys SET quotaAccess = 'none' WHERE quotaAccess = 'local'");
  },
};

export default localQuotaMigration;
