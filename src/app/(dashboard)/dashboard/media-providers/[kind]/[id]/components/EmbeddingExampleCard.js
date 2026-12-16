"use client";

import { useState, useEffect } from "react";
import { Button, Card } from "@/shared/components";
import { getProviderAlias, isCustomEmbeddingProvider } from "@/shared/constants/providers";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useCurlExample } from "@/shared/components/DemoKeySelect";
import { INPUT_TYPE_VALUES, DEFAULT_INPUT_TYPE } from "open-sse/config/embeddingParams.js";
import { Row, MEDIA_FIELD_CLASS } from "./exampleShared";

const DEFAULT_RESPONSE_EXAMPLE = `{
  "object": "list",
  "data": [{
    "object": "embedding",
    "index": 0,
    "embedding": [0.002301, -0.019212, 0.004815, -0.031249, ...]
  }],
  "model": "...",
  "usage": { "prompt_tokens": 9, "total_tokens": 9 }
}`;

export function EmbeddingExampleCard({ providerId, customAlias, catalogModels, customModels = [] }) {
  const inferenceNet = providerId === "inference-net";
  const isCustom = isCustomEmbeddingProvider(providerId);
  const providerAlias = isCustom ? (customAlias || providerId) : getProviderAlias(providerId);
  const embeddingModels = isCustom ? [] : (catalogModels ?? getModelsByProviderId(providerId)).filter((m) => m.kinds?.includes("embedding") || getModelKind(m) === "embedding");
  if (inferenceNet) {
    for (const model of customModels) {
      if (!embeddingModels.some(m => m.id === model.id)) embeddingModels.push(model);
    }
  }
  const [modelChoice, setSelectedModel] = useState("");
  const selectedModelObj = embeddingModels.find((m) => m.id === modelChoice) || embeddingModels[0];
  const selectedModel = selectedModelObj?.id ?? modelChoice;
  // Models that declare extra params (e.g. NVIDIA's asymmetric embedding models
  // require `input_type`) — the row only shows for those.
  const allowedParams = Array.isArray(selectedModelObj?.params) ? selectedModelObj.params : [];
  const [input, setInput] = useState("The quick brown fox jumps over the lazy dog");
  const [inputMode, setInputMode] = useState("text");
  const [imageUrl, setImageUrl] = useState("");
  const [encoding, setEncoding] = useState("float");
  const [dimensions, setDimensions] = useState("");
  const [inputType, setInputType] = useState(DEFAULT_INPUT_TYPE);
  const { apiKey, curlKey, picker, preview } = useCurlExample({ allowOverride: true });
  const [useTunnel, setUseTunnel] = useState(false);
  const [localEndpoint, setLocalEndpoint] = useState("");
  const [tunnelEndpoint, setTunnelEndpoint] = useState("");
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const { copied: copiedCurl, copy: copyCurl } = useCopyToClipboard();
  const { copied: copiedRes, copy: copyRes } = useCopyToClipboard();

  useEffect(() => {
    setLocalEndpoint(window.location.origin);
    fetch("/api/tunnel/status")
      .then((r) => r.json())
      .then((d) => { if (d.publicUrl) setTunnelEndpoint(d.publicUrl); })
      .catch(() => {});
  }, []);

  const endpoint = useTunnel ? tunnelEndpoint : localEndpoint;
  const modelFull = selectedModel.trim() ? `${providerAlias}/${selectedModel.trim()}` : "";
  const image = inputMode === "image";
  const value = image ? imageUrl.trim() : input.trim();
  const invalidDimensions = dimensions && (!Number.isSafeInteger(Number(dimensions)) || Number(dimensions) < 1);
  const canRun = value && modelFull && !invalidDimensions;

  // Build request body — include dimensions only if user provided a positive number
  const buildBody = () => {
    const body = { model: modelFull, input: image ? [
      { role: "user", content: [{ type: "image_url", image_url: { url: value } }] },
    ] : value };
    if (inferenceNet) body.encoding_format = encoding;
    if (dimensions && !invalidDimensions) body.dimensions = Number(dimensions);
    if (allowedParams.includes("input_type")) body.input_type = inputType;
    return body;
  };

  const curlSnippet = `curl -X POST ${endpoint}/v1/embeddings \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${curlKey}" \\
  -d '${JSON.stringify(buildBody()).replaceAll("'", "'\\''")}'`;

  const handleRun = async () => {
    if (!canRun) return;
    setRunning(true);
    setError("");
    setResult(null);
    const start = Date.now();
    try {
      const headers = { "Content-Type": "application/json" };
      if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
      const res = await fetch("/api/v1/embeddings", {
        method: "POST",
        headers,
        body: JSON.stringify(buildBody()),
      });
      const latencyMs = Date.now() - start;
      const data = await res.json();
      if (!res.ok) { setError(data?.error?.message || data?.error || `HTTP ${res.status}`); return; }
      setResult({ data, latencyMs });
    } catch (e) {
      setError(e.message || "Network error");
    } finally {
      setRunning(false);
    }
  };

  // Compact embedding array: first 4 values + count
  const formatResultJson = (data) => {
    if (!data) return DEFAULT_RESPONSE_EXAMPLE;
    const clone = JSON.parse(JSON.stringify(data));
    (clone.data || []).forEach((item) => {
      if (Array.isArray(item.embedding) && item.embedding.length > 4) {
        item.embedding = [...item.embedding.slice(0, 4).map((v) => parseFloat(v.toFixed(6))), `... (${item.embedding.length} dims)`];
      }
    });
    return JSON.stringify(clone, null, 2);
  };

  const resultJson = result ? JSON.stringify(result.data, null, 2) : "";

  return (
    <Card>
      <h2 className="text-lg font-semibold mb-4">Example</h2>

      <div className="flex flex-col gap-2.5">
        {/* Model — text input for custom node, dropdown otherwise */}
        <Row label="Model">
          {embeddingModels.length === 0 ? (
            <input
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              placeholder={inferenceNet ? "Enter your team's embedding model ID without the prefix" : "e.g. voyage-3, embed-english-v3.0, text-embedding-3-small"}
              className={`${MEDIA_FIELD_CLASS} font-mono`}
            />
          ) : (
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              {embeddingModels.map((m) => (
                <option key={m.id} value={m.id}>{m.displayName || m.name || m.id}</option>
              ))}
            </select>
          )}
        </Row>

        {/* Endpoint */}
        <Row label="Endpoint">
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <input
              value={endpoint}
              onChange={(e) => useTunnel ? setTunnelEndpoint(e.target.value) : setLocalEndpoint(e.target.value)}
              className={`${MEDIA_FIELD_CLASS} flex-1 font-mono`}
              placeholder="http://localhost:3000"
            />
            {/* Tunnel toggle — only show if tunnel URL is available */}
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

        {inferenceNet && (
          <>
            <Row label="Input format">
              <select className={MEDIA_FIELD_CLASS} value={inputMode} onChange={e => setInputMode(e.target.value)}>
                <option value="text">Text</option>
                <option value="image">Image URL (image models only)</option>
              </select>
            </Row>
            <Row label="Encoding">
              <select className={MEDIA_FIELD_CLASS} value={encoding} onChange={e => setEncoding(e.target.value)}>
                <option value="float">Float array</option>
                <option value="base64">Base64</option>
              </select>
            </Row>
          </>
        )}

        {/* Input */}
        <Row label="Input">
          <div className="relative">
            <input
              value={image ? imageUrl : input}
              placeholder={image ? "Public HTTPS image URL or base64 data URI" : "Text to embed"}
              onChange={(e) => (image ? setImageUrl : setInput)(e.target.value)}
              className={`${MEDIA_FIELD_CLASS} pr-7`}
            />
            {value && (
              <button
                type="button"
                onClick={() => (image ? setImageUrl : setInput)("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">close</span>
              </button>
            )}
          </div>
        </Row>

        {/* Input type — only for models that declare it (asymmetric embedding models) */}
        {allowedParams.includes("input_type") && (
          <Row label="Input Type">
            <select
              value={inputType}
              onChange={(e) => setInputType(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              {INPUT_TYPE_VALUES.map((v) => (
                <option key={v} value={v}>{v}</option>
              ))}
            </select>
          </Row>
        )}

        {/* Dimensions (optional) — truncate embedding vector length */}
        <Row label="Dimensions">
          <input
            type="number"
            min="1"
            value={dimensions}
            onChange={(e) => setDimensions(e.target.value)}
            placeholder="optional, e.g. 512, 1024 (leave empty for default)"
            className={MEDIA_FIELD_CLASS}
          />
        </Row>
        {invalidDimensions && <p className="text-xs text-red-500">Dimensions must be a positive integer.</p>}

        {/* Curl + Run */}
        <div className="mt-1">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">Request</span>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
              <button
                onClick={() => copyCurl(curlSnippet)}
                className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">{copiedCurl ? "check" : "content_copy"}</span>
                {copiedCurl ? "Copied" : "Copy"}
              </button>
              <Button size="sm" icon="play_arrow" onClick={handleRun} loading={running} disabled={!canRun} className="w-full sm:w-auto">
                {running ? "Running..." : "Run"}
              </Button>
            </div>
          </div>
          <pre className="lg-inset rounded-xl px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all">{preview(curlSnippet)}</pre>
        </div>

        {/* Error */}
        {error && <p className="text-xs text-red-500 break-words">{error}</p>}

        {/* Response — default example or real result */}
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
          <pre className="lg-inset rounded-xl px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all opacity-70">
            {formatResultJson(result?.data)}
          </pre>
        </div>
      </div>
    </Card>
  );
}
