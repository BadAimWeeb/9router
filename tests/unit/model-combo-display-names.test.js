import { dashboardRequest } from "../auth/dashboardRequest.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

function writeLegacyDb(dir) {
  fs.mkdirSync(path.join(dir, "db"), { recursive: true });
  const sqlite = new DatabaseSync(path.join(dir, "db", "data.sqlite"));
  sqlite.exec(`CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  sqlite.exec(`INSERT INTO _meta(key, value) VALUES ('schemaVersion', '1'), ('backupSchemaVersion', '1')`);
  sqlite.exec(`CREATE TABLE combos (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, kind TEXT, models TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`);
  sqlite.prepare(`INSERT INTO combos(id, name, kind, models, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`)
    .run("legacy-combo", "legacy-route", null, "[]", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  sqlite.close();
}

async function boot() {
  delete global._dbAdapter;
  vi.resetModules();
  const db = await import("@/lib/db/index.js");
  const { getAdapter } = await import("@/lib/db/driver.js");
  const adapter = await getAdapter();
  return { db, adapter };
}

async function reload() {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  return boot();
}

function request(url, method, body) {
  return dashboardRequest(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-display-names-"));
  process.env.DATA_DIR = tempDir;
  writeLegacyDb(tempDir);
});

afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("persisted model display names", () => {
  it("renames a custom model, survives reload, and resets without changing its routing identity", async () => {
    await boot();
    const customRoute = await import("@/app/api/models/custom/route.js");
    const identity = { providerAlias: "route|provider", id: "model|with/separators", type: "llm" };
    const created = await customRoute.POST(request("/api/models/custom", "POST", {
      ...identity,
      name: "Upstream label",
    }));
    expect(created.status).toBe(200);

    const renamed = await customRoute.PUT(request("/api/models/custom", "PUT", {
      ...identity,
      displayName: "  Friendly model  ",
    }));
    expect(renamed.status).toBe(200);
    const renamedBody = await renamed.json();
    expect(renamedBody.model).toMatchObject({
      ...identity,
      name: "Upstream label",
      displayName: "Friendly model",
    });

    const { db } = await reload();
    expect((await db.getCustomModels())[0]).toMatchObject({
      ...identity,
      name: "Upstream label",
      displayName: "Friendly model",
    });

    const resetRoute = await import("@/app/api/models/custom/route.js");
    const reset = await resetRoute.PUT(request("/api/models/custom", "PUT", { ...identity, displayName: null }));
    expect(reset.status).toBe(200);
    const [stored] = await db.getCustomModels();
    expect(stored.displayName).toBeUndefined();
    expect(stored).toMatchObject({ ...identity, name: "Upstream label" });
  });

  it("isolates built-in labels by provider/model and exposes them while preserving routing fields", async () => {
    const { db } = await boot();
    const route = await import("@/app/api/models/display-name/route.js");
    const id = "qwen3.5-plus";

    expect((await route.PUT(request("/api/models/display-name", "PUT", {
      providerAlias: "alicode-intl", id, displayName: "International Qwen",
    }))).status).toBe(200);
    expect((await route.PUT(request("/api/models/display-name", "PUT", {
      providerAlias: "alicode", id, displayName: "China Qwen",
    }))).status).toBe(200);

    expect(await db.getModelDisplayNames()).toEqual({
      [`alicode-intl/${id}`]: "International Qwen",
      [`alicode/${id}`]: "China Qwen",
    });

    // Separator-bearing components cannot alias one another in the KV key.
    await db.setModelDisplayName("a|b", "c", "first");
    await db.setModelDisplayName("a", "b|c", "second");
    expect(await db.getModelDisplayNames()).toMatchObject({ "a|b/c": "first", "a/b|c": "second" });

    const modelsRoute = await import("@/app/api/models/route.js");
    const { models } = await (await modelsRoute.GET()).json();
    const international = models.find((model) => model.fullModel === `alicode-intl/${id}`);
    const china = models.find((model) => model.fullModel === `alicode/${id}`);
    expect(international).toMatchObject({ model: id, displayName: "International Qwen", name: "International Qwen" });
    expect(china).toMatchObject({ model: id, displayName: "China Qwen", name: "China Qwen" });

    expect((await route.PUT(request("/api/models/display-name", "PUT", {
      providerAlias: "alicode-intl", id, displayName: null,
    }))).status).toBe(200);
    expect((await db.getModelDisplayNames())[`alicode-intl/${id}`]).toBeUndefined();
    expect((await db.getModelDisplayNames())[`alicode/${id}`]).toBe("China Qwen");
  });

  it("rejects non-string, overlong, and control-character labels on every rename API", async () => {
    const { db } = await boot();
    const customRoute = await import("@/app/api/models/custom/route.js");
    await customRoute.POST(request("/api/models/custom", "POST", { providerAlias: "p", id: "m", name: "Default" }));
    const builtInRoute = await import("@/app/api/models/display-name/route.js");
    const comboRoute = await import("@/app/api/combos/route.js");
    const invalid = [42, "x".repeat(129), "bad\nname", "bad\u0000name", "bad\u0085name"];

    for (const displayName of invalid) {
      expect((await customRoute.PUT(request("/api/models/custom", "PUT", {
        providerAlias: "p", id: "m", displayName,
      }))).status).toBe(400);
      expect((await builtInRoute.PUT(request("/api/models/display-name", "PUT", {
        providerAlias: "alicode", id: "qwen3.5-plus", displayName,
      }))).status).toBe(400);
      expect((await comboRoute.POST(request("/api/combos", "POST", {
        name: "invalid-combo", displayName, models: [],
      }))).status).toBe(400);
    }
    const [custom] = await db.getCustomModels();
    expect(custom.displayName).toBeUndefined();
    expect(await db.getModelDisplayNames()).toEqual({});
    expect(await db.getCombos()).toHaveLength(1); // only the migrated fixture
  });
});

describe("combo display names", () => {
  it("creates, updates, exports and imports labels without changing routing or key access references", async () => {
    const { db } = await boot();
    const combosRoute = await import("@/app/api/combos/route.js");
    const comboRoute = await import("@/app/api/combos/[id]/route.js");
    const key = await db.createApiKey("key", "machine");
    await db.updateApiKey(key.id, { access: { restricted: true, allow: ["fixed-route"] } });

    const createdResponse = await combosRoute.POST(request("/api/combos", "POST", {
      name: "fixed-route",
      displayName: "  Production fallback  ",
      models: ["legacy-route", "alicode/qwen3.5-plus"],
    }));
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json();
    expect(created).toMatchObject({ name: "fixed-route", displayName: "Production fallback" });

    const params = Promise.resolve({ id: created.id });
    const rejectedRename = await comboRoute.PUT(request(`/api/combos/${created.id}`, "PUT", {
      name: "changed-route", displayName: "New label",
    }), { params });
    expect(rejectedRename.status).toBe(400);

    const updatedResponse = await comboRoute.PUT(request(`/api/combos/${created.id}`, "PUT", {
      name: "fixed-route",
      displayName: "New label",
      models: ["legacy-route", "alicode/qwen3.5-plus"],
    }), { params });
    expect(updatedResponse.status).toBe(200);
    const updated = await updatedResponse.json();
    expect(updated).toMatchObject({ name: "fixed-route", displayName: "New label" });
    expect((await comboRoute.PUT(request(`/api/combos/${created.id}`, "PUT", {
      displayName: "bad\nlabel",
    }), { params })).status).toBe(400);
    expect(await db.getComboByName("fixed-route")).toMatchObject({ id: created.id, displayName: "New label" });
    expect(await db.getComboByName("changed-route")).toBeNull();
    expect((await db.getApiKeyById(key.id)).access).toEqual({ restricted: true, allow: ["fixed-route"] });

    await db.setModelDisplayName("alicode", "qwen3.5-plus", "Export label");
    const dump = await db.exportDb();
    expect(dump.combos.find((combo) => combo.id === created.id).displayName).toBe("New label");
    expect(dump.modelDisplayNames).toContainEqual({ providerAlias: "alicode", id: "qwen3.5-plus", displayName: "Export label" });

    const restored = await db.importDb(dump);
    expect(restored.combos.find((combo) => combo.id === created.id)).toMatchObject({
      name: "fixed-route", displayName: "New label", models: ["legacy-route", "alicode/qwen3.5-plus"],
    });
    expect(await db.getComboByName("fixed-route")).toMatchObject({ id: created.id, displayName: "New label" });
    expect((await db.getApiKeyById(key.id)).access.allow).toEqual(["fixed-route"]);
    expect((await db.getModelDisplayNames())["alicode/qwen3.5-plus"]).toBe("Export label");

    const legacyPayload = { ...dump, combos: dump.combos.map(({ displayName, ...combo }) => combo) };
    await db.importDb(legacyPayload);
    expect((await db.getComboByName("fixed-route")).displayName).toBeNull();
  });

  it("adds displayName during migration and leaves existing routing rows untouched", async () => {
    const { db, adapter } = await boot();
    expect(adapter.all(`PRAGMA table_info(combos)`).map((column) => column.name)).toContain("displayName");
    expect(await db.getComboByName("legacy-route")).toMatchObject({
      id: "legacy-combo",
      name: "legacy-route",
      displayName: null,
      models: [],
    });
  });
});
