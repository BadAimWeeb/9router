import { beforeEach, expect, it, vi } from "vitest";

const { upstream, getConnection, updateConnection } = vi.hoisted(() => ({
  upstream: vi.fn(), getConnection: vi.fn(), updateConnection: vi.fn(),
}));
vi.mock("open-sse/utils/proxyFetch.js", async (importOriginal) => ({ ...await importOriginal(), proxyAwareFetch: upstream }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("@/lib/localDb", async (importOriginal) => ({ ...await importOriginal(), getProviderConnectionById: getConnection, updateProviderConnection: updateConnection }));

import { POST as validate } from "../../src/app/api/providers/validate/route.js";
import { testSingleConnection } from "../../src/app/api/providers/[id]/test/testUtils.js";

beforeEach(() => { vi.resetAllMocks(); });

async function validateKey(provider) {
  return (await validate(new Request("http://localhost/api/providers/validate", {
    method: "POST", body: JSON.stringify({ provider, apiKey: "test-inference-key" }),
  }))).json();
}

it.each([
  ["alicode", "coding.dashscope.aliyuncs.com", "POST"],
  ["alicode-intl", "coding-intl.dashscope.aliyuncs.com", "POST"],
  ["alims-intl", "dashscope-intl.aliyuncs.com", "GET"],
  ["alitp-intl", "token-plan.ap-southeast-1.maas.aliyuncs.com", "GET"],
])("uses the same %s key probe for new and saved keys", async (provider, host, method) => {
  const id = `saved-${provider}`;
  const chat = method === "POST";
  const success = () => Response.json(chat ? { choices: [{ message: { content: "ok" } }] } : { data: [{ id: "qwen-test" }] });
  upstream.mockResolvedValueOnce(success()).mockResolvedValueOnce(success()).mockResolvedValueOnce(new Response(null, { status: 401 }));
  getConnection.mockResolvedValue({ id, provider, apiKey: "test-inference-key", authType: "apikey" });
  expect(await validateKey(provider)).toMatchObject({ valid: true });
  expect(await testSingleConnection(id)).toMatchObject({ valid: true });
  expect(updateConnection).toHaveBeenCalledWith(id, expect.objectContaining({ testStatus: "active" }));
  expect(await validateKey(provider)).toMatchObject({ valid: false, error: expect.stringContaining("401") });
  for (const [url, options] of upstream.mock.calls) {
    expect(new URL(url).host).toBe(host);
    expect(options.method || "GET").toBe(method);
    expect(options.headers.Authorization).toBe("Bearer test-inference-key");
    expect(options.redirect).toBe("error");
    if (chat) expect(JSON.parse(options.body)).toMatchObject({ max_tokens: 1 });
    else expect(new URL(url).pathname).toMatch(/\/models$/);
  }
});

it("falls back for an unsupported Token Plan catalog, without confusing a server error with a valid key", async () => {
  upstream.mockResolvedValueOnce(new Response(null, { status: 405 }))
    .mockResolvedValueOnce(Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await validateKey("alitp-intl")).toMatchObject({ valid: true, warning: expect.stringContaining("exhausted") });
  expect(JSON.parse(upstream.mock.calls[1][1].body)).toMatchObject({ model: "auto", max_tokens: 1 });
  expect(await validateKey("alitp-intl")).toMatchObject({ valid: false, error: expect.stringContaining("503") });
});
