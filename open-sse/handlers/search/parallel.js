import { callParallelTool, parallelToolRequest } from "../parallelMcp.js";
import { normalizeSearchResponse } from "./normalizers.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function buildParallelRequest(config, params) {
  const { query, searchType = "web", mode, verticalId, verticalArgs } = params;
  const apiKey = config.id === "parallel-api" ? params.token : undefined;
  if (config.id === "parallel-api" && !apiKey) throw new Error("Parallel API requires a configured API key");
  if (!config.searchTypes.includes(searchType)) throw new Error("Unsupported Parallel search_type");
  if (params.country || params.language || params.timeRange || params.domainFilter?.length) {
    throw new Error("Parallel search does not support country, language, time_range or domain_filter");
  }
  if (searchType !== "vertical" && (verticalId != null || verticalArgs != null)) {
    throw new Error("vertical_id and arguments require search_type 'vertical'");
  }
  if (searchType === "verticals" || searchType === "vertical") {
    if (mode != null || params.offset != null || params.requestedMaxResults != null) {
      throw new Error("Verticals use their own arguments, not top-level mode, offset or max_results");
    }
    if (searchType === "verticals") return parallelToolRequest("find_verticals", { objective: query }, apiKey);
    if (typeof verticalId !== "string" || !/^[\w-]+(?:\.[\w-]+)+$/.test(verticalId)) {
      throw new Error("Specify a vertical_id returned by search_type 'verticals'");
    }
    if (verticalArgs !== undefined && !record(verticalArgs)) throw new Error("Vertical arguments must be an object");
    if (!apiKey && verticalArgs?.mode === "advanced") throw new Error("Advanced mode requires parallel-api");
    return parallelToolRequest("search_vertical", { id: verticalId, arguments: verticalArgs }, apiKey);
  }
  if (params.offset != null && (!Number.isSafeInteger(params.offset) || params.offset < 0 || params.offset >= config.maxMaxResults)) {
    throw new Error(`Parallel offset must be between 0 and ${config.maxMaxResults - 1}`);
  }
  const tier = mode ?? "fast";
  if (!config.modes[searchType].includes(tier)) {
    throw new Error(apiKey ? `Supported ${searchType} modes: ${config.modes[searchType].join(", ")}`
      : "Anonymous Parallel only supports fast mode. Use parallel-api for other modes");
  }
  const args = { objective: query, search_queries: [query] };
  if (searchType === "images") {
    if (query.length > 400 || (query.length > 200 && [...query].length > 200)) {
      throw new Error("Parallel image queries may contain at most 200 characters");
    }
    return parallelToolRequest("image_search", { ...args, mode: tier }, apiKey);
  }
  return parallelToolRequest("web_search", args, apiKey, tier);
}

function acceptsVerticals(data) {
  // Only the closest matches include an input schema. Other IDs remain discoverable.
  return Array.isArray(data?.verticals) && data.verticals.every(item =>
    typeof item?.id === "string" && (item.input_schema == null || record(item.input_schema)));
}

function verticalContent(value) {
  // MCP encodes some sources (including places) as JSON inside a text field.
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

function searchUsage(result, provider, type, mode) {
  const usage = { queries_used: 1, search_cost_usd: 0 };
  if (provider === "parallel") return usage;
  const entries = result.usage;
  const validCost = cost => Number.isFinite(cost) && cost >= 0;
  if (Array.isArray(entries) && entries.length && entries.every(entry => validCost(entry?.cost_usd))) {
    usage.search_cost_usd = entries.reduce((sum, entry) => sum + entry.cost_usd, 0);
  } else if (validCost(result.data.cost_usd)) {
    usage.search_cost_usd = result.data.cost_usd;
  } else if (type === "web" || type === "images") {
    usage.search_cost_usd = mode === "advanced" || mode === "basic" ? 0.005 : 0.001;
    usage.cost_source = "estimate";
  } else if (type === "vertical") {
    usage.search_cost_usd = null;
  }
  return usage;
}

export async function runParallelSearch(request, options, provider, params, startTime) {
  const { searchType, query, verticalId, offset = 0, maxResults } = params;
  const accepts = searchType === "verticals" ? acceptsVerticals : searchType === "vertical"
    ? data => data?.id === verticalId && data.content != null && Array.isArray(data.citations)
    : undefined;
  const result = await callParallelTool(request, options, accepts);
  if (!result.success) return result;
  const duration = Date.now() - startTime;
  const data = {
    provider, search_type: searchType,
    usage: searchUsage(result, provider, searchType, params.mode),
    metrics: { response_time_ms: duration, upstream_latency_ms: duration },
    errors: [],
  };
  if (searchType === "vertical") {
    data.vertical_id = verticalId;
    data.content = verticalContent(result.data.content);
    data.citations = result.data.citations;
  } else if (searchType === "verticals") {
    data.query = query;
    data.verticals = result.data.verticals;
  } else {
    const normalized = normalizeSearchResponse(provider, result.data, query, searchType);
    data.query = query;
    data.mode = params.mode ?? "fast";
    data.results = normalized.results.slice(offset, offset + maxResults);
    data.metrics.total_results_available = normalized.totalResults;
    data.answer = null;
  }
  return { success: true, data };
}
