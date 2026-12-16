import { requestWeb } from "./request.js";

function call(params, body) {
  const headers = { "Content-Type": "application/json" };
  if (params.providerConfig.authType === "apikey") headers.Authorization = `Bearer ${params.apiKey}`;
  return requestWeb(params.providerConfig.baseUrl, { method: "POST", headers, body: JSON.stringify(body) }, params);
}

export async function search(params) {
  const { query, offset, maxResults, searchType, country } = params;
  if (query.length > 500) return { success: false, status: 400, error: "Firecrawl accepts queries up to 500 characters" };
  // Scraping each hit costs extra. Keep this a snippets-only search.
  const response = await call(params, { query, limit: offset + maxResults, sources: [searchType], country });
  if (!response.success) return response;
  const { success, data, creditsUsed } = response.data;
  const rows = data?.[searchType];
  if (!success || !Array.isArray(rows)) return { success: false, status: 502, error: "Invalid Firecrawl search response" };
  const results = rows.slice(offset, offset + maxResults).filter(row => typeof row?.url === "string" && /^https?:\/\//i.test(row.url))
    .map(row => ({ title: row.title || row.url, url: row.url, snippet: row.description || row.snippet || "", published_at: row.date }));
  return { success: true, data: { results, creditsUsed } };
}

export async function fetchPage(params) {
  const { url, format } = params;
  const response = await call(params, { url, formats: [format] });
  if (!response.success) return response;
  const { success, data } = response.data;
  const text = data?.[format];
  const status = data?.metadata?.statusCode;
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    return { success: false, status, error: "Firecrawl could not fetch the requested page" };
  }
  if (!success || typeof text !== "string" || !text.trim()) {
    return { success: false, status: 502, error: "Firecrawl returned no extractable content" };
  }
  return { success: true, data: { title: data.metadata?.title, text } };
}
