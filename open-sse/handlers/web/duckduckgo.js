import { headers, parseFormResults } from "./formSearch.js";
import { findTag, httpUrl } from "./html.js";
import { requestWeb } from "./request.js";

const page = {
  linkClass: "result__a",
  empty: /no-results__message|class=["']no-results["']/i,
  resolveLink(href) {
    if (!href || !URL.canParse(href, "https://duckduckgo.com")) return;
    const url = new URL(href, "https://duckduckgo.com");
    if (url.hostname === "duckduckgo.com" || url.hostname.endsWith(".duckduckgo.com")) {
      if (url.pathname === "/y.js") return;
      if (url.pathname === "/l/") return httpUrl(url.searchParams.get("uddg"));
    }
    return httpUrl(url.href);
  },
  snippet: block => findTag(block, "a", "result__snippet")
    ?? findTag(block, "div", "result__snippet") ?? findTag(block, "span", "result__snippet"),
};

export async function search(params) {
  const response = await requestWeb(params.providerConfig.baseUrl, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded", Referer: "https://html.duckduckgo.com/" },
    body: new URLSearchParams({ q: params.query, b: "" }).toString(),
  }, params, "text");
  if (!response.success) return response;
  if (/anomaly-modal|anomaly\.js|bots use DuckDuckGo too/i.test(response.data)) {
    return { success: false, status: 429, error: "DuckDuckGo blocked the anonymous search request" };
  }
  return parseFormResults(response.data, params, page);
}
