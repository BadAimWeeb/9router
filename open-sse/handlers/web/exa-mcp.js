import exa from "../../providers/registry/exa-mcp.js";
import { requestWeb } from "./request.js";

function failure(message) {
  if (/rate[ -]?limit|too many requests|\b429\b/i.test(message)) {
    return { success: false, status: 429, error: "Exa MCP anonymous rate limit reached" };
  }
  return { success: false, status: 502, error: "Exa MCP returned an unsuccessful or invalid response" };
}

async function callTool(config, name, args, params) {
  // Never append exaApiKey or use the keyed Exa REST endpoint.
  const response = await requestWeb(config.baseUrl, {
    method: config.method,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "x-exa-source": "9router",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }, params, "mcp");
  if (!response.success) return response;

  const { result, error } = response.data ?? {};
  if (error || !result) return failure(error?.message);
  const blocks = Array.isArray(result.content) ? result.content : [];
  if (result.isError) return failure(blocks.find(part => part?.type === "text")?.text);

  for (const payload of [result.structuredContent, result.data, result.result, result]) {
    if (Array.isArray(payload?.results)) return { success: true, rows: payload.results };
  }
  const texts = [];
  for (const block of blocks) {
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    const text = block.text.replace(/\r\n?/g, "\n").trim();
    if (text.startsWith("{")) {
      try {
        const payload = JSON.parse(text);
        if (Array.isArray(payload.results)) return { success: true, rows: payload.results };
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    if (text) texts.push(text);
  }
  return { success: true, text: texts.join("\n\n") };
}

// Current hosted results use Published/Highlights; older deployments use Published Date/Text.
function parseSearchText(text) {
  if (/^No (?:search )?results found\b/i.test(text)) return [];
  const rows = [];
  for (const section of text.split(/\n\n(?:---\n\n)?(?=Title:.*\n(?:URL|Author|Published(?: Date)?):)/)) {
    if (!section.startsWith("Title:")) continue;
    const body = section.match(/^Text:|^Highlights:/m);
    const header = body ? section.slice(0, body.index) : section;
    rows.push({
      title: header.match(/^Title:(.*)/)?.[1].trim(),
      url: header.match(/^URL:(.*)/m)?.[1].trim(),
      publishedDate: header.match(/^Published(?: Date)?:(.*)/m)?.[1].trim(),
      text: body ? section.slice(body.index + body[0].length).trim() : "",
    });
  }
  return rows.length ? rows : null;
}

function metadata(row) {
  const title = typeof row.title === "string" && row.title.trim() || row.url;
  const date = row.publishedDate;
  return typeof date === "string" && Number.isFinite(Date.parse(date)) ? { title, published_at: date } : { title };
}

export async function search(params) {
  const { query, offset = 0, maxResults = exa.searchConfig.defaultMaxResults } = params;
  const numResults = offset + maxResults;
  const objective = "Rank the most relevant sources first and highlight passages that answer the query.";
  const response = await callTool(exa.searchConfig, "web_search_exa", { query, numResults, objective }, params);
  if (!response.success) return response;
  const rows = response.rows ?? parseSearchText(response.text);
  if (!rows) return failure(response.text);
  const valid = rows.filter(row => typeof row?.url === "string" && /^https?:\/\/\S+$/i.test(row.url));
  if (rows.length && !valid.length) return failure();
  const results = valid.slice(offset, numResults).map(row => {
    const highlights = Array.isArray(row.highlights) && row.highlights.join(" ");
    const snippet = highlights || row.summary || row.text;
    return { ...metadata(row), url: row.url, snippet: typeof snippet === "string" ? snippet.slice(0, 500) : "" };
  });
  return { success: true, data: { results } };
}

export async function fetchPage(params) {
  const maxCharacters = Math.min(params.maxCharacters ?? exa.fetchConfig.maxCharacters, exa.fetchConfig.maxCharacters);
  const response = await callTool(exa.fetchConfig, "web_fetch_exa", { urls: [params.url], maxCharacters }, params);
  if (!response.success) return response;
  let row = response.rows?.[0];
  if (response.text) {
    const header = response.text.match(/^# (.*)\nURL: (https?:\/\/\S+)\n\n/i);
    if (!header) return failure(response.text);
    row = { title: header[1], url: header[2], text: response.text.slice(header[0].length) };
  }
  if (typeof row?.text !== "string" || !row.text.trim()) return failure();
  return { success: true, data: { ...metadata(row), text: row.text.slice(0, maxCharacters) } };
}
