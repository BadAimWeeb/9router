import { buildModelsList } from "@/app/api/v1/models/route.js";
import { handleFetch } from "@/sse/handlers/fetch.js";
import { handleSearch } from "@/sse/handlers/search.js";
import { asyncError, asyncJson, asyncOptions } from "@/sse/services/asyncProvider.js";
import { filterModelsListForKey, getKeyAccessContext } from "@/sse/services/keyAccess.js";
import { AI_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";

// omp has no configurable web-search model API. Its native SearXNG and Firecrawl
// clients do accept a custom endpoint, so expose the subset of each they use:
//   SearXNG:   GET /config, GET /search
//   Firecrawl: POST /v1|v2/search, POST /v1|v2/scrape
const MAX_ATTEMPTS = 3;
const MAX_RESULTS = 20;
const TIME_RANGES = new Set(["day", "week", "month", "year"]);
const FIRECRAWL_RECENCY = { "qdr:d": "day", "qdr:w": "week", "qdr:m": "month", "qdr:y": "year" };

export const OPTIONS = () => asyncOptions("GET, POST, OPTIONS");

async function visibleServices(request, kind) {
  return filterModelsListForKey(await getKeyAccessContext(request), await buildModelsList([kind]));
}

// Combos are an explicit routing choice, then configured accounts, then keyless services.
function automaticOrder(rows) {
  const rank = row => row.owned_by === "combo" ? 0 : AI_PROVIDERS[resolveProviderId(row.owned_by)]?.noAuth ? 2 : 1;
  return rows.toSorted((a, b) => rank(a) - rank(b)).map(row => row.id);
}

/** Try services in order. The shared handlers enforce key, budget and SSRF rules per attempt. */
async function dispatch(request, kind, handler, body, chosen) {
  const services = chosen?.length ? chosen : automaticOrder(await visibleServices(request, kind));
  let failure;
  for (const model of services.slice(0, MAX_ATTEMPTS)) {
    if (request.signal.aborted) break;
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    const response = await handler(new Request(request.url, {
      method: "POST", headers, body: JSON.stringify({ ...body, model }), signal: request.signal,
    }));
    if (response.ok) return { data: await response.json() };
    await failure?.body?.cancel();
    failure = response;
  }
  return { error: failure ?? asyncError(404, `No ${kind === "webSearch" ? "web search" : "web fetch"} service is available to this key.`) };
}

export async function GET(request, { params }) {
  const path = (await params).path.join("/");
  if (path === "config") {
    const rows = await visibleServices(request, "webSearch");
    return asyncJson({ engines: rows.map(({ id }) => ({ name: id, shortcut: id.replace(/\/search$/, "") })) });
  }
  if (path !== "search") return asyncError(404, "Unknown omp web endpoint.");

  const query = new URL(request.url).searchParams;
  const q = query.get("q")?.trim();
  if (!q) return asyncError(400, "Missing search query.");
  const range = query.get("time_range");
  const language = query.get("language");
  const engines = query.get("engines")?.split(",").map(name => name.trim()).filter(Boolean);
  const { data, error } = await dispatch(request, "webSearch", handleSearch, {
    query: q, max_results: MAX_RESULTS,
    ...(TIME_RANGES.has(range) && { time_range: range }),
    ...(language && language !== "all" && { language }),
  }, engines);
  if (error) return error;
  const answer = typeof data.answer === "string" ? data.answer : data.answer?.text;
  return asyncJson({
    query: q,
    results: (data.results ?? []).map(item => ({
      title: item.title, url: item.url, content: item.snippet || item.content?.text || "", engine: data.provider,
      ...(item.published_at && { publishedDate: item.published_at }),
    })),
    answers: answer ? [answer] : [],
    suggestions: [],
    unresponsive_engines: [],
  });
}

export async function POST(request, { params }) {
  const action = /^v[12]\/(search|scrape)$/.exec((await params).path.join("/"))?.[1];
  if (!action) return asyncError(404, "Unknown omp web endpoint.");
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return asyncError(400, "Invalid JSON body");

  if (action === "scrape") {
    const { data, error } = await dispatch(request, "webFetch", handleFetch, { url: body.url, format: "markdown" });
    if (error) return error;
    return asyncJson({ success: true, data: {
      markdown: data.content?.text ?? "", metadata: { title: data.title ?? null, sourceURL: data.url ?? body.url, statusCode: 200 },
    } });
  }
  const { data, error } = await dispatch(request, "webSearch", handleSearch, {
    query: body.query,
    max_results: Number.isSafeInteger(body.limit) && body.limit > 0 ? Math.min(body.limit, MAX_RESULTS) : 10,
    ...(FIRECRAWL_RECENCY[body.tbs] && { time_range: FIRECRAWL_RECENCY[body.tbs] }),
  });
  if (error) return error;
  return asyncJson({ success: true, data: { web: (data.results ?? []).map(item => ({
    title: item.title, url: item.url, description: item.snippet || item.content?.text || "",
  })) } });
}
