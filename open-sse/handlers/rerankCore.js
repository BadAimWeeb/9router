const isText = value => typeof value === "string" && value.trim().length > 0;
const isDocument = value => value && typeof value === "object" && !Array.isArray(value) &&
  (isText(value.text) || isText(value.image)) &&
  (value.text === undefined || typeof value.text === "string") &&
  (value.image === undefined || typeof value.image === "string" && /^(?:https?:\/\/|data:image\/[\w.+-]+;base64,)./i.test(value.image));

export function buildRerankRequest(body, { provider, model, upstreamModel, upstreamProvider, config }) {
  const { query, documents, top_n, stream } = body;
  const maxDocuments = provider === "nvidia" ? 512 : 1000;
  if (!isText(query)) return { error: "query must be a non-empty string" };
  if (!Array.isArray(documents) || documents.length < 1 || documents.length > maxDocuments ||
      documents.some(document => !isText(document) && !isDocument(document))) {
    return { error: `documents must contain 1-${maxDocuments} strings or objects with text and/or an image URL` };
  }
  if (top_n !== undefined && (!Number.isSafeInteger(top_n) || top_n < 1)) return { error: "top_n must be a positive integer" };
  if (stream !== undefined && stream !== false) return { error: "Rerank does not support streaming" };
  const topN = Math.min(top_n ?? documents.length, documents.length);
  const base = { model: upstreamModel || model, query, documents, ...(top_n !== undefined && { top_n: topN }) };

  if (provider === "cohere") {
    if (documents.some(document => !isText(document) && document.image !== undefined)) {
      return { error: "Cohere Rerank accepts text documents only" };
    }
    const { max_tokens_per_doc, relevant_spans, priority } = body;
    const payload = { ...base, documents: documents.map(document => typeof document === "string" ? document : document.text),
      ...(max_tokens_per_doc !== undefined && { max_tokens_per_doc }),
      ...(relevant_spans !== undefined && { relevant_spans }), ...(priority !== undefined && { priority }) };
    return { url: config.baseUrl, payload, documents, topN };
  }
  if (provider === "nvidia") {
    const { truncate } = body;
    if (truncate !== undefined && truncate !== "NONE" && truncate !== "END") return { error: 'truncate must be "NONE" or "END"' };
    if (documents.some(document => document.image !== undefined && !/^data:image\/(?:png|jpeg);base64,.+/i.test(document.image))) {
      return { error: "NVIDIA Rerank requires PNG or JPEG base64 data URLs for images" };
    }
    const payload = { model: upstreamModel, query: { text: query }, passages: documents.map(asDocument),
      ...(truncate !== undefined && { truncate }) };
    // upstreamModel comes from a registered model, never from a user-controlled URL.
    return { url: `${config.baseUrl}/${upstreamModel}/reranking`, payload, documents, topN };
  }
  const { provider: preferences, session_id, trace, user } = body;
  if (preferences !== undefined && (!preferences || typeof preferences !== "object" || Array.isArray(preferences))) {
    return { error: "OpenRouter provider preferences must be an object" };
  }
  return { url: config.baseUrl, documents, topN, payload: { ...base,
    ...(upstreamProvider ? { provider: { ...preferences, only: [upstreamProvider] } } : preferences !== undefined && { provider: preferences }),
    ...(session_id !== undefined && { session_id }), ...(trace !== undefined && { trace }), ...(user !== undefined && { user }) } };
}

function asDocument(document) {
  if (typeof document === "string") return { text: document };
  const { text, image } = document;
  return { ...(text !== undefined && { text }), ...(image !== undefined && { image }) };
}

export function normalizeRerankResponse(raw, { provider, fullModel }, { documents, topN }) {
  const nvidia = provider === "nvidia";
  const rankings = nvidia ? raw?.rankings : raw?.results;
  if (!Array.isArray(rankings) || !rankings.length) return null;
  const seen = new Set();
  const results = [];
  for (const entry of rankings) {
    const index = entry?.index;
    const score = nvidia ? entry?.logit : entry?.relevance_score;
    if (!Number.isSafeInteger(index) || index < 0 || index >= documents.length || !Number.isFinite(score) || seen.has(index)) return null;
    seen.add(index);
    if (results.length < topN) results.push({ index, relevance_score: score, document: asDocument(documents[index]),
      ...(entry.relevant_spans !== undefined && { relevant_spans: entry.relevant_spans }) });
  }
  const units = raw.meta?.billed_units;
  const usage = raw.usage ?? ((units || raw.meta?.tokens) && { ...raw.meta?.tokens,
    ...(units?.search_units !== undefined && { search_units: units.search_units }) });
  return { ...(raw.id !== undefined && { id: raw.id }), model: fullModel, results,
    ...(nvidia && { score_type: "logit" }), ...(raw.provider && { provider: raw.provider }),
    ...(usage && { usage }), ...(raw.meta && { meta: raw.meta }) };
}
