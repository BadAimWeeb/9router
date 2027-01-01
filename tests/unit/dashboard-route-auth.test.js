import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dashboardRequest } from "../auth/dashboardRequest.js";
import { proxy } from "@/dashboardGuard";
import * as keys from "@/app/api/keys/route";
import * as key from "@/app/api/keys/[id]/route";
import * as sets from "@/app/api/keys/quota-sets/route";
import * as groups from "@/app/api/key-model-groups/route";
import * as settings from "@/app/api/settings/route";
import * as proxyTest from "@/app/api/settings/proxy-test/route";
import * as database from "@/app/api/settings/database/route";
import * as providers from "@/app/api/providers/route";
import * as provider from "@/app/api/providers/[id]/route";
import * as combos from "@/app/api/combos/route";
import * as combo from "@/app/api/combos/[id]/route";
import * as presets from "@/app/api/combos/presets/route";
import { POST as resetPassword } from "@/app/api/auth/reset-password/route";

const testData = vi.hoisted(() => {
  const fs = process.getBuiltinModule("node:fs");
  const { tmpdir } = process.getBuiltinModule("node:os");
  const { join } = process.getBuiltinModule("node:path");
  const path = fs.mkdtempSync(join(tmpdir(), "9router-dashboard-auth-"));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = path;
  return { fs, path, previous };
});

afterAll(() => {
  globalThis._dbAdapter?.instance?.close?.();
  delete globalThis._dbAdapter;
  testData.fs.rmSync(testData.path, { recursive: true, force: true });
  if (testData.previous === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = testData.previous;
});

const db = vi.hoisted(() => ({
  getSettings: vi.fn(), updateSettings: vi.fn(), getApiKeys: vi.fn(), createApiKey: vi.fn(),
  exportDb: vi.fn(), importDb: vi.fn(),
}));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/network/outboundProxy", () => ({ applyOutboundProxyEnv: vi.fn() }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "direct-cli-token" }));

const local = { "x-9r-peer-token": "test-peer", "x-9r-real-ip": "127.0.0.1" };
const cli = { ...local, "x-9r-cli-token": "direct-cli-token" };
const url = path => `http://localhost/api/${path}`;
const session = dashboardRequest(url("settings")).headers.get("cookie");
const untrusted = {
  "x-prerender-revalidate": "untrusted", "x-middleware-subrequest": "untrusted",
  "x-9r-cli-token": "invalid", cookie: "auth_token=invalid", authorization: "Bearer inference-key",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NINEROUTER_PEER_TOKEN", "test-peer");
  vi.stubEnv("INITIAL_PASSWORD", "test-password");
  db.getSettings.mockResolvedValue({ requireLogin: true });
  db.getApiKeys.mockResolvedValue([]);
  db.exportDb.mockResolvedValue({ keys: ["private"] });
});
afterEach(() => vi.unstubAllEnvs());

