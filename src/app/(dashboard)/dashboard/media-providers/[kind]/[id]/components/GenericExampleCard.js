"use client";

import { useState, useEffect, useSyncExternalStore } from "react";
import { Button, Card } from "@/shared/components";
import { AI_PROVIDERS, MEDIA_PROVIDER_KINDS, getProviderAlias, resolveProviderId } from "@/shared/constants/providers";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useCurlExample } from "@/shared/components/DemoKeySelect";
import { Row, KIND_EXAMPLE_CONFIG, MEDIA_FIELD_CLASS } from "./exampleShared";
import { ParallelSearchFields, ParallelSearchPreview, parallelSearchDefaults, parallelSearchRequest } from "./ParallelSearchExample";

const CLOUDFLARE_TEST_IMAGE_URL = "https://pub-1fb693cb11cc46b2b2f656f51e015a2c.r2.dev/dog.png";
const CLOUDFLARE_TEST_MASK_URL = "https://pub-1fb693cb11cc46b2b2f656f51e015a2c.r2.dev/dog-mask.png";
// HuggingFace router edit models need a source image; reuse the public dog sample so
// the card is runnable as-is. The router derives it from inputs, not from the Hub host.
const HUGGINGFACE_TEST_IMAGE_URL = CLOUDFLARE_TEST_IMAGE_URL;

function getImageEditDefaults(providerId, modelId) {
  if (providerId === "huggingface") {
    return { image: HUGGINGFACE_TEST_IMAGE_URL };
  }
  if (providerId !== "cloudflare-ai") return {};
  if (modelId === "@cf/runwayml/stable-diffusion-v1-5-img2img") {
    return { image: CLOUDFLARE_TEST_IMAGE_URL };
  }
  if (modelId === "@cf/runwayml/stable-diffusion-v1-5-inpainting") {
    return { image: CLOUDFLARE_TEST_IMAGE_URL, mask_image: CLOUDFLARE_TEST_MASK_URL };
  }
  return {};
}

