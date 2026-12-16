import { requestWeb } from "./request.js";

function invalidResponse() {
  return { success: false, status: 502, error: "Invalid Jina response" };
}

export async function search(params) {
  const { providerConfig, query, offset, maxResults, apiKey } = params;
  const response = await requestWeb(providerConfig.baseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Respond-With": "no-content",
      "X-Retain-Images": "none",
    },
    body: JSON.stringify({ q: query, count: offset + maxResults }),
  }, params);
  if (!response.success) return response;
  const payload = response.data;
  const rows = Array.isArray(payload) ? payload : payload.data;
  if (!Array.isArray(rows) || (payload.code != null && payload.code !== 200)) return invalidResponse();
  const results = rows.slice(offset, offset + maxResults).filter(row => typeof row?.url === "string" && /^https?:\/\//i.test(row.url))
    .map(row => ({ title: row.title || row.url, url: row.url, snippet: row.description || row.content || "" }));
  return { success: true, data: { results } };
}

export async function fetchPage(params) {
  const { providerConfig, url, format } = params;
  const response = await requestWeb(providerConfig.baseUrl, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Return-Format": format },
    body: JSON.stringify({ url }),
  }, params);
  if (!response.success) return response;
  const { code, data } = response.data;
  if (code !== 200 || typeof data?.content !== "string" || !data.content.trim()) return invalidResponse();
  return { success: true, data: { title: data.title, text: data.content } };
}
