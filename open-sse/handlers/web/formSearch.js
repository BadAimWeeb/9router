import { attribute, findTag, hasClass, textContent } from "./html.js";

export const headers = {
  Accept: "text/html,application/xhtml+xml",
  "Accept-Language": "en-US,en;q=0.9",
};

// Both forms wrap an organic hit in a div with the exact class token 'result'.
// Split only at those boundaries, not at nested result-title or result-link tags.
function* resultBlocks(html) {
  let start;
  for (const match of html.matchAll(/<div\b([^<>]*)>/gi)) {
    if (!hasClass(match[1], "result")) continue;
    if (start != null) yield html.slice(start, match.index);
    start = match.index + match[0].length;
  }
  if (start != null) yield html.slice(start);
}

export function parseFormResults(html, { offset = 0, maxResults = 5 }, { linkClass, resolveLink, snippet, empty }) {
  const results = [];
  const seen = new Set();
  for (const block of resultBlocks(html)) {
    const link = findTag(block, "a", linkClass);
    if (!link) continue;
    const url = resolveLink(attribute(link.attrs, "href"));
    if (!url || seen.has(url)) continue;
    const title = textContent(link.html);
    if (!title) continue;
    seen.add(url);
    if (seen.size <= offset) continue;
    results.push({ title, url, snippet: textContent(snippet(block)?.html) });
    if (results.length === maxResults) break;
  }
  if (!seen.size && !empty.test(html)) {
    return { success: false, status: 502, error: "Unrecognized search results page" };
  }
  return { success: true, data: { results } };
}
