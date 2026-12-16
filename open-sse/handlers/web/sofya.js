import { requestWeb } from "./request.js";

const FETCH_REASONS = new Set([
  "http_4xx", "http_5xx", "blocked_by_robots", "blocked_by_site", "blocked_by_policy", "rate_limited",
  "unsupported_type", "too_large", "too_many_redirects", "timeout", "dns", "ssl", "unreachable", "invalid_url", "unavailable",
]);

function callSofya(params, body) {
  const { apiKey, providerConfig } = params;
  if (!apiKey) return { success: false, status: 401, error: "Sofya API key required" };
  return requestWeb(providerConfig.baseUrl, {
    method: providerConfig.method,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, params);
}

function invalidResponse() {
  return { success: false, status: 502, error: "Sofya returned an invalid response" };
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function metadata(title, url, date) {
  const data = { title: text(title) || url };
  if (typeof date === "string" && Number.isFinite(Date.parse(date))) data.published_at = date;
  return data;
}

export async function search(params) {
  const { query, searchType, offset = 0, maxResults = params.providerConfig.defaultMaxResults } = params;
  if (query.length > 2048) return { success: false, status: 400, error: "Sofya queries cannot exceed 2048 characters" };
  // Sofya has no offset. Request only the prefix we need and avoid paid answer and page-text upgrades.
  const response = await callSofya(params, {
    query,
    topic: searchType === "news" ? "news" : "general",
    search_depth: "snippets",
    max_results: offset + maxResults,
  });
  if (!response.success) return response;
  const rows = response.data.results;
  if (!Array.isArray(rows)) return invalidResponse();
  const results = [];
  const seen = new Set();
  for (const row of rows) {
    const url = text(row?.url);
    if (!URL.canParse(url)) continue;
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    if (seen.size <= offset) continue;
    results.push({
      ...metadata(row.title, url, row.published_date),
      url,
      snippet: text(row.description) || text(row.content),
    });
    if (results.length === maxResults) break;
  }
  if (rows.length && !seen.size) return invalidResponse();
  return { success: true, data: { results } };
}

export async function fetchPage(params) {
  const { url, maxCharacters = params.providerConfig.maxCharacters } = params;
  const response = await callSofya(params, { urls: [url] });
  if (!response.success) return response;
  const rows = response.data.results;
  if (!Array.isArray(rows) || rows.length !== 1) return invalidResponse();
  const page = rows[0];
  // A successful HTTP response may contain a failed page. Do not expose the raw error or request URL.
  if (page?.success === false) {
    const reason = FETCH_REASONS.has(page.reason) ? `: ${page.reason}` : "";
    return { success: false, status: 502, error: `Sofya could not fetch this page${reason}` };
  }
  if (page?.success !== true || !text(page.content)) return invalidResponse();
  return {
    success: true,
    data: { ...metadata(page.title, url, page.published_time), text: page.content.slice(0, maxCharacters) },
  };
}