describe("dashboard handlers without Proxy (#6348)", () => {
  for (const [path, route, methods] of [
    ["keys", keys, "GET POST"], ["keys/k", key, "GET PUT DELETE"],
    ["keys/quota-sets", sets, "GET POST PUT PATCH DELETE"], ["key-model-groups", groups, "GET POST PUT DELETE"],
    ["settings", settings, "GET PATCH"], ["settings/proxy-test", proxyTest, "POST"],
    ["providers", providers, "GET POST"], ["providers/p", provider, "GET PUT DELETE"],
    ["combos", combos, "GET POST"], ["combos/c", combo, "GET PUT DELETE"], ["combos/presets", presets, "GET POST"],
  ]) {
    it.each(methods.split(" "))(`denies %s ${path} before reading the body`, async method => {
      const request = new NextRequest(url(path), { method, headers: untrusted, body: method === "GET" ? undefined : "{}" });
      const response = await route[method](request, { params: Promise.resolve({ id: "test" }) });
      expect(response.status).toBe(401);
      expect(request.bodyUsed).toBe(false);
      expect(db.getApiKeys).not.toHaveBeenCalled();
      expect(db.createApiKey).not.toHaveBeenCalled();
      expect(db.updateSettings).not.toHaveBeenCalled();
    });
  }

  it("accepts only booleans for interactive combo thinking", async () => {
    const patch = comboStreamThinking => settings.PATCH(new NextRequest(url("settings"), {
      method: "PATCH", headers: { cookie: session }, body: JSON.stringify({ comboStreamThinking }),
    }));
    expect((await patch("false")).status).toBe(400);
    expect(db.updateSettings).not.toHaveBeenCalled();
    db.updateSettings.mockImplementation(async update => update);
    for (const enabled of [true, false]) {
      expect(await (await patch(enabled)).json()).toMatchObject({ comboStreamThinking: enabled });
    }
  });

  it("accepts a signed session or direct CLI token and does not cache keys", async () => {
    for (const headers of [{ cookie: session }, cli]) {
      const response = await keys.GET(new NextRequest(url("keys"), { headers }));
      expect(await response.json()).toEqual({ keys: [] });
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("fails closed on settings errors and honors explicit optional login on ordinary routes", async () => {
    db.getSettings.mockRejectedValueOnce(new Error("unavailable"));
    expect((await keys.GET(new Request(url("keys")))).status).toBe(401);
    db.getSettings.mockResolvedValue({ requireLogin: false });
    expect((await keys.GET(new Request(url("keys")))).status).toBe(200);
  });
});

describe("database reauthentication and password reset (#6379)", () => {
  beforeEach(() => db.getSettings.mockResolvedValue({ requireLogin: false }));

  for (const method of ["GET", "POST"]) {
    const makeRequest = (headers, password) => new NextRequest(url("settings/database"), {
      method, headers: { ...headers, ...(method === "GET" && password ? { "x-9r-password": password } : {}) },
      body: method === "POST" ? JSON.stringify({ password, keys: [] }) : undefined,
    });
    it(`${method} denies invalid or forwarded credentials even with login disabled`, async () => {
      for (const headers of [untrusted, { ...cli, "x-9r-via-proxy": "1" }, { ...cli, "x-9r-real-ip": "203.0.113.8" },
        { ...local, "x-9r-cli-token": "wrong-cli-token!" }, { ...local, "x-9r-cli-token": "direct-cli-tok\u00e9n" }, {}]) {
        const request = makeRequest(headers, "test-password");
        expect((await database[method](request)).status).toBe(401);
        expect(request.bodyUsed).toBe(false);
      }
      expect((await database[method](makeRequest({ ...untrusted, ...local, cookie: session }, "wrong"))).status).toBe(401);
      expect(db.exportDb).not.toHaveBeenCalled();
      expect(db.importDb).not.toHaveBeenCalled();
    });
    it(`${method} accepts a session plus password or a verified local CLI`, async () => {
      for (const request of [makeRequest({ cookie: session }, "test-password"), makeRequest(cli)]) {
        const response = await database[method](request);
        expect(response.status).toBe(200);
        if (method === "GET") expect(await response.json()).toEqual({ keys: ["private"] });
        else expect(db.importDb).toHaveBeenCalledWith({ keys: [] });
      }
    });
  }

  it("requires local authentication to clear the password, even when login is optional", async () => {
    const request = headers => new NextRequest(url("auth/reset-password"), { method: "POST", headers });
    expect((await proxy(request(local))).status).toBe(401);
    for (const headers of [local, { cookie: session }, { ...cli, "x-9r-via-proxy": "1" }]) {
      expect((await resetPassword(request(headers))).status).toBe(403);
    }
    expect(db.updateSettings).not.toHaveBeenCalled();
    for (const headers of [cli, { ...local, cookie: session }]) {
      expect((await resetPassword(request(headers))).status).toBe(200);
    }
    expect(db.updateSettings).toHaveBeenCalledWith({ password: null });
  });
});
