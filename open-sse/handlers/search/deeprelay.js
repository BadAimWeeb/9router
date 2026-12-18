import { deepRelayUpstreamId } from "../../config/connectionModelCatalog.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { canonicalizeUsage } from "../../utils/usageTracking.js";
import { makeResult } from "./normalizers.js";

const PROVIDER = "deeprelay";
// DeepRelay allows up to 90 seconds for search itself, plus the model's answer.
const TIMEOUT_MS = 120_000;

export async function runDeepRelaySearch({ body, config, credentials, signal, proxyOptions, resolveSearchModel }) {
  const startedAt = Date.now();
  const token = credentials?.apiKey;
  if (!token) return { status: 401, error: "A DeepRelay API key is required." };
  const { query, max_results: limit = 10, domain_filter: domains, country } = body;
  if (!Number.isSafeInteger(limit) || limit < 1) return { status: 400, error: "max_results must be a positive integer" };
  if (body.search_type && body.search_type !== "web") return { status: 400, error: "DeepRelay only supports web search" };
  if (domains != null && (!Array.isArray(domains) || domains.length > 200 || domains.some(domain => typeof domain !== "string" || !domain.trim()))) {
    return { status: 400, error: "domain_filter must contain at most 200 domain strings" };
  }
  if (country != null && (typeof country !== "string" || !/^[a-z]{2}$/i.test(country))) {
    return { status: 400, error: "country must be a two-letter country code" };
  }
  const tool = { type: "web_search_20250305", name: "web_search", max_uses: 1 };
  if (domains?.length) tool.allowed_domains = domains;
  if (country) tool.user_location = { type: "approximate", country: country.toUpperCase() };

  const selection = resolveSearchModel ? await resolveSearchModel(config.defaultModel) : { model: config.defaultModel };
  if (!selection.model) return selection;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const upstreamStartedAt = Date.now();
  let response, data;
  try {
    response = await proxyAwareFetch(config.endpoint, {
      method: "POST", redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${token}`, "Anthropic-Version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify({
        model: deepRelayUpstreamId(selection.model), max_tokens: 2048,
        messages: [{ role: "user", content: query }], tools: [tool],
        tool_choice: { type: "tool", name: "web_search" },
      }),
    }, proxyOptions);
    data = await response.json();
  } catch {
    if (signal?.aborted) return { status: 499, error: "Search cancelled", retryable: false };
    if (timeout.aborted) return { status: 504, error: "DeepRelay search timed out", retryable: false };
    if (!response || response.ok) return { status: 502, error: "DeepRelay search did not return a valid response", retryable: false };
  }
  if (!response.ok) {
    const message = data?.error?.message;
    return {
      status: response.status,
      error: typeof message === "string" ? message.replaceAll(token, "[redacted]").slice(0, 500) : `DeepRelay returned HTTP ${response.status}`,
      retryAfter: response.headers.get("Retry-After"),
      retryable: response.status < 500,
    };
  }
  if (!Array.isArray(data?.content)) return { status: 502, error: "DeepRelay search response is missing content", retryable: false };

  const retrievedAt = new Date().toISOString();
  const seen = new Set();
  const results = [];
  const errors = new Set();
  let text = "";
  let searchesCompleted = false;
  for (const block of data.content) {
    if (block?.type === "text" && typeof block.text === "string") text += block.text;
    if (block?.type !== "web_search_tool_result") continue;
    if (Array.isArray(block.content)) {
      searchesCompleted = true;
      for (const source of block.content) {
        const url = source?.url;
        if (results.length >= limit) break;
        if (source?.type !== "web_search_result" || typeof url !== "string" || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
        seen.add(url);
        results.push(makeResult(PROVIDER, { url, title: source.title }, results.length, retrievedAt));
      }
    } else if (block.content?.type === "web_search_tool_result_error") {
      errors.add(block.content.error_code || "unavailable");
    }
  }
  if (!searchesCompleted && !errors.size) errors.add("unavailable");

  const usage = data.usage;
  const tokens = canonicalizeUsage(usage && { ...usage, cost: usage.deeprelay_cost ?? usage.cost }) || {};
  return {
    success: true,
    tokens,
    data: {
      provider: PROVIDER, query, results,
      answer: searchesCompleted && results.length && text ? { source: PROVIDER, text, model: selection.model } : null,
      usage: {
        queries_used: usage?.server_tool_use?.web_search_requests ?? null,
        search_cost_usd: null,
        ...(tokens.cost != null && { cost: tokens.cost, cost_source: tokens.cost_source }),
        llm_tokens: tokens.total_tokens ?? null,
      },
      metrics: { response_time_ms: Date.now() - startedAt, upstream_latency_ms: Date.now() - upstreamStartedAt, total_results_available: null },
      errors: [...errors].map(code => ({ code, message: `DeepRelay web search: ${code}` })),
    },
  };
}
