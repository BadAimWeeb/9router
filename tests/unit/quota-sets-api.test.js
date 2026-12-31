import { dashboardRequest } from "../auth/dashboardRequest.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let dir, db, api, groups, repo;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-quota-sets-"));
  vi.stubEnv("DATA_DIR", dir);
  delete global._dbAdapter;
  vi.resetModules();
  const { getAdapter } = await import("@/lib/db/driver.js");
  db = await getAdapter();
  api = await import("@/app/api/keys/quota-sets/route.js");
  groups = await import("@/app/api/key-model-groups/route.js");
  repo = await import("@/lib/db/repos/quotaSetsRepo.js");
});

afterEach(() => {
  db?.close();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const quota = { name: "Team", scope: [], weight: 0, type: "tokens", value: 1000, reset: "daily" };
const template = { name: " Plan ", quotas: [quota], rates: [], synthetic: { input: 1, output: 3 } };
const url = "http://localhost/api/keys/quota-sets";
const request = (method, body) => dashboardRequest(url, { method, body: JSON.stringify(body) });
const remove = (id) => api.DELETE(dashboardRequest(`${url}?id=${id}`, { method: "DELETE" }));

async function create(input = template) {
  const response = await api.POST(request("POST", input));
  expect(response.status).toBe(201);
  return (await response.json()).set;
}

it("preserves quota balances by id across renames and reordering, without accepting duplicate or foreign ids", async () => {
  const set = await create({ ...template, baseWeight: 40, quotas: [quota, { ...quota, name: "Premium", weight: 80, stopOnExhaustion: true, scope: ["cx/*"] }] });
  const [first, second] = set.quotas;
  expect(first.id).not.toBe(second.id);
  const updated = await api.PUT(request("PUT", {
    ...set, quotas: [{ ...second, name: "Renamed", weight: 5 }, first, { ...quota, name: "New", weight: 100 }],
  }));
  expect(updated.status).toBe(200);
  const { set: saved } = await updated.json();
  expect(saved.name).toBe("Plan");
  expect(saved.quotas.map((q) => q.id)).toEqual([second.id, first.id, expect.any(String)]);
  expect(saved.baseWeight).toBe(40);
  expect(saved.quotas[0]).toMatchObject({ weight: 5, stopOnExhaustion: true });
  expect(repo.validateQuotaSet(saved, { groups: [] })).toEqual({ ok: true, value: saved });
  for (const id of [first.id.toUpperCase(), randomUUID(), "not-an-id"]) {
    expect((await api.PUT(request("PUT", { ...saved, quotas: [first, { ...second, id }] }))).status).toBe(400);
  }
  expect(await repo.getQuotaSet(set.id)).toEqual(saved);
  expect(await (await api.GET(dashboardRequest(url))).json()).toEqual({ sets: [saved] });
});

it("rejects invalid limits, price shapes and accidental all-model scopes without changing the stored set", async () => {
  const set = await create();
  const badQuotas = [
    { mode: null }, { mode: "conditional" },
    { name: " " }, { type: "requests" }, { weight: -1 }, { weight: 1.5 }, { weight: "10" }, { weight: 1000001 },
    { weight: null }, { stopOnExhaustion: "false" }, { reset: "annual" }, { value: 0 },
    { value: true }, { value: 0.5 }, { value: 1e13 }, { scope: [""] }, { scope: ["model"] },
    { scope: ["cx/abc*"] }, { scope: ["@group/not-a-group"] }, { scope: [7] }, { typo: 1 },
  ];
  for (const patch of [
    { baseWeight: -1 }, { baseWeight: 0.1 }, { baseWeight: null },
    { name: " " }, { name: "X".repeat(101) }, { extra: true }, { synthetic: { input: 0 } },
    ...badQuotas.map((change) => ({ quotas: [{ ...quota, ...change }] })),
    { rates: [{ mode: "perMillion", scope: [], input: 1, output: -1 }] },
    { rates: [{ mode: "fixed", scope: [], value: 1, input: 1 }] },
    { rates: [{ mode: "multiplier", scope: [], value: "2" }] },
    { rates: [{ mode: "invalid", scope: [], value: 1 }] },
  ]) {
    expect((await api.PUT(request("PUT", { ...set, ...patch }))).status, JSON.stringify(patch)).toBe(400);
  }
  expect(await repo.getQuotaSet(set.id)).toEqual(set);
});

it("saves the key budget and personal caps together without losing links or partially applying invalid changes", async () => {
  db.run(`INSERT INTO apiKeys(id, key, createdAt) VALUES ('a', 'sk-a', '2026-01-01'), ('b', 'sk-b', '2026-01-01')`);
  const set = await create();
  const patch = changes => api.PATCH(request("PATCH", { keyIds: ["a"], ...changes }));
  const read = () => db.get(`SELECT limitValue, limitMode, quotaSetIds, personalQuotaSet FROM apiKeys WHERE id = 'a'`);
  const limit = { type: "usd", value: 12, reset: "weekly", mode: "hard" };
  const personalQuotaSet = { ...template, quotas: [{ ...quota, mode: "hard", weight: undefined }] };
  expect((await patch({ limit, personalQuotaSet, quotaSetIds: [set.id] })).status).toBe(200);
  const before = read();
  expect(before).toMatchObject({ limitMode: "hard", limitValue: 12, quotaSetIds: JSON.stringify([set.id]) });
  expect(JSON.parse(before.personalQuotaSet).quotas[0]).toMatchObject({ mode: "hard", stopOnExhaustion: true });
  for (const input of [
    { limit: null, keyIds: ["a", "b"] }, { limit, action: "link", quotaSetId: set.id },
    { limit: { ...limit, mode: "typo" }, personalQuotaSet: null, quotaSetIds: [] },
    { limit: null, personalQuotaSet: { ...personalQuotaSet, name: "" } },
  ]) expect((await patch(input)).status).toBe(400);
  expect(read()).toEqual(before);
  expect((await patch({ limit: null })).status).toBe(200);
  expect(read()).toEqual({ ...before, limitValue: null, limitMode: "weighted" });
});

it("rejects dangling group references and protects groups used solely by a rate or an unassigned quota", async () => {
  const response = await groups.POST(request("POST", { name: "Models", allow: ["cx/*"] }));
  const { group } = await response.json();
  const deleteGroup = () => groups.DELETE(dashboardRequest(`http://localhost/api/key-model-groups?id=${group.id}`, { method: "DELETE" }));
  const scope = [`@GROUP/${group.id.toUpperCase()}`];
  const rates = [{ mode: "perMillion", scope, input: 0, output: 2 }];
  const set = await create({ ...template, quotas: [], rates });
  expect((await deleteGroup()).status).toBe(409);
  expect((await api.PUT(request("PUT", { ...set, quotas: [{ ...quota, scope }], rates: [] }))).status).toBe(200);
  expect((await deleteGroup()).status).toBe(409);
  expect((await remove(set.id)).status).toBe(200);
  expect((await deleteGroup()).status).toBe(200);
  for (const patch of [{ rates }, { quotas: [{ ...quota, scope }] }]) {
    expect((await api.POST(request("POST", { ...template, ...patch }))).status).toBe(400);
  }
});

it("bulk links and unlinks atomically, including inactive legacy keys, and prevents deletion until the last unlink", async () => {
  const set = await create();
  db.run(`INSERT INTO apiKeys(id, key, name, isActive, createdAt) VALUES ('a', 'sk-a', 'A', 1, '2026-01-01'), ('b', 'sk-b', 'B', 0, '2026-01-01')`);
  const patch = (keyIds, quotaSetId, action = "link") => api.PATCH(request("PATCH", { keyIds, quotaSetId, action }));
  const links = () => db.all(`SELECT quotaSetIds FROM apiKeys ORDER BY id`).map((row) => JSON.parse(row.quotaSetIds));
  expect((await patch(["a", "missing"], set.id)).status).toBe(404);
  expect((await patch(["a", "b"], randomUUID())).status).toBe(404);
  expect(links()).toEqual([[], []]);
  expect(await (await patch(["a", "b"], set.id)).json()).toEqual({ ok: true });
  expect((await patch(["a"])).status).toBe(400);
  const second = await create({ ...template, name: "Second" });
  await patch(["a"], second.id);
  await patch(["a", "b"], second.id);
  expect((await patch(["a", "missing"], set.id, "unlink")).status).toBe(404);
  expect(links()).toEqual([[set.id, second.id], [set.id, second.id]]);
  expect((await patch(["a"], set.id, "unlink")).status).toBe(200);
  expect(links()).toEqual([[second.id], [set.id, second.id]]);
  expect((await remove(set.id)).status).toBe(409);
  expect((await patch(["b"], set.id, "unlink")).status).toBe(200);
  expect((await remove(second.id)).status).toBe(409);
  expect((await remove(set.id)).status).toBe(200);
  expect(await repo.getQuotaSet(set.id)).toBeNull();
  expect((await api.PUT(request("PUT", set))).status).toBe(404);
});

it("rejects ambiguous, duplicate and invalid assignments without changing personal or linked quotas", async () => {
  db.run(`INSERT INTO apiKeys(id, key, name, createdAt) VALUES ('a','sk-a','A','2026-01-01'), ('b','sk-b','B','2026-01-01')`);
  const set = await create();
  const patch = body => api.PATCH(request("PATCH", { keyIds: ["a"], ...body }));
  const read = () => db.get(`SELECT quotaSetIds, personalQuotaSet FROM apiKeys WHERE id = 'a'`);
  const { group } = await (await groups.POST(request("POST", { name: "Private", allow: ["cx/*"] }))).json();
  const personalQuotaSet = { ...template, quotas: [{ ...quota, scope: [`@group/${group.id}`] }] };
  expect((await patch({ quotaSetIds: [set.id], personalQuotaSet })).status).toBe(200);
  const before = read();
  const personal = JSON.parse(before.personalQuotaSet);
  for (const change of [
    { quotaSetIds: [set.id, set.id] }, { quotaSetIds: null }, { action: "unlink", quotaSetId: set.id, quotaSetIds: [] },
    { personalQuotaSet: null, keyIds: ["a", "b"] }, { quotaSetIds: [], personalQuotaSet: set },
    { quotaSetIds: [], personalQuotaSet: { ...personal, quotas: set.quotas } },
  ]) expect((await patch(change)).status).toBe(400);
  expect((await patch({ quotaSetIds: [randomUUID()], personalQuotaSet: null })).status).toBe(404);
  expect(read()).toEqual(before);
  const removeGroup = () => groups.DELETE(dashboardRequest(`http://localhost/api/key-model-groups?id=${group.id}`, { method: "DELETE" }));
  expect((await removeGroup()).status).toBe(409);
  expect((await patch({ personalQuotaSet: null })).status).toBe(200);
  expect(read()).toEqual({ quotaSetIds: JSON.stringify([set.id]), personalQuotaSet: null });
  expect((await removeGroup()).status).toBe(200);
});
