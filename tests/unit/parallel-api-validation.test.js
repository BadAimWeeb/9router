import { beforeEach, expect, it, vi } from "vitest";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { updateProviderConnection } from "@/lib/localDb";
import { POST } from "@/app/api/providers/validate/route.js";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";

const { connection, relay } = vi.hoisted(() => ({
  connection: { provider: "parallel-api", authType: "apikey", apiKey: "parallel-test-key" },
  relay: { vercelRelayUrl: "https://relay.example.com" },
}));
vi.mock("next/server", () => ({ NextResponse: { json: Response.json } }));
vi.mock("@/models", () => ({ getProviderNodeById: vi.fn() }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: async () => connection,
  updateProviderConnection: vi.fn(),
}));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => relay }));
vi.mock("open-sse/utils/proxyFetch.js", async importOriginal => ({
  ...await importOriginal(), proxyAwareFetch: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

async function validate() {
  const response = await POST(new Request("http://localhost/api/providers/validate", {
    method: "POST", body: JSON.stringify(connection),
  }));
  return response.json();
}

function list(...names) {
  return { jsonrpc: "2.0", id: 1, result: { tools: names.map(name => ({ name })) } };
}

it("checks only tools/list on add and saved tests, including through the saved relay", async () => {
  const rpc = list("web_search", "web_research");
  proxyAwareFetch.mockResolvedValueOnce(Response.json(rpc)).mockResolvedValueOnce(
    new Response(`data: ${JSON.stringify(rpc)}\n\n`, { headers: { "Content-Type": "text/event-stream" } })
  );
  expect(await validate()).toEqual({ valid: true, error: null });
  expect(await testSingleConnection("saved")).toMatchObject({ valid: true, error: null });
  expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  for (const [url, init] of proxyAwareFetch.mock.calls) {
    expect(url).toBe("https://mcp.parallel.ai/mcp");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${connection.apiKey}`);
    expect(JSON.parse(init.body).method).toBe("tools/list");
  }
  expect(proxyAwareFetch.mock.calls[1][2]).toEqual(relay);
});

it("does not mark anonymous access as a working paid connection", async () => {
  proxyAwareFetch.mockImplementation(() => Promise.resolve(Response.json(list("web_search", "image_search"))));
  expect((await validate()).valid).toBe(false);
  expect((await testSingleConnection("saved")).valid).toBe(false);
  expect(updateProviderConnection).toHaveBeenCalledWith("saved", expect.objectContaining({ testStatus: "error" }));
});

it("keeps HTTP and RPC errors from echoing credentials", async () => {
  proxyAwareFetch.mockResolvedValueOnce(new Response(connection.apiKey, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ jsonrpc: "2.0", id: 1, error: { message: connection.apiKey } }));
  expect(await validate()).toEqual({ valid: false, error: "Invalid API key" });
  const result = await testSingleConnection("saved");
  expect(result.valid).toBe(false);
  expect(result.error).not.toContain(connection.apiKey);
});
