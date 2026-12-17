const MB = 1024 ** 2;
const MAX_PARSE_BODY = 68 * MB; // 50 MiB file in base64 plus JSON/multipart framing.
const FORM_FIELDS = ["model", "output_format", "pages"];
const MISTRAL_OPTIONS = ["table_format", "include_image_base64", "image_limit", "image_min_size", "include_blocks",
  "extract_header", "extract_footer", "confidence_scores_granularity", "bbox_annotation_format", "document_annotation_format",
  "document_annotation_prompt"];

export async function readParseBody(request, { externalExtraction = false } = {}) {
  const model = externalExtraction ? request.headers.get("x-9router-model")?.trim() : null;
  if (externalExtraction && !model) return { error: "Set X-9Router-Model to the parse model ID" };
  const limit = externalExtraction ? 50 * MB : MAX_PARSE_BODY;
  let size = 0;
  const tooLarge = () => ({ error: "Parse request is too large", status: 413 });
  if (Number(request.headers.get("content-length")) > limit) return tooLarge();
  const contentType = request.headers.get("content-type") || "";
  const form = /^multipart\/form-data(?:;|$)/i.test(contentType);
  const body = new Response(request.body?.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > limit) controller.error(new RangeError("Parse request is too large"));
      else controller.enqueue(chunk);
    },
  })), { headers: { "Content-Type": contentType } });
  try {
    if (externalExtraction) {
      const blob = await body.blob();
      if (!blob.size) return { error: "Provide a non-empty file body" };
      const encoded = request.headers.get("x-filename") || "upload";
      let filename = encoded;
      try { filename = decodeURIComponent(encoded); } catch { /* keep the literal name */ }
      filename = filename.split(/[/\\]/).pop().replace(/[\r\n\0]/g, "") || "upload";
      const file = new File([blob], filename, { type: blob.type.split(";", 1)[0] });
      return { body: { model, file } };
    }
    if (!form) return { body: await body.json() };
    const data = await body.formData();
    const files = data.getAll("file");
    if (files.length !== 1 || !(files[0] instanceof Blob) || !files[0].size) return { error: "Provide one non-empty file upload" };
    const parsed = { file: files[0] };
    for (const key of FORM_FIELDS) {
      if (data.has(key)) parsed[key] = key === "pages" ? JSON.parse(data.get(key)) : data.get(key);
    }
    return { body: parsed };
  } catch {
    return size > limit ? tooLarge() : { error: externalExtraction ? "Invalid file body" : form ? "Invalid multipart parse request" : "Invalid JSON body" };
  }
}

function documentSource(document) {
  if (!document || (document.type !== "image_url" && document.type !== "document_url")) return null;
  const value = document[document.type];
  if (typeof value !== "string") return null;
  const data = /^data:([\w.+-]+\/[\w.+-]+);base64,/i.exec(value);
  if (data && data[0].length < value.length) return { value, type: document.type, mime: data[1].toLowerCase(), bytes: Math.floor((value.length - data[0].length) * 3 / 4) - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0) };
  if (!/^https?:\/\//i.test(value)) return null;
  const url = URL.parse(value);
  return url && !url.username && !url.password ? { value, type: document.type } : null;
}

