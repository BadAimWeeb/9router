const comboDisplayNameMigration = {
  version: 2,
  name: "combo-display-name",
  up(db) {
    const columns = db.all(`PRAGMA table_info(combos)`);
    // Partial legacy databases are completed by the additive schema sync below.
    if (columns.length === 0) return;
    if (!columns.some((column) => column.name === "displayName")) {
      db.exec(`ALTER TABLE combos ADD COLUMN displayName TEXT`);
    }
  },
};

export default comboDisplayNameMigration;
