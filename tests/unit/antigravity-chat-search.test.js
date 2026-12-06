import { afterEach, expect, it, vi } from "vitest";
import { handleChatSearch } from "../../open-sse/handlers/search/chatSearch.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["node sqlite WAL checkpoint", undefined, 10],
  ["How does SQLite checkpoint a WAL?", 5, 5],
])("grounds Antigravity search for %s", async (query, maxResults, limit) => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ response: { candidates: [] } }));
  vi.stubGlobal("fetch", fetchMock);

  const result = await handleChatSearch({
    provider: "antigravity",
    query,
    maxResults,
    credentials: { accessToken: "test-token", projectId: "test-project" },
  });

  expect(result.success).toBe(true);
  const [url, request] = fetchMock.mock.calls[0];
  expect(url).toContain("/v1internal:generateContent");
  expect(JSON.parse(request.body)).toMatchObject({
    model: "gemini-4-hydrogen-low",
    requestType: "search",
    request: {
      systemInstruction: { parts: [{ text: expect.stringContaining(`Return at most ${limit} results.`) }] },
      contents: [{ role: "user", parts: [{ text: query }] }],
      tools: [{ googleSearch: {} }],
    },
  });
});

it("keeps five source snippets separate and returns the full answer only in answer.text", async () => {
  const snippets = ["SQLite documents checkpoint modes.", "Node exposes a checkpoint pragma.", "WAL readers use a snapshot.", "Busy readers can delay truncation.", "Checkpoints copy pages to the database."];
  const urls = snippets.map((_, i) => `https://example.test/source-${i + 1}`);
  const answer = snippets.map((snippet, i) => `${i + 1}. ${snippet}`).join("\n");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ response: { candidates: [{
    content: { parts: [{ thought: true, text: "Internal reasoning" }, { text: answer }] },
    groundingMetadata: {
      groundingChunks: [...urls, urls[0]].map((uri) => ({ web: { uri } })),
      groundingSupports: [...snippets, snippets[0]].map((text, i) => ({ segment: { text }, groundingChunkIndices: [i] })),
    },
  }] } })));

  for (const maxResults of [5, 2]) {
    const { data } = await handleChatSearch({
      provider: "antigravity", query: "SQLite WAL checkpoint", maxResults,
      credentials: { accessToken: "test-token", projectId: "test-project" },
    });
    expect(data.answer.text).toBe(answer);
    expect(data.results.map(({ snippet, url }) => [snippet, url])).toEqual(
      snippets.slice(0, maxResults).map((snippet, i) => [snippet, urls[i]]),
    );
    for (const result of data.results) expect(result).not.toHaveProperty("content");
  }
});