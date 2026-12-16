import { requestWeb } from "./request.js";

function invalidResponse() {
  return { success: false, status: 502, error: "Keenable returned an invalid response" };
}

function callKeenable(params, body) {
  const { providerConfig, apiKey } = params;
  const headers = { Accept: "application/json", "Content-Type": "application/json" };
  // The selected provider determines the endpoint and billing, never the presence of a token.
  if (providerConfig.authType === "none") {
    headers["X-Keenable-Title"] = "9Router";
  } else {
    if (!apiKey) return { success: false, status: 401, error: "Keenable API key required" };
    headers["X-API-Key"] = apiKey;
  }
  return requestWeb(providerConfig.baseUrl, {
    method: providerConfig.method,
    headers,
    body: JSON.stringify(body),
  }, params);
}

function text(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function metadata(row, url) {
  const data = { title: text(row.title) || url };
  if (typeof row.published_at === "string" && Number.isFinite(Date.parse(row.published_at))) {
    data.published_at = row.published_at;
  }
  return data;
}

export async function search(params) {
  const { providerConfig, query, offset = 0, maxResults = providerConfig.defaultMaxResults } = params;
  // Keenable has no cursor or offset. Request only the prefix needed for this page.
  const count = offset + maxResults;
  if (count > providerConfig.maxMaxResults) {
    return { success: false, status: 400, error: `Keenable supports only the first ${providerConfig.maxMaxResults} results` };
  }
  const response = await callKeenable(params, { query, max_results: count });
  if (!response.success) return response;
  const rows = response.data.results;
  if (!Array.isArray(rows)) return invalidResponse();
  const seen = new Set();
  const results = [];
  for (const row of rows) {
    if (typeof row?.url !== "string" || !URL.canParse(row.url)) continue;
    const url = new URL(row.url);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || seen.has(url.href)) continue;
    seen.add(url.href);
    if (seen.size <= offset) continue;
    results.push({ ...metadata(row, row.url), url: row.url, snippet: text(row.snippet) });
    if (results.length === maxResults) break;
  }
  if (rows.length && !seen.size) return invalidResponse();
  return { success: true, data: { results } };
}

export async function fetchPage(params) {
  const { url, maxCharacters = params.providerConfig.maxCharacters } = params;
  const response = await callKeenable(params, { urls: [url], content: { max_chars: maxCharacters } });
  if (!response.success) return response;
  const rows = response.data.results;
  if (!Array.isArray(rows) || rows.length !== 1) return invalidResponse();
  const page = rows[0];
  // A 200 envelope can contain a page-level error instead of Markdown.
  if (page?.error) {
    const status = page.error.status;
    return {
      success: false,
      status: Number.isInteger(status) && status >= 400 && status < 600 ? status : 502,
      error: "Keenable could not fetch this page",
    };
  }
  if (typeof page?.content !== "string" || !page.content.trim()) return invalidResponse();
  return { success: true, data: { ...metadata(page, url), text: page.content.slice(0, maxCharacters) } };
}
