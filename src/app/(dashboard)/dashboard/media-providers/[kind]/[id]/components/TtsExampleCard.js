"use client";

import { useState, useEffect } from "react";
import { Button, Card, Modal } from "@/shared/components";
import { AI_PROVIDERS, getProviderAlias } from "@/shared/constants/providers";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useCurlExample } from "@/shared/components/DemoKeySelect";
import { TTS_PROVIDER_CONFIG } from "@/shared/constants/ttsProviders";
import { translate } from "@/i18n/runtime";
import { getTtsVoicesForModel } from "open-sse/config/ttsModels.js";
import { GOOGLE_TTS_LANGUAGES } from "open-sse/config/googleTtsLanguages.js";
import { Row, MEDIA_FIELD_CLASS } from "./exampleShared";

const DEFAULT_TTS_RESPONSE_EXAMPLE = `// Audio will appear here after running.
// Example JSON response (response_format=json):
{
  "format": "mp3",
  "audio": "//NExAANaAIIAUAAANNNNNNNN..." // base64 encoded MP3
}`;

export function TtsExampleCard({ providerId, catalogModels }) {
  const providerAlias = getProviderAlias(providerId);
  const providerModels = catalogModels ?? getModelsByProviderId(providerId);
  const config = TTS_PROVIDER_CONFIG[providerId] || TTS_PROVIDER_CONFIG["edge-tts"];
  const providerFormats = config.formatOptions || [
    { value: "mp3", label: "MP3 (Binary)" },
    { value: "wav", label: "WAV (Binary)" },
    { value: "json", label: "JSON (Base64)" },
  ];

  // Voice state
  const [selectedVoice, setSelectedVoice]     = useState(config.defaultVoiceId || "");
  const [selectedVoiceName, setSelectedVoiceName] = useState("");
  const [customModels, setCustomModels] = useState([]);
  const [voiceId, setVoiceId]               = useState(config.defaultVoiceId || ""); // editable voice id (elevenlabs/config providers)
  // Voices shown below Voice row after language selected
  const [countryVoices, setCountryVoices]     = useState([]);
  const [selectedLang, setSelectedLang]       = useState("");
  const [modelChoice, setSelectedModel] = useState(() => config.defaultModel || "");

  // Live model list (providers with config.modelsEndpoint); null → static list below
  const [liveModels, setLiveModels] = useState(null);
  useEffect(() => {
    if (!config.modelsEndpoint) return;
    let cancelled = false;
    fetch(config.modelsEndpoint)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.source === "live" && d.models?.length) setLiveModels(d.models); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [providerId, config.modelsEndpoint]);
  const typedModels = providerModels.filter((m) => m.kinds?.includes("tts") || getModelKind(m) === "tts");
  const configuredModels = AI_PROVIDERS[providerId]?.ttsConfig?.models;
  const builtInModels = liveModels || (typedModels.length ? typedModels : (configuredModels?.length ? configuredModels : getModelsByProviderId(config.modelKey)));
  const models = [...builtInModels, ...customModels.filter((m) => !builtInModels.some((builtIn) => builtIn.id === m.id))];
  const selectedModel = providerId === "selfhosted-tts" || models.some((m) => m.id === modelChoice) ? modelChoice : models[0]?.id || modelChoice;
  const modelFormats = configuredModels?.find((m) => m.id === selectedModel)?.responseFormats;
  const formatOptions = modelFormats
    ? providerFormats.filter(({ value }) => value === "json" || modelFormats.includes(value))
    : providerFormats;

  // Form state
  const [input, setInput]               = useState("Hello, this is a text to speech test.");
  const [style, setStyle]               = useState(""); // style/voice instructions (e.g. MiMo voicedesign)
  const { apiKey, curlKey, picker, preview } = useCurlExample();
  const [useTunnel, setUseTunnel]       = useState(false);
  const [localEndpoint, setLocalEndpoint]   = useState("");
  const [tunnelEndpoint, setTunnelEndpoint] = useState("");
  const [formatChoice, setResponseFormat] = useState(() => config.defaultFormat || config.formatOptions?.[0]?.value || "mp3");
  const responseFormat = formatOptions.some(({ value }) => value === formatChoice) ? formatChoice : formatOptions[0].value;
  const [audioUrl, setAudioUrl]         = useState("");
  const [audioFormat, setAudioFormat] = useState("");
  const [jsonResponse, setJsonResponse] = useState(null); // Store JSON response
  const [running, setRunning]           = useState(false);
  const [error, setError]               = useState("");
  const [latency, setLatency]           = useState(null);
  const { copied: copiedCurl, copy: copyCurl } = useCopyToClipboard();

  // Country picker modal state
  const [modalOpen, setModalOpen]           = useState(false);
  const [languages, setLanguages]           = useState([]);
  const [modalLoading, setModalLoading]     = useState(false);
  const [modalSearch, setModalSearch]       = useState("");
  const [modalError, setModalError]         = useState("");
  const [byLang, setByLang]                 = useState({});
  // Language hint (e.g. Gemini/MiMo): guides the spoken language without affecting voice selection
  const [languageHint, setLanguageHint]     = useState("");
  // Number of stored provider connections (shown when no dashboard API key)
  const [connectionCount, setConnectionCount] = useState(0);

  useEffect(() => {
    const load = () => fetch("/api/models/custom", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => setCustomModels((d.models || []).filter((m) => m.providerAlias === providerAlias && getModelKind(m) === "tts")))
      .catch(() => {});
    load();
    window.addEventListener("customModelChanged", load);
    return () => window.removeEventListener("customModelChanged", load);
  }, [providerId, providerAlias]);

  useEffect(() => {
    setLocalEndpoint(window.location.origin);
    fetch("/api/providers", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => { setConnectionCount((d.connections || []).filter((c) => c.provider === providerId && c.isActive !== false).length); })
      .catch(() => {});
    fetch("/api/tunnel/status")
      .then((r) => r.json())
      .then((d) => { if (d.publicUrl) setTunnelEndpoint(d.publicUrl); })
      .catch(() => {});

    // Per-model voices are initialized below after resolving the model catalog.
    if (config.voiceSource === "hardcoded" && !config.voicesPerModel) {
      const voices = getModelsByProviderId(config.voiceKey || providerId).filter((m) => getModelKind(m) === "tts");
      if (voices.length) {
        if (config.hasBrowseButton) {
          // Google TTS: pre-select "en" (English) as default, show as single voice chip
          const defaultVoice = voices.find((v) => v.id === "en") || voices[0];
          setSelectedLang(defaultVoice.id);
          setSelectedVoice(defaultVoice.id);
          setSelectedVoiceName(defaultVoice.name);
          setCountryVoices([{ id: defaultVoice.id, name: defaultVoice.name }]);
        } else {
          // OpenAI/OpenRouter: set voice chips directly (no language picker)
          setCountryVoices(voices);
          setSelectedVoice(voices[0].id);
          setSelectedVoiceName(voices[0].name || voices[0].id);
          if (config.hasVoiceIdInput) setVoiceId(voices[0].id);
        }
      }
    }
    // api-language (edge-tts, local-device, elevenlabs): NO default load, wait for user to pick language
    // config (nvidia, hyperbolic, deepgram, huggingface, cartesia, playht, coqui, tortoise, inworld, qwen):
    // use ttsConfig.models for model selector; voice is empty by default (backend uses provider default)
  }, [providerId]);

  const catalogVoices = config.voiceSource === "catalog" ? providerModels.find((row) => row.id === selectedModel)?.voices : null;
  // Update voices when model changes (voicesPerModel providers).
  useEffect(() => {
    if (!config.voicesPerModel || !selectedModel) return;
    const voices = config.voiceSource === "catalog" ? (catalogVoices || []).map(id => ({ id, name: id }))
      : getTtsVoicesForModel(providerId, selectedModel) || [];
    setCountryVoices(voices);
    const defaultVoice = voices[0]?.id || config.defaultVoiceId || "";
    setSelectedVoice(defaultVoice);
    setSelectedVoiceName(voices[0]?.name || defaultVoice);
    if (config.hasVoiceIdInput) setVoiceId(defaultVoice);
  }, [catalogVoices, config, providerId, selectedModel]);

  useEffect(() => () => {
    if (audioUrl?.startsWith("blob:")) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  // Open modal — load language list
  const openModal = async () => {
    setModalOpen(true);
    setModalSearch("");
    setModalError("");
    if (languages.length) return; // already loaded
    setModalLoading(true);
    try {
      if (config.voiceSource === "hardcoded") {
        // Build languages/byLang from static providerModels data
        const voiceKey = config.voiceKey || providerId;
        const voices = getModelsByProviderId(voiceKey).filter((m) => getModelKind(m) === "tts");
        const byLangMap = {};
        for (const v of voices) {
          if (!byLangMap[v.id]) byLangMap[v.id] = { code: v.id, name: v.name, voices: [{ id: v.id, name: v.name }] };
        }
        setByLang(byLangMap);
        setLanguages(Object.values(byLangMap).sort((a, b) => a.name.localeCompare(b.name)));
      } else {
        // Use provider-specific apiEndpoint if available, else default to edge-tts voices API
        const url = config.apiEndpoint
          ? config.apiEndpoint
          : `/api/media-providers/tts/voices?provider=${providerId === "local-device" ? "local-device" : "edge-tts"}`;
        const r = await fetch(url);
        const d = await r.json();
        if (d.error) { setModalError(d.error); return; }
        setLanguages(d.languages || []);
        setByLang(d.byLang || {});
      }
    } catch (e) {
      setModalError(e.message);
    } finally {
      setModalLoading(false);
    }
  };

  // Click language → close modal → show voices below
  const handlePickLanguage = (lang) => {
    setModalOpen(false);
    setSelectedLang(lang.code);
    const voices = byLang[lang.code]?.voices || [];
    setCountryVoices(voices);
    // Auto-select first voice
    if (voices.length) {
      setSelectedVoice(voices[0].id);
      setSelectedVoiceName(voices[0].name);
      if (config.hasVoiceIdInput) setVoiceId(voices[0].id);
    }
  };

  const filteredLanguages = modalSearch
    ? languages.filter((c) =>
        c.name.toLowerCase().includes(modalSearch.toLowerCase()) ||
        c.code.toLowerCase().includes(modalSearch.toLowerCase())
      )
    : languages;

  const endpoint = useTunnel ? tunnelEndpoint : localEndpoint;
  // For ElevenLabs/config-driven: prefer manual voiceId (if any), else fall back to selectedVoice
  const activeVoiceId = config.hasVoiceIdInput ? (voiceId || selectedVoice) : selectedVoice;
  const modelFull = (() => {
    if (providerId === "selfhosted-tts") {
      const model = selectedModel.trim();
      const voice = activeVoiceId.trim();
      return model ? `${providerAlias}/${model}${voice ? `/${voice}` : ""}` : "";
    }
    if (providerId === "ollama-local") {
      const model = (selectedModel || "phonon:multilingual").trim();
      const voice = activeVoiceId.trim();
      return `${providerAlias}/${model}${voice && voice !== "default" ? `/${voice}` : ""}`;
    }
    if (["openrouter", "codex", "pollinations", "opencode-zen", "nanogpt-payg"].includes(providerId) && selectedModel) return `${providerAlias}/${selectedModel}`;
    if (config.hasModelSelector && selectedModel && activeVoiceId) return `${providerAlias}/${selectedModel}/${activeVoiceId}`;
    if (config.hasModelSelector && selectedModel) return `${providerAlias}/${selectedModel}`;
    if (activeVoiceId) return `${providerAlias}/${activeVoiceId}`;
    return "";
  })();

  const ttsBody = (() => {
    const b = { model: modelFull, input };
    if (providerId === "openrouter") b.voice = activeVoiceId || "alloy";
    if (["codex", "pollinations", "opencode-zen", "nanogpt-payg"].includes(providerId) && activeVoiceId) b.voice = activeVoiceId;
    if (config.hasLanguageHint && languageHint) b.language = languageHint;
    if (config.hasStyleInput && style.trim()) b[["opencode-zen", "nanogpt-payg"].includes(providerId) ? "instructions" : "style"] = style.trim();
    if (responseFormat && responseFormat !== "json" && responseFormat !== "mp3") {
      b.response_format = responseFormat;
    }
    return b;
  })();

  const speechPath = `/v1/audio/speech${responseFormat === "json" ? "?response_format=json" : ""}`;
  const curlSnippet = [
    `curl -X POST ${endpoint}${speechPath}`,
    '-H "Content-Type: application/json"',
    `-H "Authorization: Bearer ${curlKey}"`,
    `-d '${JSON.stringify(ttsBody)}'`,
    ...(responseFormat === "json" ? [] : [`--output speech.${responseFormat}`]),
  ].join(" \\\n  ");

  const handleRun = async () => {
    if (!input.trim() || !modelFull) return;
    setRunning(true);
    setError("");
    setAudioUrl("");
    setAudioFormat("");
    setJsonResponse(null);
    const start = Date.now();
    try {
      const headers = { "Content-Type": "application/json" };
      if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
      const res = await fetch(`/api${speechPath}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...ttsBody, input: input.trim() }),
      });
      setLatency(Date.now() - start);
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d?.error?.message || d?.error || `HTTP ${res.status}`);
        return;
      }
      
      if (responseFormat === "json") {
        const data = await res.json();
        setJsonResponse(data); // Store full JSON response
        const format = data.format || "mp3";
        setAudioFormat(format);
        setAudioUrl(`data:audio/${format === "mp3" ? "mpeg" : format};base64,${data.audio}`);
      } else {
        const blob = await res.blob();
        const subtype = blob.type.split(";")[0].split("/")[1];
        setAudioFormat(blob.type.startsWith("audio/") ? (subtype === "mpeg" ? "mp3" : subtype) : responseFormat);
        setAudioUrl(URL.createObjectURL(blob));
      }
    } catch (e) {
      setError(e.message || "Network error");
    } finally {
      setRunning(false);
    }
  };

  return (
    <>
      <Card>
        <h2 className="text-lg font-semibold mb-4">Example</h2>

        <div className="flex flex-col gap-2.5">
          {/* Endpoint + API Key as read-only text */}
          <Row label="Endpoint">
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
              <span className="w-full min-w-0 flex-1 px-3 py-1.5 text-sm font-mono text-text-main bg-sidebar rounded-lg truncate">
                {endpoint}/v1/audio/speech
              </span>
              {tunnelEndpoint && (
                <button
                  onClick={() => setUseTunnel((v) => !v)}
                  title={useTunnel ? "Using tunnel" : "Using local"}
                  className={`flex items-center gap-1 text-xs px-2 py-1.5 rounded-lg border shrink-0 transition-colors ${
                    useTunnel ? "border-primary/40 bg-primary/10 text-primary" : "border-border text-text-muted hover:text-primary"
                  }`}
                >
                  <span className="material-symbols-outlined text-[14px]">wifi_tethering</span>
                  Tunnel
                </button>
              )}
            </div>
          </Row>
          {picker}
          {!apiKey && connectionCount > 0 && <span className="text-xs text-text-muted">{connectionCount} stored provider connection{connectionCount > 1 ? "s" : ""}</span>}

          {/* Model selector — prefer PROVIDER_MODELS[kind=tts], else providerModels via modelKey */}
          {providerId === "selfhosted-tts" && (
            <Row label="Model">
              <input
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                placeholder="e.g. kokoro or Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16"
                className={`${MEDIA_FIELD_CLASS} font-mono`}
              />
            </Row>
          )}
          {providerId !== "selfhosted-tts" && config.hasModelSelector && models.length > 0 && (
            <Row label="Model">
              <select
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className={MEDIA_FIELD_CLASS}
              >
                {models.map((m) => <option key={m.id} value={m.id}>{m.displayName || m.name || m.id}</option>)}
              </select>
            </Row>
          )}

          {/* Language hint dropdown (Gemini, Xiaomi MiMo) — sends body.language to guide pronunciation */}
          {config.hasLanguageHint && (
            <Row label="Language">
              <select
                value={languageHint}
                onChange={(e) => setLanguageHint(e.target.value)}
                className={MEDIA_FIELD_CLASS}
              >
                <option value="">Auto-detect</option>
                {(config.languageOptions || GOOGLE_TTS_LANGUAGES).map((l) =>
                  typeof l === "string"
                    ? <option key={l} value={l}>{l}</option>
                    : <option key={l.id} value={providerId === "opencode-zen" ? l.id : l.name}>{l.name}</option>
                )}
              </select>
            </Row>
          )}

          {/* Language row + Browse button (edge-tts, local-device, elevenlabs) */}
          {config.hasBrowseButton && (
            <Row label="Language">
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                <button
                  onClick={openModal}
                  className={`${MEDIA_FIELD_CLASS} flex-1 font-mono truncate text-left`}
                >
                  {selectedLang
                    ? <span className="text-text-main">{languages.find((l) => l.code === selectedLang)?.name || selectedLang}</span>
                    : <span className="text-text-muted">No language selected</span>}
                </button>
                <button
                  onClick={openModal}
                  className="flex w-full items-center justify-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-border text-text-muted hover:text-primary hover:border-primary/40 transition-colors sm:w-auto sm:shrink-0"
                >
                  <span className="material-symbols-outlined text-[14px]">language</span>
                  Select language
                </button>
              </div>
            </Row>
          )}

          {/* Voice chips — shown after language picked (edge-tts, local-device) or always (OpenAI/ElevenLabs/MiMo) */}
          {countryVoices.length > 0 && (
            <Row label="Voice">
              <div className="flex flex-wrap gap-1.5">
                {countryVoices.map((v) => (
                  <button
                    key={v.id}
                    onClick={() => {
                      setSelectedVoice(v.id);
                      setSelectedVoiceName(v.name);
                      if (config.hasVoiceIdInput) setVoiceId(v.id);
                    }}
                    className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                      selectedVoice === v.id
                        ? "bg-primary/15 border-primary/40 text-primary font-medium"
                        : "border-border text-text-muted hover:text-primary hover:border-primary/40"
                    }`}
                  >
                    {v.name}
                    {v.language ? ` · ${v.language}` : ""}
                    {v.gender ? ` · ${v.gender[0].toUpperCase()}` : ""}
                    {v.free_users_allowed === true && (
                      <span className="ml-1.5 px-1 py-0.5 text-[9px] font-semibold rounded bg-green-500/15 text-green-700 border border-green-500/20">Free</span>
                    )}
                    {v.free_users_allowed === false && (
                      <span className="ml-1.5 px-1 py-0.5 text-[9px] font-semibold rounded bg-amber-500/15 text-amber-700 border border-amber-500/20">Paid</span>
                    )}
                  </button>
                ))}
              </div>
            </Row>
          )}

          {/* Voice ID input (ElevenLabs) — manual entry or auto-fill from chip */}
          {config.hasVoiceIdInput && (
            <Row label="Voice ID">
              <div className="flex flex-col gap-1">
                <div className="relative">
                  <input
                    value={voiceId}
                    onChange={(e) => {
                      setVoiceId(e.target.value);
                      setSelectedVoice(e.target.value);
                    }}
                    placeholder={providerId === "selfhosted-tts" || providerId === "ollama-local" ? "e.g. Zoey, Easton, Freya, or default" : "e.g. CwhRBWXzGAHq8TQ4Fs17"}
                    className={`${MEDIA_FIELD_CLASS} pr-7 font-mono`}
                  />
                  {voiceId && (
                    <button
                      type="button"
                      onClick={() => { setVoiceId(""); setSelectedVoice(""); }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-primary transition-colors"
                    >
                      <span className="material-symbols-outlined text-[14px]">close</span>
                    </button>
                  )}
                </div>
              </div>
            </Row>
          )}

          {/* Google TTS: Language dropdown */}
          {config.hasLanguageDropdown && (
            <Row label="Language">
              <select
                value={selectedVoice}
                onChange={(e) => {
                  const m = getModelsByProviderId(providerId).filter((m) => getModelKind(m) === "tts").find((m) => m.id === e.target.value);
                  setSelectedVoice(e.target.value);
                  setSelectedVoiceName(m?.name || e.target.value);
                }}
                className={MEDIA_FIELD_CLASS}
              >
                {getModelsByProviderId(providerId).filter((m) => getModelKind(m) === "tts").map((m) => (
                  <option key={m.id} value={m.id}>{m.name || m.id}</option>
                ))}
              </select>
            </Row>
          )}

          {/* Input */}
          <Row label="Input">
            <div className="relative">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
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
          </Row>

          {/* Style / voice instructions (Xiaomi MiMo) */}
          {config.hasStyleInput && (
            <Row label={translate("Style")}>
              <div className="relative">
                <textarea
                  value={style}
                  onChange={(e) => setStyle(e.target.value)}
                  placeholder={translate("e.g. a warm, gentle voice, speaking slowly with a British accent")}
                  rows={2}
                  className={`${MEDIA_FIELD_CLASS} pr-7 resize-none`}
                />
                {style && (
                  <button
                    type="button"
                    onClick={() => setStyle("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-primary transition-colors"
                  >
                    <span className="material-symbols-outlined text-[14px]">close</span>
                  </button>
                )}
              </div>
            </Row>
          )}

          {/* Output Format */}
          <Row label="Output Format">
            <select
              value={responseFormat}
              onChange={(e) => setResponseFormat(e.target.value)}
              className={MEDIA_FIELD_CLASS}
            >
              {formatOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </Row>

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
                <Button size="sm" icon="play_arrow" onClick={handleRun} loading={running} disabled={!input.trim() || !modelFull} className="w-full sm:w-auto">
                  {running ? "Generating..." : "Run"}
                </Button>
              </div>
            </div>
            <pre className="lg-inset rounded-xl px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all">{preview(curlSnippet)}</pre>
          </div>

          {error && <p className="text-xs text-red-500 break-words">{error}</p>}

          {/* Audio player */}
          {audioUrl ? (
            <div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
                <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">
                  Response {latency && <span className="font-normal normal-case">&#9889; {latency}ms</span>}
                </span>
                <a
                  href={audioUrl}
                  download={`speech.${audioFormat}`}
                  className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-primary transition-colors"
                >
                  <span className="material-symbols-outlined text-[14px]">download</span>
                  Download
                </a>
              </div>
              {audioFormat === "pcm" ? <p className="text-xs text-text-muted">Raw PCM is available for download. Select WAV or MP3 for browser playback.</p> : <audio controls src={audioUrl} className="w-full" />}
              
              {/* JSON Response (if format is json) */}
              {jsonResponse && (
                <div className="mt-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-1.5">
                    <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">JSON Response</span>
                  </div>
                  <pre className="bg-sidebar rounded-lg px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all">
                    {JSON.stringify({
                      format: jsonResponse.format,
                      audio: jsonResponse.audio ? `${jsonResponse.audio.substring(0, 100)}...` : ""
                    }, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          ) : (
            <div>
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">Response</span>
            <pre className="mt-1.5 bg-sidebar rounded-lg px-3 py-2.5 text-xs font-mono text-text-main overflow-x-auto whitespace-pre-wrap break-all opacity-50">{DEFAULT_TTS_RESPONSE_EXAMPLE}</pre>
          </div>
          )}
        </div>
      </Card>

      <Modal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Select Language"
        size="md"
      >
        <div className="flex flex-col gap-3">
          <input
            autoFocus
            value={modalSearch}
            onChange={(e) => setModalSearch(e.target.value)}
            placeholder="Search language..."
            aria-label="Search language"
            className="w-full px-3 py-2 text-sm border border-border rounded-[12px] lg-inset focus:outline-none focus:border-primary"
          />
          <div className="max-h-[50vh] overflow-y-auto">
            {modalError && <p role="alert" className="text-xs text-red-700 dark:text-red-400 px-2 py-1">{modalError}</p>}
            {modalLoading ? (
              <p className="text-xs text-text-muted px-2 py-3">Loading...</p>
            ) : (
              <div className="flex flex-col gap-0.5">
                {filteredLanguages.map((c) => (
                  <button
                    key={c.code}
                    type="button"
                    aria-pressed={selectedLang === c.code}
                    onClick={() => handlePickLanguage(c)}
                    className={`flex items-center justify-between w-full px-3 py-2 rounded-[10px] text-left hover:bg-surface-2 transition-colors ${
                      selectedLang === c.code ? "bg-primary/10 text-primary" : ""
                    }`}
                  >
                    <span className="text-sm">{c.name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-text-muted">{c.voices.length} voices</span>
                      {selectedLang === c.code && (
                        <span aria-hidden="true" className="material-symbols-outlined text-[16px] text-primary">check</span>
                      )}
                    </div>
                  </button>
                ))}
                {filteredLanguages.length === 0 && (
                  <p className="text-xs text-text-muted px-2 py-3">No languages found.</p>
                )}
              </div>
            )}
          </div>
        </div>
      </Modal>
    </>
  );
}
