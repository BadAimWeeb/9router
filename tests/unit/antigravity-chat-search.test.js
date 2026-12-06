import { afterEach, expect, it, vi } from "vitest";
import { handleChatSearch } from "../../open-sse/handlers/search/chatSearch.js";

afterEach(() => vi.unstubAllGlobals());

it.each(["node sqlite WAL checkpoint", "How does SQLite checkpoint a WAL?"])("grounds Antigravity search for %s", async (query) => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ response: { candidates: [] } }));
  vi.stubGlobal("fetch", fetchMock);

  const result = await handleChatSearch({
    provider: "antigravity",
    query,
    credentials: { accessToken: "test-token", projectId: "test-project" },
  });

  expect(result.success).toBe(true);
  const [url, request] = fetchMock.mock.calls[0];
  expect(url).toContain("/v1internal:generateContent");
  expect(JSON.parse(request.body)).toMatchObject({
    model: "gemini-4-hydrogen-low",
    requestType: "search",
    request: {
      systemInstruction: { parts: [{ text: expect.stringMatching(/Always use Google Search.*keywords.*question.*Cite each factual claim.*multiple independent sources/) }] },
      contents: [{ role: "user", parts: [{ text: query }] }],
      tools: [{ googleSearch: {} }],
    },
  });
});