export async function buildParseRequest(body, { provider, model, config }) {
  const { file, document, pages, output_format = "markdown" } = body;
  if (output_format !== "markdown" && output_format !== "blocks") return { error: 'output_format must be "markdown" or "blocks"' };
  if (pages !== undefined && (!Array.isArray(pages) || !pages.length || pages.some(page => !Number.isSafeInteger(page) || page < 0))) {
    return { error: "pages must be a non-empty array of zero-based page indices" };
  }
  if (file !== undefined && (!(file instanceof Blob) || document !== undefined)) return { error: "Use multipart file upload or a JSON document, not both" };
  if (provider !== "mistral" && pages !== undefined) return { error: `${provider} does not support page selection on this endpoint` };
  const source = file
    ? { mime: file.type, type: file.type.startsWith("image/") ? "image_url" : "document_url", bytes: file.size }
    : documentSource(document);
  if (!source) return { error: "Provide a multipart file or a document with an HTTP(S) URL or base64 data URL" };
  const limit = provider === "cohere" ? 20 : 50;
  if (source.bytes > limit * MB) return { error: `${provider} accepts files up to ${limit} MiB`, status: 413 };
  if (source.mime && source.type === "image_url" && !source.mime.startsWith("image/")) {
    return { error: "image_url must contain an image" };
  }
  if (provider === "cohere" && source.type !== "image_url") return { error: "Cohere Parse accepts images only; use Mistral or Firecrawl for documents" };

  if (provider === "firecrawl") {
    if (source.type === "image_url" || source.mime?.startsWith("image/")) return { error: "Firecrawl Parse accepts documents, not standalone images" };
    if (output_format !== "markdown") return { error: "Firecrawl supports markdown output on this endpoint" };
    const options = { formats: ["markdown"], parsers: [{ type: "pdf", pages: true }] };
    if (file) {
      const form = new FormData();
      form.set("file", file);
      form.set("options", JSON.stringify(options));
      return { url: config.baseUrl, form };
    }
    if (source.mime) return { error: "Use a multipart file upload rather than a data URL for Firecrawl" };
    return { url: config.urlEndpoint, payload: { url: source.value, ...options } };
  }

  const value = file ? `data:${source.mime || "application/octet-stream"};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}` : source.value;
  const payload = { model, document: { type: source.type, [source.type]: value } };
  if (provider === "cohere") {
    payload.output_format = output_format;
  } else {
    if (pages !== undefined) payload.pages = pages;
    for (const key of MISTRAL_OPTIONS) if (body[key] !== undefined) payload[key] = body[key];
    if (output_format === "blocks") payload.include_blocks = true;
  }
  return { url: config.baseUrl, payload };
}

export function normalizeParseResponse(raw, { provider, fullModel }) {
  let pages;
  let count;
  let finishReason;
  let metadata;
  if (provider === "firecrawl") {
    const data = raw?.data;
    if (raw?.success !== true) return null;
    metadata = data?.metadata;
    count = metadata?.numPages;
    if (Array.isArray(data?.pages) && data.pages.length) {
      pages = data.pages.map(({ pageNumber, markdown }) => ({ index: pageNumber - 1, markdown }));
    } else if (typeof data?.markdown === "string") {
      // Firecrawl does not expose physical page boundaries for all file types.
      return { model: fullModel, provider, markdown: data.markdown, ...(metadata && { metadata }),
        ...(Number.isSafeInteger(count) && { usage: { pages: count } }) };
    }
    if (count < metadata?.totalPages) finishReason = "truncated";
  } else if (Array.isArray(raw?.pages)) {
    if (provider === "cohere") {
      pages = raw.pages.map(({ index, markdown, blocks }) => ({ index,
        ...(typeof markdown?.content === "string" && { markdown: markdown.content }),
        ...(markdown?.images && { images: markdown.images }), ...(blocks && { blocks }) }));
      count = raw.meta?.billed_units?.pages;
      finishReason = raw.finish_reason?.toLowerCase();
    } else {
      pages = raw.pages;
      count = raw.usage_info?.pages_processed;
      if (raw.document_annotation != null) metadata = { document_annotation: raw.document_annotation };
    }
  }
  if (!pages?.length || pages.some(page => !Number.isSafeInteger(page?.index) || page.index < 0 ||
    (typeof page.markdown !== "string" && !Array.isArray(page.blocks)))) return null;
  return { ...(raw.id && { id: raw.id }), model: fullModel, provider, pages,
    ...(metadata && { metadata }), ...(finishReason && { finish_reason: finishReason }),
    usage: { ...raw.meta?.tokens, pages: count ?? pages.length },
    ...(raw.meta?.warnings && { warnings: raw.meta.warnings }) };
}

export function openWebUIExtraction(data, file) {
  const metadata = { source: file.name, content_type: file.type, model: data.model,
    ...(data.finish_reason && { finish_reason: data.finish_reason }) };
  if (typeof data.markdown === "string") {
    return data.markdown.trim() ? [{ page_content: data.markdown, metadata }] : [];
  }
  return data.pages.flatMap(({ index, markdown }) => typeof markdown === "string" && markdown.trim()
    ? [{ page_content: markdown, metadata: { ...metadata, page: index + 1 } }]
    : []);
}
