import { requestWeb } from "./request.js";

// HN supplies HTML bodies but plain titles. Keep the link text, not user-provided hrefs.
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#039": "'", "#x27": "'", "#x2F": "/" };
function bodyText(html) {
  if (typeof html !== "string") return "";
  return html.replace(/<\/?(?:p|pre|br)\b[^<>]*>/gi, " ").replace(/<[^<>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#0?39|#x27|#x2F);/g, (_, key) => entities[key])
    .replace(/\s+/g, " ").trim();
}

function storySnippet(hit) {
  const stats = `${hit.points ?? 0} points, ${hit.num_comments ?? 0} comments${hit.author ? `, by ${hit.author}` : ""}`;
  const parts = [stats];
  if (typeof hit.url === "string" && /^https?:\/\//i.test(hit.url) && URL.canParse(hit.url)) {
    const url = new URL(hit.url);
    if (!url.username && !url.password) parts.push(hit.url);
  }
  if (hit.story_text) parts.push(bodyText(hit.story_text));
  return parts.join(" — ");
}

function source(hit, kind) {
  const url = `https://news.ycombinator.com/item?id=${hit.objectID}`;
  const story = kind === "story";
  const title = story ? hit.title || url
    : `Comment${hit.author ? ` by ${hit.author}` : ""}${hit.story_title ? ` on: ${hit.story_title}` : ""}`;
  const snippet = story ? storySnippet(hit) : bodyText(hit.comment_text);
  const result = { title, url, snippet: snippet.slice(0, 500) };
  if (typeof hit.created_at === "string" && Number.isFinite(Date.parse(hit.created_at))) result.published_at = hit.created_at;
  return result;
}

async function searchKind(params, query, kind) {
  const { baseUrl, method } = params.providerConfig;
  const response = await requestWeb(`${baseUrl}?${query}&tags=${kind}`, {
    method, headers: { Accept: "application/json" },
  }, params);
  if (!response.success) return response;
  const hits = response.data.hits;
  const valid = Array.isArray(hits) && hits.filter(hit => typeof hit?.objectID === "string" && /^\d+$/.test(hit.objectID));
  if (!valid || (hits.length && !valid.length)) {
    return { success: false, status: 502, error: "Hacker News returned invalid search results" };
  }
  return { success: true, hits: valid };
}

export async function search(params) {
  const { query, providerConfig, offset = 0, maxResults = providerConfig.defaultMaxResults } = params;
  const count = offset + maxResults;
  const keywords = query.replace(/(?:^|\s)site:news\.ycombinator\.com(?=\s|$)/gi, "").trim();
  const options = new URLSearchParams({ query: keywords, advancedSyntax: "true", hitsPerPage: String(count) });
  const [stories, comments] = await Promise.all([
    searchKind(params, options, "story"),
    keywords ? searchKind(params, options, "comment") : { success: true, hits: [] },
  ]);
  if (!stories.success) return stories;
  if (!comments.success) return comments;

  // Stories and comments rank separately. Compute both prefix splits so pagination
  // doesn't repeat an item when either kind has to fill the other's unused slots.
  const storyCount = n => Math.min(stories.hits.length, Math.max(Math.ceil(n / 2), n - comments.hits.length));
  const from = storyCount(offset);
  const to = storyCount(count);
  const results = [];
  for (let i = from; i < to; i++) results.push(source(stories.hits[i], "story"));
  for (let i = offset - from; i < count - to && i < comments.hits.length; i++) results.push(source(comments.hits[i], "comment"));
  return { success: true, data: { results } };
}
