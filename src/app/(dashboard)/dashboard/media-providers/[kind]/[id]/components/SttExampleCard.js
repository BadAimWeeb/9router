"use client";

import { useState, useEffect } from "react";
import { Button, Card } from "@/shared/components";
import { getProviderAlias } from "@/shared/constants/providers";
import { getModelKind, getModelsByProviderId } from "@/shared/constants/models";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useCurlExample } from "@/shared/components/DemoKeySelect";
import { Row, MEDIA_FIELD_CLASS } from "./exampleShared";

export function SttExampleCard({ providerId, catalogModels }) {
  const providerAlias = getProviderAlias(providerId);
  const builtinSttModels = (catalogModels ?? getModelsByProviderId(providerId)).filter((m) => m.kinds?.includes("stt") || getModelKind(m) === "stt");
  const [customSttModels, setCustomSttModels] = useState([]);
  const sttModels = [...builtinSttModels, ...customSttModels.filter((m) => !builtinSttModels.some((builtIn) => builtIn.id === m.id))];
  const [modelChoice, setSelectedModel] = useState("");
  const selectedModelObj = sttModels.find((m) => m.id === modelChoice) || sttModels[0];
  const selectedModel = selectedModelObj?.id ?? modelChoice;
  const allowedParams = Array.isArray(selectedModelObj?.params) ? selectedModelObj.params : providerId === "openrouter" ? ["language", "prompt", "response_format"] : [];
  const responseFormats = selectedModelObj?.responseFormats || (providerId === "openrouter" ? ["json", "text"] : providerId === "xai" ? ["json", "text", "verbose_json"] : ["json", "text", "srt", "verbose_json", "vtt"]);

  const [audioFile, setAudioFile] = useState(null);
  const [language, setLanguage] = useState("");
  const [prompt, setPrompt] = useState("");
  const [responseFormatChoice, setResponseFormat] = useState("json");
  const responseFormat = responseFormats.includes(responseFormatChoice) ? responseFormatChoice : responseFormats[0];
  const [temperature, setTemperature] = useState("");
  const [granularity, setGranularity] = useState("");
  const [tagAudioEvents, setTagAudioEvents] = useState(false);
  const [diarize, setDiarize] = useState(false);
  const [numSpeakers, setNumSpeakers] = useState("");
  const { apiKey, curlKey, picker, preview } = useCurlExample();
  const [useTunnel, setUseTunnel] = useState(false);
  const [localEndpoint, setLocalEndpoint] = useState("");
  const [tunnelEndpoint, setTunnelEndpoint] = useState("");
  const [result, setResult] = useState(null);
  const [latency, setLatency] = useState(null);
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
    const loadCustom = () => {
      fetch("/api/models/custom", { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => {
          const list = (d.models || []).filter((m) => getModelKind(m) === "stt" && m.providerAlias === providerAlias);
          setCustomSttModels(list);
        })
        .catch(() => {});
    };
    loadCustom();
    window.addEventListener("focus", loadCustom);
    window.addEventListener("customModelChanged", loadCustom);
    return () => {
      window.removeEventListener("focus", loadCustom);
      window.removeEventListener("customModelChanged", loadCustom);
    };
  }, [providerAlias]);

  const endpoint = useTunnel ? tunnelEndpoint : localEndpoint;
  const modelFull = selectedModel ? `${providerAlias}/${selectedModel}` : "";

  const timestampKey = allowedParams.includes("timestamps_granularity") ? "timestamps_granularity" : allowedParams.includes("timestamp_granularities") ? "timestamp_granularities[]" : null;
  const timestampOptions = timestampKey === "timestamps_granularity" ? ["word", "character", "none"] : providerId === "xai" ? ["word"] : ["word", "segment"];
  const showTimestamps = timestampKey && (timestampKey === "timestamps_granularity" || providerId === "xai" || responseFormat === "verbose_json");
  const fields = [["model", modelFull]];
  for (const [name, value] of [["language", language], ["response_format", responseFormat], ["temperature", temperature], ["prompt", prompt], ["tag_audio_events", tagAudioEvents ? "true" : ""], ["diarize", diarize ? "true" : ""], ["num_speakers", diarize ? "" : numSpeakers]]) {
    if (allowedParams.includes(name) && value) fields.push([name, value]);
  }
  if (showTimestamps && timestampOptions.includes(granularity)) fields.push([timestampKey, granularity]);
  const curlSnippet = [
    `curl -X POST ${endpoint}/v1/audio/transcriptions`,
    `-H "Authorization: Bearer ${curlKey}"`,
    ...fields.map(([name, value]) => `-F "${name}=${value}"`),
    `-F "file=@${audioFile?.name || "audio.mp3"}"`,
  ].join(" \\\n  ");

  const handleRun = async () => {
    if (!audioFile || !modelFull) return;
    setRunning(true);
    setError("");
    setResult(null);
    const start = Date.now();
    try {
      const fd = new FormData();
      for (const [name, value] of fields) fd.append(name, value);
      fd.append("file", audioFile);

      const headers = {};
      if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
      const res = await fetch("/api/v1/audio/transcriptions", { method: "POST", headers, body: fd });
      setLatency(Date.now() - start);
      const ct = res.headers.get("content-type") || "";
      const data = ct.includes("application/json") ? await res.json() : await res.text();
      if (!res.ok) {
        setError(data?.error?.message || data?.error || data || `HTTP ${res.status}`);
        return;
      }
      setResult(data);
    } catch (e) {
      setError(e.message || "Network error");
    } finally {
      setRunning(false);
    }
  };

  const pendingId = providerId === "nanogpt-payg" && result?.status === "pending" && result.run_id;
  const checkStatus = async () => {
    setRunning(true);
    setError("");
    const start = Date.now();
    try {
      const res = await fetch(`/api/v1/audio/transcriptions/${encodeURIComponent(pendingId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` }, redirect: "error", cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);
      setLatency(Date.now() - start);
      setResult(data);
    } catch (error) {
      setError(error.message);
    } finally {
      setRunning(false);
    }
  };

  const resultStr = typeof result === "string" ? result : (result ? JSON.stringify(result, null, 2) : `{\n  "text": "Hello world..."\n}`);

  return (
    <Card>
      <h2 className="text-lg font-semibold mb-4">Example</h2>
      <div className="flex flex-col gap-2.5">
        {/* Model */}
        {sttModels.length > 0 ? (
          <Row label="Model">
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              {sttModels.map((m) => (
                <option key={m.id} value={m.id}>{m.name || m.id}</option>
              ))}
            </select>
          </Row>
        ) : (
          <Row label="Model">
            <input
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              placeholder="Enter model id"
              className={`${MEDIA_FIELD_CLASS} font-mono`}
            />
          </Row>
        )}

        {/* Endpoint */}
        <Row label="Endpoint">
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <span className="w-full min-w-0 flex-1 px-3 py-1.5 text-sm font-mono text-text-main bg-sidebar rounded-lg truncate">
              {endpoint}/v1/audio/transcriptions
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

        {/* Audio file */}
        <Row label="Audio File">
          <div className="flex flex-col gap-2">
            <input
              type="file"
              accept="audio/*,video/mp4,.m4a,.mp3,.wav,.ogg,.flac,.webm,.opus"
              onChange={(e) => setAudioFile(e.target.files?.[0] || null)}
              className="w-full text-xs text-text-muted file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border file:border-border file:bg-background file:text-text-main hover:file:bg-sidebar file:cursor-pointer"
            />
            {audioFile && (
              <span className="text-xs text-text-muted font-mono">
                {audioFile.name} · {(audioFile.size / 1024).toFixed(1)} KB
              </span>
            )}
          </div>
        </Row>

        {/* Language (if model supports) */}
        {allowedParams.includes("language") && (
          <Row label="Language">
            <input
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              placeholder="e.g. en, vi, ja (auto-detect if empty)"
              className={`${MEDIA_FIELD_CLASS} font-mono`}
            />
          </Row>
        )}

        {/* Prompt (if model supports) */}
        {allowedParams.includes("prompt") && (
          <Row label="Prompt">
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="optional context to improve accuracy"
              className={MEDIA_FIELD_CLASS}
            />
          </Row>
        )}

        {/* Temperature (if model supports) */}
        {allowedParams.includes("temperature") && (
          <Row label="Temperature">
            <input
              type="number"
              step="0.1"
              min="0"
              max="1"
              value={temperature}
              onChange={(e) => setTemperature(e.target.value)}
              placeholder="0 - 1 (default 0)"
              className={MEDIA_FIELD_CLASS}
            />
          </Row>
        )}

        {/* Response format (if model supports) */}
        {allowedParams.includes("response_format") && (
          <Row label="Response Format">
            <select
              value={responseFormat}
              onChange={(e) => setResponseFormat(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              {responseFormats.map((format) => <option key={format} value={format}>{format}</option>)}
            </select>
          </Row>
        )}

        {showTimestamps && (
          <Row label="Timestamps">
            <select value={timestampOptions.includes(granularity) ? granularity : ""} onChange={(e) => setGranularity(e.target.value)} className={MEDIA_FIELD_CLASS}>
              <option value="">provider default</option>
              {timestampOptions.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </Row>
        )}

        {allowedParams.includes("tag_audio_events") && (
          <Row label="Tag audio events">
            <label className="flex items-center gap-2 text-sm text-text-muted">
              <input
                type="checkbox"
                checked={tagAudioEvents}
                onChange={(e) => setTagAudioEvents(e.target.checked)}
                className="accent-primary"
              />
              Label non-speech sounds as [laughter], [applause], ...
            </label>
          </Row>
        )}

        {allowedParams.includes("diarize") && (
          <Row label="Speaker labels">
            <label className="flex items-center gap-2 text-sm text-text-muted">
              <input
                type="checkbox"
                checked={diarize}
                onChange={(e) => setDiarize(e.target.checked)}
                className="accent-primary"
              />
              Detect speakers automatically (overrides speaker count)
            </label>
          </Row>
        )}

        {allowedParams.includes("num_speakers") && (
          <Row label="Speaker count">
            <input
              type="number"
              step="1"
              min="1"
              max="32"
              value={numSpeakers}
              onChange={(e) => setNumSpeakers(e.target.value)}
              disabled={diarize}
              placeholder="auto-detect"
              className={MEDIA_FIELD_CLASS}
            />
          </Row>
        )}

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
              {pendingId && <Button size="sm" onClick={checkStatus} loading={running} disabled={!apiKey}>Check status</Button>}
              <Button size="sm" icon="play_arrow" onClick={handleRun} loading={running} disabled={!audioFile || !modelFull || !!pendingId || (providerId === "nanogpt-payg" && !apiKey)} className="w-full sm:w-auto">
                {running ? "Transcribing..." : "Run"}
              </Button>
            </div>
          </div>
          <pre className="lg-inset rounded-xl px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all">{preview(curlSnippet)}</pre>
        </div>

        {error && <p className="text-xs text-red-500 break-words">{error}</p>}

        {/* Response */}
        <div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">
              Response {result && latency && <span className="font-normal normal-case">&#9889; {latency}ms</span>}
            </span>
            {result && (
              <button
                onClick={() => copyRes(resultStr)}
                className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">{copiedRes ? "check" : "content_copy"}</span>
                {copiedRes ? "Copied" : "Copy"}
              </button>
            )}
          </div>
          <pre className="bg-sidebar rounded-lg px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all opacity-70">
            {resultStr}
          </pre>
        </div>
      </div>
    </Card>
  );
}