function toImagePreviewSrc(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return "";
  if (/^(data:image\/|https?:\/\/)/i.test(trimmed)) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

// The origin is constant for the lifetime of the document. Use a server
// snapshot so the example hydrates without guessing the browser's origin.
const subscribeOrigin = () => () => {};
const browserOrigin = () => window.location.origin;
const serverOrigin = () => "";

export function GenericExampleCard({ providerId, customAlias, kind, catalogModels, customModels }) {
  const providerAlias = getProviderAlias(providerId);
  const resolvedId = resolveProviderId(providerAlias);
  const safeProviderAlias = customAlias || (resolvedId === providerId ? providerAlias : providerId);
  const kindConfig = MEDIA_PROVIDER_KINDS.find((k) => k.id === kind);
  const parallelDecision = providerId === "parallel" && kind === "systemone";
  const inferenceDecision = providerId === "inference-net" && kind === "systemone";
  const exConfig = parallelDecision ? {
    ...KIND_EXAMPLE_CONFIG.systemone,
    defaultInput: "IANA example domains: example.com",
    inputPlaceholder: "Public entity or topic to research",
    defaultResponse: JSON.stringify({ mode: "fast", answers: { reserved: { type: "noul", noul: 0.98 } } }, null, 2),
  } : inferenceDecision ? {
    ...KIND_EXAMPLE_CONFIG.systemone,
    defaultResponse: "Run the request to see your model's answers and input token usage. Decisions generate no output tokens.",
  } : KIND_EXAMPLE_CONFIG[kind];
  const asyncVideo = kind === "video" && ["deeprelay", "opencode-zen", "nanogpt-payg"].includes(providerId);
  const safeExConfig = exConfig || {};
  const formats = kind === "webFetch" ? AI_PROVIDERS[providerId]?.fetchConfig?.formats : null;
  const hasFormats = Array.isArray(formats) && formats.length > 0;
  const search = kind === "webSearch" ? AI_PROVIDERS[providerId]?.searchConfig : null;
  const parallelSearch = search && (providerId === "parallel" || providerId === "parallel-api");
  const extraFields = parallelSearch ? [] : (safeExConfig.extraFields || []).filter(field => !search?.params || search.params.includes(field.key)).map(field => {
    if (field.key === "max_results" && search) {
      return { ...field, default: search.defaultMaxResults ?? field.default, max: search.maxMaxResults ?? field.max };
    }
    const options = field.key === "format" && hasFormats ? formats : field.key === "search_type" ? search?.searchTypes : null;
    return options?.length ? { ...field, options, default: options.includes(field.default) ? field.default : options[0] } : field;
  });

  // Get models for this kind (e.g., type="image")
  const kindModels = (catalogModels ?? getModelsByProviderId(providerId)).filter((m) => m.kinds?.includes(kind) || getModelKind(m) === kind);
  if (kind === "systemone") {
    for (const model of customModels) {
      if (!kindModels.some((m) => m.id === model.id)) kindModels.push(model);
    }
  }
  const needsModel = !["webSearch", "webFetch"].includes(kind);
  const allowManualModel = needsModel && kindModels.length === 0;
  const [modelChoice, setSelectedModel] = useState("");
  const [manualModel, setManualModel] = useState("");
  const selectedModelObj = kindModels.find((m) => m.id === modelChoice) || kindModels[0];
  const selectedModel = selectedModelObj?.id ?? manualModel;
  const supportsEdit = !!(Array.isArray(selectedModelObj?.capabilities) ? selectedModelObj.capabilities.includes("edit") : selectedModelObj?.capabilities?.imageEdit);
  const supportsMask = Array.isArray(selectedModelObj?.capabilities) && selectedModelObj.capabilities.includes("mask");

  const [input, setInput] = useState(parallelSearch ? "Museums in London and their opening hours" : safeExConfig.defaultInput || "");
  const [question, setQuestion] = useState("");
  const [refImage, setRefImage] = useState("");
  const [maskImage, setMaskImage] = useState("");
  const [extraValues, setExtraValues] = useState(() => parallelSearch ? parallelSearchDefaults(search) :
    extraFields.reduce((acc, f) => { acc[f.key] = f.default ?? ""; return acc; }, {})
  );
  const { apiKey, curlKey, picker, preview } = useCurlExample();
  const [useTunnel, setUseTunnel] = useState(false);
  const localEndpoint = useSyncExternalStore(subscribeOrigin, browserOrigin, serverOrigin);
  const [tunnelEndpoint, setTunnelEndpoint] = useState("");
  const [result, setResult] = useState(null);
  const [progress, setProgress] = useState(null); // { stage, bytesReceived }
  const [partialImage, setPartialImage] = useState(null);
  const [imageOutputFormat, setImageOutputFormat] = useState("json"); // json | binary
  const [binaryImageUrl, setBinaryImageUrl] = useState("");
  const [videoBlob, setVideoBlob] = useState(null);
  useEffect(() => () => { if (videoBlob) URL.revokeObjectURL(videoBlob); }, [videoBlob]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [connections, setConnections] = useState([]);
  const [pinnedConnectionId, setPinnedConnectionId] = useState("");
  const { copied: copiedCurl, copy: copyCurl } = useCopyToClipboard();
  const { copied: copiedRes, copy: copyRes } = useCopyToClipboard();

  useEffect(() => {
    fetch("/api/tunnel/status")
      .then((r) => r.json())
      .then((d) => { if (d.publicUrl) setTunnelEndpoint(d.publicUrl); })
      .catch(() => {});
    if (kind === "image") {
      fetch("/api/providers", { cache: "no-store" })
        .then((r) => r.ok ? r.json() : null)
        .then((data) => {
          if (data) setConnections(data.connections.filter((c) => c.provider === providerId && c.isActive !== false));
        })
        .catch(() => {});
    }
  }, [kind, providerId]);

  // Safe to early-return now that all hooks are declared
  if (!kindConfig || !exConfig) return null;

  const endpoint = useTunnel ? tunnelEndpoint : localEndpoint;
  const apiPath = kindConfig.endpoint.path;
  // webSearch/webFetch: use safeProviderAlias only. Other kinds: append model when present.
  const modelFull = !needsModel
    ? safeProviderAlias
    : (selectedModel.trim() ? `${safeProviderAlias}/${selectedModel.trim()}` : (allowManualModel ? "" : safeProviderAlias));
  const imageEditDefaults = getImageEditDefaults(providerId, selectedModel);
  const effectiveRefImage = refImage.trim() || imageEditDefaults.image || "";
  const effectiveMaskImage = maskImage.trim() || imageEditDefaults.mask_image || "";
  const refImagePreviewSrc = toImagePreviewSrc(effectiveRefImage);
  const maskImagePreviewSrc = toImagePreviewSrc(effectiveMaskImage);

  const supportedFields = (!needsModel || allowManualModel ? extraFields : extraFields.filter((field) => selectedModelObj?.params?.includes(field.key)))
    .map(field => kind === "image" && field.key === "size" && selectedModelObj?.sizes?.length
      ? { ...field, options: ["", ...selectedModelObj.sizes], default: "" } : field);
  const extraBodyFromFields = {};
  for (const field of supportedFields) {
    let value = extraValues[field.key];
    if (field.key === "format" && hasFormats && !formats.includes(value)) value = field.default;
    if (field.key === "size" && selectedModelObj?.sizes?.length && !field.options.includes(value)) value = field.default;
    if (value !== "" && value != null && !Number.isNaN(value)) extraBodyFromFields[field.key] = value;
  }
  const isFieldsShape = selectedModelObj?.payloadShape === "fields";
  const systemonePayload = kind === "systemone" ? (isFieldsShape ? {
    fields: { summary: { type: "text", instructions: question.trim() || "Extract the key request summary." } },
  } : parallelDecision ? {
    questions: { reserved: { type: "noul", instructions: question.trim() || "Is this domain reserved for documentation?" } },
  } : inferenceDecision ? {
    questions: {
      is_urgent: { type: "noul", instructions: question.trim() || "Does this request require urgent attention?" },
      department: { type: "choice", instructions: "Which team should handle this?", criteria: ["billing", "shipping", "support"] },
      priority: { type: "score", instructions: "Rate the impact on the customer's business from 1 to 5." },
    },
  } : {
    questions: { is_urgent: { type: "noul", instructions: question.trim() || "Does this request require urgent attention?" } },
  }) : {};
  const parallelRequest = parallelSearch ? parallelSearchRequest(search, extraValues, input) : null;
  const canRun = modelFull && !parallelRequest?.error && (!selectedModelObj?.requiresImage || extraBodyFromFields.image) && (parallelRequest?.body?.search_type === "vertical" || input.trim());
  const changeSearch = (patch) => {
    if (patch.search_type && patch.search_type !== extraValues.search_type) {
      setResult(null);
      setError("");
    }
    setExtraValues({ ...extraValues, ...patch });
  };
  const requestBody = parallelSearch ? { model: modelFull, ...parallelRequest.body } : {
    model: modelFull,
    [exConfig.bodyKey]: input,
    ...exConfig.extraBody,
    ...extraBodyFromFields,
    ...systemonePayload,
    ...(supportsEdit && effectiveRefImage ? { image: effectiveRefImage } : {}),
    ...(supportsMask && effectiveMaskImage ? { mask_image: effectiveMaskImage } : {}),
  };

  // Streaming supported for codex image (Plus/Pro accounts) — disabled when binary output requested
  const wantBinary = kind === "image" && imageOutputFormat === "binary";
  const useStreaming = kind === "image" && providerId === "codex" && !wantBinary;
  const apiPathWithQuery = `${apiPath}${wantBinary ? "?response_format=binary" : ""}`;
  const headersPreview = `-H "Content-Type: application/json" \\\n  -H "Authorization: Bearer ${curlKey}"${pinnedConnectionId ? ` \\\n  -H "x-connection-id: ${pinnedConnectionId}"` : ""}${useStreaming ? ` \\\n  -H "Accept: text/event-stream"` : ""}`;
  const curlSnippet = `curl${asyncVideo ? " -i" : ""} -X ${kindConfig.endpoint.method} ${endpoint}${apiPathWithQuery} \\
  ${headersPreview.replace(/\\\n  /g, "\\\n  ")} \\
  -d '${JSON.stringify(requestBody).replaceAll("'", "'\\''")}'${wantBinary ? " \\\n  --output image.png" : ""}`;

  const handleRun = async () => {
    if (!canRun) return;
    setRunning(true);
    setError("");
    setResult(null);
    setVideoBlob(null);
    setProgress(null);
    setPartialImage(null);
    if (binaryImageUrl) { try { URL.revokeObjectURL(binaryImageUrl); } catch {} setBinaryImageUrl(""); }
    const start = Date.now();
    try {
      const headers = { "Content-Type": "application/json" };
      if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
      if (pinnedConnectionId) headers["x-connection-id"] = pinnedConnectionId;
      if (useStreaming) headers["Accept"] = "text/event-stream";
      const body = { ...requestBody, model: modelFull };
      const res = await fetch(`/api${apiPathWithQuery}`, {
        method: kindConfig.endpoint.method,
        headers,
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data?.error?.message || data?.error || `HTTP ${res.status}`);
        return;
      }
      const ctype = res.headers.get("content-type") || "";
      // Binary image response — convert to blob URL
      if (ctype.startsWith("image/")) {
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        setBinaryImageUrl(objUrl);
        setResult({ data: { binary: true, mime: ctype, size: blob.size }, latencyMs: Date.now() - start });
        return;
      }
      const isSse = ctype.includes("text/event-stream");
      if (isSse && res.body) {
        // Parse SSE: progress / partial_image / done / error
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let finalData = null;
        let streamErr = null;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let sep;
          while ((sep = buf.indexOf("\n\n")) !== -1) {
            const block = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            let evt = null, dataStr = "";
            for (const line of block.split("\n")) {
              if (line.startsWith("event:")) evt = line.slice(6).trim();
              else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
            }
            if (!evt) continue;
            try {
              const payload = dataStr ? JSON.parse(dataStr) : {};
              if (evt === "progress") setProgress(payload);
              else if (evt === "partial_image") setPartialImage(payload);
              else if (evt === "done") finalData = payload;
              else if (evt === "error") streamErr = payload?.message || "Stream error";
            } catch {}
          }
        }
        const latencyMs = Date.now() - start;
        if (streamErr) { setError(streamErr); return; }
        if (finalData) setResult({ data: finalData, latencyMs });
      } else {
        const data = await res.json();
        const latencyMs = Date.now() - start;
        setResult({ data, latencyMs, connectionId: res.headers.get("x-9router-connection-id") });
      }
    } catch (e) {
      setError(e.message || "Network error");
    } finally {
      setRunning(false);
    }
  };

  const jobId = asyncVideo && result?.data?.request_id;
  const jobPath = jobId ? `/v1/videos/${encodeURIComponent(jobId)}` : null;
  const status = result?.data?.status;
  const canPoll = jobPath && !["completed", "failed", "cancelled", "expired"].includes(status);
  const contentPath = jobPath && result?.data.video?.url?.startsWith(`${jobPath}/content?`)
    ? result.data.video.url : null;

  async function checkVideo(download) {
    setRunning(true);
    setError("");
    const start = Date.now();
    try {
      const headers = { Authorization: `Bearer ${apiKey}` };
      if (result.connectionId) headers["x-connection-id"] = result.connectionId;
      // Never send a router credential to a provider-supplied external URL.
      const response = await fetch(`/api${download ? contentPath : jobPath}`, { headers, redirect: "error", cache: "no-store" });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error?.message || `Video request failed: HTTP ${response.status}`);
      }
      if (download) {
        setVideoBlob(URL.createObjectURL(await response.blob()));
      } else {
        const data = await response.json();
        setResult({ data, latencyMs: Date.now() - start, connectionId: result.connectionId });
      }
    } catch (error) {
      setError(error.message || "Video request failed");
    } finally {
      setRunning(false);
    }
  }

  // Mask large b64_json strings in JSON view to keep it readable
  const maskB64 = (obj) => {
    if (!obj || typeof obj !== "object") return obj;
    if (Array.isArray(obj)) return obj.map(maskB64);
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === "b64_json" && typeof v === "string" && v.length > 100) {
        out[k] = `<${v.length} chars base64>`;
      } else if (typeof v === "string" && v.length > 100 && /^data:[^,]+,/.test(v)) {
        out[k] = `<${v.length} chars data URI>`;
      } else {
        out[k] = maskB64(v);
      }
    }
    return out;
  };
  const resultJson = result ? JSON.stringify(maskB64(result.data), null, 2) : "";
  // Video preview: xAI/grok shape {video:{url}} or array shape {data:[{url}]}
  const videoUrl = contentPath ? videoBlob : result?.data?.video?.url || result?.data?.data?.[0]?.url;

  return (
    <Card>
      <h2 className="text-lg font-semibold mb-4">Example</h2>
      <div className="flex flex-col gap-2.5">
        {/* Model selector — dropdown if presets exist, else manual input for media kinds */}
        {needsModel && kindModels.length > 0 ? (
          <Row label="Model">
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              {kindModels.map((m) => (
                <option key={m.id} value={m.id}>{m.displayName || m.name || m.id}</option>
              ))}
            </select>
          </Row>
        ) : allowManualModel ? (
          <Row label="Model">
            <input
              value={selectedModel}
              onChange={(e) => setManualModel(e.target.value)}
              placeholder={kind === "systemone" ? "Enter a decision model ID without the prefix" : "Enter model id (provider-specific)"}
              className={`${MEDIA_FIELD_CLASS} font-mono`}
            />
          </Row>
        ) : null}

        {/* Endpoint */}
        <Row label="Endpoint">
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <span className="w-full min-w-0 flex-1 px-3 py-1.5 text-sm font-mono text-text-main bg-sidebar rounded-lg truncate">
              {endpoint}{apiPath}
            </span>
            {tunnelEndpoint && (
              <button
                onClick={() => setUseTunnel((v) => !v)}
                title={useTunnel ? "Using tunnel" : "Using local"}
                className={`flex items-center gap-1 text-xs px-2 py-1.5 rounded-lg border shrink-0 transition-colors ${
                  useTunnel ? "border-brand-500/40 bg-brand-500/10 text-primary" : "border-border text-text-muted hover:text-primary"
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">wifi_tethering</span>
                Tunnel
              </button>
            )}
          </div>
        </Row>

        {picker}

        {/* Connection picker - only show when 2+ connections (or any with email) */}
        {connections.length > 0 && (
          <Row label="Connection">
            <select
              value={pinnedConnectionId}
              onChange={(e) => setPinnedConnectionId(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              <option value="">Auto (by priority)</option>
              {connections.map((c) => {
                const plan = c.providerSpecificData?.chatgptPlanType;
                const label = c.email || c.name || c.id.slice(0, 8);
                return (
                  <option key={c.id} value={c.id}>
                    {label}{plan ? ` [${plan}]` : ""}
                  </option>
                );
              })}
            </select>
          </Row>
        )}

        {/* Input */}
        {parallelSearch ? (
          <fieldset disabled={running} className="flex min-w-0 flex-col gap-2.5">
            <ParallelSearchFields search={search} values={extraValues} update={changeSearch} input={input} setInput={setInput} paid={providerId === "parallel-api"} />
          </fieldset>
        ) : <Row label={exConfig.inputLabel}>
          <div className="relative">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={exConfig.inputPlaceholder}
              className={`${MEDIA_FIELD_CLASS} pr-7`}
            />
            {input && (
              <button
                type="button"
                onClick={() => setInput("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">close</span>
              </button>
            )}
          </div>
        </Row>}

        {/* Question for System One */}
        {kind === "systemone" && (
          <Row label={isFieldsShape ? "Extraction instructions" : "Question"}>
            <div className="relative">
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={isFieldsShape ? "Extract the key request summary." : "Enter evaluation question or criteria"}
                className={`${MEDIA_FIELD_CLASS} pr-7`}
              />
              {question && (
                <button
                  type="button"
                  onClick={() => setQuestion("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-primary transition-colors"
                >
                  <span className="material-symbols-outlined text-[14px]">close</span>
                </button>
              )}
            </div>
          </Row>
        )}

        {/* Reference image (only for edit-capable image models) */}
        {supportsEdit && (
          <Row label="Ref Image (URL)">
            <div className="flex flex-col gap-2">
              <div className="relative">
                <input
                  value={refImage}
                  onChange={(e) => setRefImage(e.target.value)}
                  placeholder={imageEditDefaults.image || "https://example.com/source.png"}
                  className={`${MEDIA_FIELD_CLASS} pr-7`}
                />
                {refImage && (
                  <button
                    type="button"
                    onClick={() => setRefImage("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-primary transition-colors"
                  >
                    <span className="material-symbols-outlined text-[14px]">close</span>
                  </button>
                )}
              </div>
              {refImagePreviewSrc && (
                <img
                  src={refImagePreviewSrc}
                  alt="Reference"
                  className="max-h-40 rounded-lg border border-border object-contain bg-sidebar"
                  onError={(e) => { e.currentTarget.style.display = "none"; }}
                  onLoad={(e) => { e.currentTarget.style.display = "block"; }}
                loading="lazy"
                decoding="async"
                />
              )}
            </div>
          </Row>
        )}

        {supportsMask && (
          <Row label="Mask (URL)">
            <div className="flex flex-col gap-2">
              <div className="relative">
                <input
                  value={maskImage}
                  onChange={(e) => setMaskImage(e.target.value)}
                  placeholder={imageEditDefaults.mask_image || "https://example.com/mask.png"}
                  className={`${MEDIA_FIELD_CLASS} pr-7`}
                />
                {maskImage && (
                  <button
                    type="button"
                    onClick={() => setMaskImage("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-primary transition-colors"
                  >
                    <span className="material-symbols-outlined text-[14px]">close</span>
                  </button>
                )}
              </div>
              {maskImagePreviewSrc && (
                <img
                  src={maskImagePreviewSrc}
                  alt="Mask"
                  className="max-h-40 rounded-lg border border-border object-contain bg-sidebar"
                  onError={(e) => { e.currentTarget.style.display = "none"; }}
                  onLoad={(e) => { e.currentTarget.style.display = "block"; }}
                loading="lazy"
                decoding="async"
                />
              )}
            </div>
          </Row>
        )}

        {/* Extra fields — for kinds without model concept (webSearch/webFetch), show all; otherwise filter by model.params */}
        {supportedFields.map((f) => (
          <Row key={f.key} label={f.label}>
            {f.type === "select" ? (
              <select
                value={extraBodyFromFields[f.key] ?? ""}
                onChange={(e) => setExtraValues((s) => ({ ...s, [f.key]: e.target.value }))}
                className={MEDIA_FIELD_CLASS}
              >
                {(f.options || []).map((opt) => (
                  <option key={opt} value={opt}>{opt === "" ? "(default)" : opt}</option>
                ))}
              </select>
            ) : f.type === "text" ? (
              <input
                type="text"
                value={extraValues[f.key] ?? ""}
                placeholder={f.placeholder}
                onChange={(e) => setExtraValues((s) => ({ ...s, [f.key]: e.target.value }))}
                className={MEDIA_FIELD_CLASS}
              />
            ) : f.type === "image" ? (
              <div className="flex gap-2 items-center">
                <input
                  type="text"
                  value={extraValues[f.key] ?? ""}
                  placeholder="https://… or click Upload"
                  onChange={(e) => setExtraValues((s) => ({ ...s, [f.key]: e.target.value }))}
                  className={`${MEDIA_FIELD_CLASS} flex-1`}
                />
                <label className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 text-sm border border-border rounded-lg bg-background hover:bg-accent cursor-pointer transition-colors">
                  <span className="material-symbols-outlined text-[16px]">upload</span>
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const reader = new FileReader();
                      reader.onload = () => setExtraValues((s) => ({ ...s, [f.key]: String(reader.result || "") }));
                      reader.readAsDataURL(file);
                    }}
                  />
                </label>
              </div>
            ) : f.type === "boolean" ? (
              <div className="inline-flex items-center gap-2 text-sm text-text-main">
                <input
                  type="checkbox"
                  checked={extraValues[f.key] === true}
                  onChange={(e) => setExtraValues((s) => ({ ...s, [f.key]: e.target.checked }))}
                  className="size-4 accent-primary"
                />
                {extraValues[f.key] ? "Enabled" : "Disabled"}
              </div>
            ) : (
              <input
                type="number"
                value={extraValues[f.key] ?? ""}
                min={f.min}
                max={f.max}
                onChange={(e) => setExtraValues((s) => ({ ...s, [f.key]: e.target.value === "" ? "" : Number(e.target.value) }))}
                className={MEDIA_FIELD_CLASS}
              />
            )}
          </Row>
        ))}

        {/* Output Format toggle (image only) — last */}
        {kind === "image" && (
          <Row label="Output Format">
            <select
              value={imageOutputFormat}
              onChange={(e) => setImageOutputFormat(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              <option value="json">JSON (Base64)</option>
              <option value="binary">Binary File</option>
            </select>
          </Row>
        )}

        {asyncVideo && <p className="text-xs text-amber-700 dark:text-amber-400">
          Each submission creates a paid video job. Use the same 9Router API key to submit and check its status.
        </p>}
        {/* Curl + Run */}
        <div className="mt-1">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">Request</span>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
              <button
                disabled={!!parallelRequest?.error}
                onClick={() => copyCurl(curlSnippet)}
                className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">{copiedCurl ? "check" : "content_copy"}</span>
                {copiedCurl ? "Copied" : "Copy"}
              </button>
              <Button size="sm" icon="play_arrow" onClick={handleRun} loading={running} disabled={!canRun || (asyncVideo && (!apiKey || canPoll))} className="w-full sm:w-auto">
                {asyncVideo ? "Submit video" : running ? "Running..." : "Run"}
              </Button>
            </div>
          </div>
          {parallelRequest?.error ? <p role="alert" className="text-sm text-red-500">{parallelRequest.error}</p> : (
            <pre className="lg-inset rounded-xl px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all">{preview(curlSnippet)}</pre>
          )}
        </div>

        {/* Streaming progress */}
        {(running || progress) && useStreaming && (
          <div className="flex flex-col gap-2 px-3 py-2 rounded-lg bg-sidebar border border-border sm:flex-row sm:items-center sm:gap-3">
            <span className="material-symbols-outlined text-[16px] text-primary" style={running ? { animation: "spin 1s linear infinite" } : undefined}>
              {running ? "progress_activity" : "check_circle"}
            </span>
            <span className="text-xs text-text-muted">
              {progress?.stage || "starting"}
              {!running && progress?.bytesReceived ? ` · ${(progress.bytesReceived / 1024).toFixed(1)} KB` : ""}
            </span>
          </div>
        )}

        {/* Partial image preview (codex stream) */}
        {partialImage?.b64_json && !result && (
          <div>
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">Partial preview</span>
            <img
              src={`data:image/png;base64,${partialImage.b64_json}`}
              alt="Partial"
              className="max-w-full rounded-lg border border-border mt-1.5 opacity-80"
            loading="lazy"
            decoding="async"
            />
          </div>
        )}

        {/* Error */}
        {error && <p className="text-xs text-red-500 break-words">{error}</p>}

        {/* Response */}
        <div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">
              Response {result && <span className="font-normal normal-case">&#9889; {result.latencyMs}ms</span>}
            </span>
            {result && (
              <button
                onClick={() => copyRes(resultJson)}
                className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">{copiedRes ? "check" : "content_copy"}</span>
                {copiedRes ? "Copied" : "Copy"}
              </button>
            )}
          </div>
          {parallelSearch && result && (
            <ParallelSearchPreview data={result.data} onSelect={changeSearch} query={input} paid={providerId === "parallel-api"} />
          )}
          {jobPath && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-text-muted" role="status">
              <span>Job: {status}{typeof result.data.progress === "number" && ` · ${result.data.progress}%`}</span>
              {canPoll && <Button size="sm" variant="secondary" disabled={!apiKey || running} onClick={() => checkVideo(false)}>Check status</Button>}
              {contentPath && !videoBlob && <Button size="sm" variant="secondary" disabled={!apiKey || running} onClick={() => checkVideo(true)}>Load video</Button>}
            </div>
          )}
          {kind === "image" && (binaryImageUrl || result?.data?.data?.[0]) && (
            <div className="mb-2">
              <div className="flex items-center justify-end mb-1.5">
                <a
                  href={binaryImageUrl || (result?.data?.data?.[0]?.b64_json ? `data:image/png;base64,${result.data.data[0].b64_json}` : result?.data?.data?.[0]?.url || "")}
                  download="image.png"
                  className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-primary transition-colors"
                >
                  <span className="material-symbols-outlined text-[14px]">download</span>
                  Download
                </a>
              </div>
              <img
                src={binaryImageUrl || (result?.data?.data?.[0]?.b64_json ? `data:image/png;base64,${result.data.data[0].b64_json}` : result?.data?.data?.[0]?.url)}
                alt="Generated"
                className="max-w-full rounded-lg border border-border"
              loading="lazy"
              decoding="async"
              />
            </div>
          )}
          {kind === "video" && videoUrl && (
            <div className="mb-2">
              <div className="flex items-center justify-end mb-1.5">
                <a
                  href={videoUrl}
                  download="video.mp4"
                  className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-primary transition-colors"
                >
                  <span className="material-symbols-outlined text-[14px]">download</span>
                  Download
                </a>
              </div>
              <video
                controls
                src={videoUrl}
                className="max-w-full rounded-lg border border-border"
              />
            </div>
          )}
          <pre className={`bg-sidebar rounded-lg px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all opacity-70 ${parallelSearch ? "max-h-80 overflow-y-auto" : ""}`}>
            {result ? resultJson : parallelSearch ? "Run the request to preview the response JSON." : asyncVideo ? "The server will return a request_id and job status." : exConfig.defaultResponse}
          </pre>
        </div>
      </div>
    </Card>
  );
}
