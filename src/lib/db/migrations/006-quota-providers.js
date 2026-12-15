const quotaProvidersMigration = {
  version: 6,
  name: "quota-providers",
  up(db) {
    // The additive schema sync installs quotaProviders as NULL (inherit).
    // Existing local flags, including false, have no effect on either scope.
    const columns = db.all("PRAGMA table_info(apiKeys)");
    if (columns.some(c => c.name === "localQuotaAccess")) {
      db.exec("ALTER TABLE apiKeys DROP COLUMN localQuotaAccess");
    }
  },
};

export default quotaProvidersMigration;
