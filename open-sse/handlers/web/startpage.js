import { headers, parseFormResults } from "./formSearch.js";
import { attribute, findTag, httpUrl } from "./html.js";
import { requestWeb } from "./request.js";

const HOME = "https://www.startpage.com/";
const CHALLENGE = /anubis_challenge|component---src-pages-captcha|\/sp\/captcha(?:[?"']|$)|cdn\.startpage\.com\/sp\/cdn\/error-pages\/blocked|<title>\s*Captcha\s*<\/title>/i;
const page = {
  linkClass: "result-link",
  empty: /no-results-message|no results found/i,
  resolveLink(href) {
    const url = httpUrl(href);
    if (!url) return;
    const { hostname } = new URL(url);
    if (hostname !== "startpage.com" && !hostname.endsWith(".startpage.com")) return url;
  },
  snippet: block => findTag(block, "p", "description"),
};

function searchToken(html) {
  for (const form of html.matchAll(/<form\b([^<>]*)>([\s\S]*?)<\/form>/gi)) {
    if (attribute(form[1], "action") !== "/sp/search") continue;
    for (const input of form[2].matchAll(/<input\b([^<>]*)>/gi)) {
      if (attribute(input[1], "name") === "sc") return attribute(input[1], "value");
    }
  }
}

export async function search(params) {
  const start = Date.now();
  const home = await requestWeb(HOME, { method: "GET", headers }, params, "text");
  if (!home.success) return home;
  const blocked = { success: false, status: 429, error: "Startpage requires a browser challenge. Choose another search provider." };
  if (CHALLENGE.test(home.data)) return blocked;
  const sc = searchToken(home.data);
  if (!sc) return { success: false, status: 502, error: "Startpage did not return a search token" };
  const timeoutMs = (params.timeoutMs ?? params.providerConfig.timeoutMs) - (Date.now() - start);
  if (timeoutMs <= 0) return { success: false, status: 504, error: "Startpage timed out" };
  const response = await requestWeb(params.providerConfig.baseUrl, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded", Origin: "https://www.startpage.com", Referer: HOME },
    body: new URLSearchParams({ query: params.query, sc }).toString(),
  }, { ...params, timeoutMs }, "text");
  if (!response.success) return response;
  if (CHALLENGE.test(response.data)) return blocked;
  return parseFormResults(response.data, params, page);
}
