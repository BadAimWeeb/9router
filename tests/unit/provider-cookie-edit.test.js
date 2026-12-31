import { dashboardRequest } from "../auth/dashboardRequest.js";
import { expect, it, vi } from "vitest";
import { PUT } from "../../src/app/api/providers/[id]/route.js";

const { stored } = vi.hoisted(() => ({ stored: new Map() }));

vi.mock("@/models", () => ({
  getProviderConnectionById: async (id) => stored.get(id),
  getProxyPoolById: vi.fn(),
  deleteProviderConnection: vi.fn(),
  updateProviderConnection: async (id, updates) => {
    const connection = { ...stored.get(id), ...updates };
    stored.set(id, connection);
    return connection;
  },
}));

vi.mock("@/lib/alibabaQuotaLogin.js", () => ({ cancelAlibabaQuotaLogin: vi.fn() }));

it.each([
  ["cookie", "grok-web", "replacement-secret"],
  ["oauth", "codex", "saved-secret"],
])("updates an existing %s connection without leaking its credential", async (authType, provider, apiKey) => {
  const id = authType;
  stored.set(id, { id, provider, authType, apiKey: "saved-secret", testStatus: "unknown" });
  const response = await PUT(dashboardRequest(`https://dashboard.example.com/api/providers/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey: "replacement-secret", name: "Renamed" }),
  }), { params: Promise.resolve({ id }) });

  expect(response.status).toBe(200);
  expect(stored.get(id)).toMatchObject({ authType, apiKey, name: "Renamed" });
  const { connection } = await response.json();
  expect(connection).toMatchObject({ id, authType, name: "Renamed" });
  expect(connection).not.toHaveProperty("apiKey");
});
