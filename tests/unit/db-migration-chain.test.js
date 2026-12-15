// Verify schema migration chain runs correctly across versions.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-mig-"));
  process.env.DATA_DIR = tempDir;
  // Reset global singleton so each test gets fresh adapter pointed at tempDir
  delete global._dbAdapter;
  vi.resetModules();
});

afterEach(() => {
  // Close adapter to release file handles before rm
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("Schema migrations", () => {
  it("fresh DB → applies migrations & stamps schemaVersion", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { latestVersion } = await import("@/lib/db/migrations/index.js");
    const db = await getAdapter();
    const row = db.get(`SELECT value FROM _meta WHERE key='schemaVersion'`);
    expect(parseInt(row.value, 10)).toBe(latestVersion());

    const tables = db.all(`SELECT name FROM sqlite_master WHERE type='table'`).map(t => t.name);
    expect(tables).toEqual(expect.arrayContaining([
      "_meta", "settings", "providerConnections", "providerNodes",
      "proxyPools", "apiKeys", "combos", "kv", "usageHistory", "usageDaily", "requestDetails",
    ]));
  });

  it("existing DB at older schemaVersion → re-applies pending migrations on restart", async () => {
    // 1st boot
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.run(`INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, ['{"foo":"bar"}']);
    db.run(`UPDATE _meta SET value = '0' WHERE key = 'schemaVersion'`);
    db.close?.();

    // 2nd boot: full reset to simulate process restart
    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter: getAdapter2 } = await import("@/lib/db/driver.js");
    const { latestVersion } = await import("@/lib/db/migrations/index.js");
    const db2 = await getAdapter2();
    const row = db2.get(`SELECT value FROM _meta WHERE key='schemaVersion'`);
    expect(parseInt(row.value, 10)).toBe(latestVersion());

    const settings = db2.get(`SELECT data FROM settings WHERE id=1`);
    expect(JSON.parse(settings.data)).toEqual({ foo: "bar" });
  });

  it("preserves linked balances and original independent priority on upgrade", async () => {
    const db = await (await import("@/lib/db/driver.js")).getAdapter();
    const quotas = ["fallback", "overlap", "separate"].map((mode, i) => ({
      id: `q${i}`, name: mode, mode, type: "tokens", reset: "never", value: 100, scope: [],
    }));
    db.run("INSERT INTO quotaSets VALUES (?, ?, ?)", ["s", "Team", JSON.stringify({ id: "s", name: "Team", quotas, rates: [] })]);
    db.run("INSERT INTO quotaUsage VALUES (?, ?, ?, ?, ?, ?)", ["k", "s", "q2", "2026-01-01", 1, 35]);
    db.exec("ALTER TABLE apiKeys DROP COLUMN quotaSetIds");
    db.exec("ALTER TABLE apiKeys DROP COLUMN personalQuotaSet");
    db.exec("ALTER TABLE apiKeys ADD COLUMN quotaSetId TEXT");
    db.run(`INSERT INTO apiKeys(id, key, createdAt, quotaSetId) VALUES ('k', 'linked', '2026-01-01', 's'), ('u', 'unlinked', '2026-01-01', NULL)`);
    db.run("UPDATE _meta SET value = '2' WHERE key = 'schemaVersion'");
    db.close();
    delete global._dbAdapter;
    vi.resetModules();
    const { getQuotaSummary } = await import("@/lib/db/repos/quotaUsageRepo.js");
    const { getApiKeyById } = await import("@/lib/db/repos/apiKeysRepo.js");
    const linked = await getApiKeyById("k");
    expect(linked).toMatchObject({ quotaSetIds: ["s"], personalQuotaSet: null });
    expect(await getApiKeyById("u")).toMatchObject({ quotaSetIds: [], personalQuotaSet: null });
    const upgraded = await (await import("@/lib/db/driver.js")).getAdapter();
    expect(upgraded.all("PRAGMA table_info(apiKeys)").map(c => c.name)).not.toContain("quotaSetId");
    const summary = await getQuotaSummary(linked);
    expect(summary.quotaStatuses.map(q => q.id)).toEqual(["q0", "q2", "q1"]);
    expect(summary.quotaStatuses[1]).toMatchObject({ stopOnExhaustion: true, status: { used: 35 } });
    expect(summary.quotaStatuses[2].weight).toBe(summary.baseWeight);
  });

  it("keeps pre-mode limits weighted on upgrade and round-trips hard limits", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const adapter = await getAdapter();
    adapter.exec("ALTER TABLE apiKeys DROP COLUMN limitMode");
    adapter.run(`INSERT INTO apiKeys(id, key, createdAt, limitType, limitValue, limitReset)
      VALUES ('legacy', 'old-key', '2026-01-01', 'tokens', 100, 'daily')`);
    adapter.close?.();
    delete global._dbAdapter;
    vi.resetModules();

    const db = await import("@/lib/db/index.js");
    const weighted = { type: "tokens", value: 100, reset: "daily" };
    const hard = { ...weighted, mode: "hard" };
    expect((await db.getApiKeyById("legacy")).limit).toEqual(weighted);
    const created = await db.createApiKey("Hard", "machine", { limit: hard });
    expect((await db.getApiKeyByKey(created.key)).limit).toEqual(hard);
    const backup = await db.exportDb();
    await db.importDb(backup);
    expect((await db.getApiKeyById("legacy")).limit).toEqual(weighted);
    expect((await db.updateApiKey(created.id, { name: "Renamed" })).limit).toEqual(hard);
    expect((await db.updateApiKey(created.id, { limit: { ...weighted, mode: "weighted" } })).limit).toEqual(weighted);
    expect((await db.updateApiKey(created.id, { limit: hard })).limit).toEqual(hard);
    const invalid = { ...created, limit: { ...weighted, mode: "unknown" } };
    await expect(db.importDb({ apiKeys: [invalid] })).rejects.toThrow(/limit.mode/);
    expect((await db.getApiKeyById(created.id)).limit).toEqual(hard);
    expect((await db.updateApiKey(created.id, { limit: null })).limit).toBeNull();
  });

  it("counts successful historical charges once per key and hard-limit period", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    const { getApiKeyPeriodUsage } = await import("@/lib/db/index.js");
    const now = new Date(2026, 0, 5, 12);
    const day = n => new Date(2026, 0, n).toISOString();
    for (const row of [
      [day(5), "k", null, 1, null, null],
      [day(5), "k", "success", 9, 2, null],
      [day(5), "k", "201", 9, 0, 3],
      [day(5), "k", "ok", 9, 0, 0],
      [day(5), "k", "failed", 9, null, null],
      [day(5), "other", "ok", 9, null, null],
      [day(4), "k", "ok", 9, null, null],
      [day(6), "k", "ok", 9, null, null],
    ]) {
      db.run(`INSERT INTO usageHistory(timestamp, apiKey, status, cost, baseCost, billedCost, promptTokens, completionTokens)
        VALUES (?, ?, ?, ?, ?, ?, 5, 2)`, row);
    }
    expect(await getApiKeyPeriodUsage("k", "daily", now, "hard")).toEqual({ cost: 6, tokens: 28 });
    expect(await getApiKeyPeriodUsage("k", "never", now, "hard")).toEqual({ cost: 24, tokens: 42 });
  });

  it("imports legacy links and round-trips ordered templates and personal balances", async () => {
    const db = await import("@/lib/db/index.js");
    const set = {
      id: "12345678-1234-4321-8123-123456789abc", name: "Team", baseWeight: 2,
      synthetic: { input: 1, output: 2 }, rates: [], quotas: [],
    };
    const second = { ...set, id: "22345678-1234-4321-8123-123456789abc", name: "Shared" };
    const personalQuotaSet = {
      ...set, id: "32345678-1234-4321-8123-123456789abc", name: "Personal",
      quotas: [{
        id: "42345678-1234-4321-8123-123456789abc", name: "Tokens", type: "tokens", value: 100,
        weight: 3, reset: "never", scope: [], stopOnExhaustion: true,
      }],
    };
    const key = { id: "k", key: "secret" };
    const quotaSets = [set, second];
    const legacy = await db.importDb({ quotaSets, apiKeys: [{ ...key, quotaSetId: set.id }] });
    expect(legacy.apiKeys[0]).toMatchObject({ quotaSetIds: [set.id], personalQuotaSet: null });
    expect(legacy.apiKeys[0]).not.toHaveProperty("quotaSetId");

    const composed = { ...key, quotaSetIds: [second.id, set.id], personalQuotaSet };
    const backup = await db.importDb({ quotaSets, apiKeys: [composed] });
    expect(backup.apiKeys[0]).toMatchObject(composed);
    const adapter = await (await import("@/lib/db/driver.js")).getAdapter();
    adapter.run("INSERT INTO quotaUsage VALUES (?, ?, ?, ?, ?, ?)", [key.id, personalQuotaSet.id, personalQuotaSet.quotas[0].id, "2026-01-01", 1, 35]);
    await db.importDb(backup);
    const { getQuotaSummary } = await import("@/lib/db/repos/quotaUsageRepo.js");
    const summary = await getQuotaSummary(await db.getApiKeyById(key.id));
    expect(summary.quotaStatuses[0]).toMatchObject({ setId: personalQuotaSet.id, status: { used: 35 } });

    for (const invalid of [
      { quotaSetIds: set.id }, { quotaSetIds: [set.id, set.id] }, { quotaSetIds: [personalQuotaSet.id] },
      { personalQuotaSet: set }, { personalQuotaSet: { ...personalQuotaSet, quotas: [{}] } },
    ]) {
      await expect(db.importDb({ quotaSets, apiKeys: [{ ...composed, ...invalid }] })).rejects.toThrow(/apiKeys k/);
    }
    expect(await db.getApiKeyById(key.id)).toMatchObject(composed);
  });

  it("keeps legacy local-only keys local without changing upstream grants", async () => {
    const db = await (await import("@/lib/db/driver.js")).getAdapter();
    const keys = await import("@/lib/db/repos/apiKeysRepo.js");
    const local = await keys.createApiKey("Local", "test");
    const remote = await keys.createApiKey("Remote", "test");
    db.run("UPDATE apiKeys SET quotaAccess = 'local' WHERE id = ?", [local.id]);
    db.run("UPDATE apiKeys SET quotaAccess = 'full' WHERE id = ?", [remote.id]);
    db.exec("ALTER TABLE apiKeys DROP COLUMN quotaProviders");
    db.run("UPDATE _meta SET value = '3' WHERE key = 'schemaVersion'");
    db.close();
    delete global._dbAdapter;
    vi.resetModules();
    const { getApiKeyById } = await import("@/lib/db/repos/apiKeysRepo.js");
    expect(await getApiKeyById(local.id)).toMatchObject({ quotaProviders: null, quotaAccess: "none" });
    expect(await getApiKeyById(remote.id)).toMatchObject({ quotaProviders: null, quotaAccess: "full" });
  });

  it("retires stored local opt-outs without exposing providers or resetting budgets", async () => {
    const db = await (await import("@/lib/db/driver.js")).getAdapter();
    const keys = await import("@/lib/db/repos/apiKeysRepo.js");
    const key = await keys.createApiKey("Old", "test", { limit: { type: "usd", value: 7, reset: "never" } });
    db.exec("ALTER TABLE apiKeys DROP COLUMN quotaProviders");
    db.exec("ALTER TABLE apiKeys ADD COLUMN localQuotaAccess INTEGER NOT NULL DEFAULT 0 CHECK (localQuotaAccess IN (0, 1))");
    db.run("UPDATE _meta SET value = '5' WHERE key = 'schemaVersion'");
    db.close();
    delete global._dbAdapter;
    vi.resetModules();
    const { GET } = await import("@/app/api/v1/key/route.js");
    const response = await GET(new Request("http://localhost/api/v1/key", { headers: { "x-api-key": key.key } }));
    const { data } = await response.json();
    expect(data).toMatchObject({ limit: 7, limit_remaining: 7 });
    expect(data).not.toHaveProperty("upstream_quotas");
    const upgraded = await (await import("@/lib/db/driver.js")).getAdapter();
    expect(upgraded.all("PRAGMA table_info(apiKeys)").map(c => c.name)).not.toContain("localQuotaAccess");
  });

  it("fresh DB + legacy db.json → imports data automatically", async () => {
    // Simulate user upgrading: place legacy JSON in DATA_DIR before first boot
    const legacy = {
      settings: { foo: "legacy-value" },
      apiKeys: [{ id: "k1", key: "abc", name: "test", createdAt: new Date().toISOString() }],
      modelAliases: { "gpt-4": "gpt-4-turbo" },
    };
    fs.writeFileSync(path.join(tempDir, "db.json"), JSON.stringify(legacy));

    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();

    const settings = db.get(`SELECT data FROM settings WHERE id=1`);
    expect(JSON.parse(settings.data)).toEqual({ foo: "legacy-value" });

    const keys = db.all(`SELECT * FROM apiKeys`);
    expect(keys).toHaveLength(1);
    expect(keys[0].key).toBe("abc");

    const aliases = db.all(`SELECT * FROM kv WHERE scope='modelAliases'`);
    expect(aliases).toHaveLength(1);
  });

  it("auto-sync re-creates missing index when DB lacks it", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.exec(`DROP INDEX IF EXISTS idx_pn_type`);
    expect(db.all(`PRAGMA index_list(providerNodes)`).map(i => i.name)).not.toContain("idx_pn_type");
    db.close?.();

    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter: getAdapter2 } = await import("@/lib/db/driver.js");
    const db2 = await getAdapter2();
    const idx = db2.all(`PRAGMA index_list(providerNodes)`).map(i => i.name);
    expect(idx).toContain("idx_pn_type");
  });
});
