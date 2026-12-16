"use client";

import { applyQoderModelNames } from "@/shared/utils/providerCustomModels";

import { useState, useCallback, useEffect } from "react";
import PropTypes from "prop-types";
import { Card, Button, Input, Modal, Select } from "@/shared/components";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { getProviderAlias } from "@/shared/constants/providers";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { PCM_RATES } from "open-sse/config/ttsCodecs.js";

// ── ModelRow ───────────────────────────────────────────────────
function ModelRow({ model, fullModel, copied, onCopy, testStatus, isCustom, isFree, onDeleteAlias, onTest, isTesting, onConfigure }) {
  const borderColor = testStatus === "ok" ? "border-green-500/40" : testStatus === "error" ? "border-red-500/40" : "border-border";
  const iconColor = testStatus === "ok" ? "#22c55e" : testStatus === "error" ? "#ef4444" : undefined;

  return (
    <div className={`group w-full min-w-0 max-w-full rounded-lg border px-3 py-2 hover:bg-sidebar/50 sm:w-auto ${borderColor}`}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="material-symbols-outlined text-base" style={iconColor ? { color: iconColor } : undefined}>
          {testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <code className="w-fit max-w-full break-all rounded bg-sidebar px-1.5 py-0.5 font-mono text-xs text-text-muted">{fullModel}</code>
          {(model.displayName || model.name || model.upstreamFormat) && <span className="break-words pl-1 text-xs italic text-text-muted/70">{model.displayName || model.name}{model.upstreamFormat && <span className="text-primary not-italic"> ({model.upstreamFormat.replace(/^pcm_(\d+)_(1|2)$/, (_, rate, channels) => `PCM ${Number(rate) / 1000}k${channels === "2" ? " ×2" : ""}`)})</span>}</span>}
        </div>
        {onConfigure && <button type="button" onClick={onConfigure} aria-label={`Configure codec for ${model.id}`} title="Configure codec" className="shrink-0 p-1 text-text-muted opacity-100 transition-opacity hover:text-primary sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"><span className="material-symbols-outlined text-base">settings</span></button>}
        {onTest && (
          <div className="relative group/btn">
            <button type="button" aria-label={`Test ${fullModel}`} onClick={onTest} disabled={isTesting} className={`p-0.5 hover:bg-sidebar rounded text-text-muted hover:text-primary transition-opacity ${isTesting ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"}`}>
              <span className="material-symbols-outlined text-sm" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
                {isTesting ? "progress_activity" : "science"}
              </span>
            </button>
            <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
              {isTesting ? "Testing..." : "Test"}
            </span>
          </div>
        )}
        <div className="relative group/btn">
          <button type="button" aria-label={`Copy ${fullModel}`} onClick={() => onCopy(fullModel, `model-${model.id}`)} className="p-0.5 hover:bg-sidebar rounded text-text-muted hover:text-primary">
            <span className="material-symbols-outlined text-sm">{copied === `model-${model.id}` ? "check" : "content_copy"}</span>
          </button>
          <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
            {copied === `model-${model.id}` ? "Copied!" : "Copy"}
          </span>
        </div>
        {isFree && <span className="text-[10px] font-bold text-green-700 dark:text-green-400 bg-green-500/10 px-1.5 py-0.5 rounded">FREE</span>}
        {isCustom && (
          <button type="button" aria-label={`Remove ${fullModel}`} onClick={onDeleteAlias} className="p-0.5 hover:bg-red-500/10 rounded text-text-muted hover:text-red-500 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity ml-auto" title="Remove custom model">
            <span className="material-symbols-outlined text-sm">close</span>
          </button>
        )}
      </div>
    </div>
  );
}

ModelRow.propTypes = {
  model: PropTypes.shape({ id: PropTypes.string.isRequired }).isRequired,
  fullModel: PropTypes.string.isRequired,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  onDeleteAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onConfigure: PropTypes.func,
};

// ── AddCustomModelModal ────────────────────────────────────────
function AddCustomModelModal({ onSave, onClose }) {
  const [modelId, setModelId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async () => {
    if (!modelId.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      await onSave(modelId.trim());
      onClose();
    } catch (error) {
      setError(error.message || "Could not add model");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen title="Add Custom Model" onClose={() => { if (!saving) onClose(); }}>
      <div className="flex flex-col gap-4">
        <Input label="Model ID" value={modelId} onChange={(e) => setModelId(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") handleSave(); }} disabled={saving} error={error} />
        <div className="flex gap-2">
          <Button onClick={handleSave} fullWidth loading={saving} disabled={!modelId.trim()}>Add</Button>
          <Button onClick={onClose} variant="ghost" fullWidth disabled={saving}>Cancel</Button>
        </div>
      </div>
    </Modal>
  );
}

AddCustomModelModal.propTypes = {
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};

// ── ModelsCard ─────────────────────────────────────────────────
// Self-contained card: shows models for a provider, filtered by optional `kindFilter`.
// kindFilter: if provided, only shows models with matching type/kinds field.
export default function ModelsCard({ providerId, kindFilter, providerAliasOverride, catalogModels, catalogError = "", suggestedModels = [] }) {
  const { copied, copy } = useCopyToClipboard();
  const [customModels, setCustomModels] = useState([]);
  const [modelTestResults, setModelTestResults] = useState({});
  const [testingModelId, setTestingModelId] = useState(null);
  const [testError, setTestError] = useState("");
  const [showAddCustomModel, setShowAddCustomModel] = useState(false);
  const [codecModel, setCodecModel] = useState(null);
  const [codec, setCodec] = useState("");
  const [codecError, setCodecError] = useState("");
  const [codecSaving, setCodecSaving] = useState(false);

  const providerAlias = providerAliasOverride || getProviderAlias(providerId);
  const effectiveType = kindFilter || "llm";
  // These operations require explicit voice/job options. Never probe via chat or start a paid video as a test.
  const canPing = effectiveType !== "video" && effectiveType !== "tts";

  const fetchData = useCallback(async () => {
    try {
      const query = providerId === "openrouter" ? "?provider=openrouter" : "";
      const customRes = await fetch(`/api/models/custom${query}`, { cache: "no-store" });
      const customData = await customRes.json();
      if (customRes.ok) setCustomModels(customData.models || []);
    } catch (e) { console.log("ModelsCard fetch error:", e); }
  }, [providerId]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleAddCustomModel = async (modelId, name) => {
    const res = await fetch("/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerAlias, id: modelId, type: effectiveType, ...(name ? { name } : {}) }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Could not add model");
    }
    await fetchData();
    window.dispatchEvent(new Event("customModelChanged"));
  };

  const handleDeleteCustomModel = async (modelId) => {
    try {
      const params = new URLSearchParams({ providerAlias, id: modelId, type: effectiveType });
      const res = await fetch(`/api/models/custom?${params}`, { method: "DELETE" });
      if (res.ok) {
        await fetchData();
        window.dispatchEvent(new CustomEvent("customModelChanged"));
      }
    } catch (e) { console.log("delete custom model error:", e); }
  };

  const handleTestModel = async (modelId) => {
    if (testingModelId) return;
    setTestingModelId(modelId);
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerAlias}/${modelId}`, kind: kindFilter }),
      });
      const data = await res.json();
      setModelTestResults((prev) => ({ ...prev, [modelId]: data.ok ? "ok" : "error" }));
      setTestError(data.ok ? "" : (data.error || "Model not reachable"));
    } catch {
      setModelTestResults((prev) => ({ ...prev, [modelId]: "error" }));
      setTestError("Network error");
    } finally { setTestingModelId(null); }
  };

  // Built-in models — filter by kindFilter if provided
  const allBuiltIn = catalogModels ?? getModelsByProviderId(providerId);
  const builtInModels = kindFilter
    ? allBuiltIn.filter((m) => {
        if (m.kinds) return m.kinds.includes(kindFilter);
        return getModelKind(m, "llm") === kindFilter;
      })
    : allBuiltIn;

  // Custom models for this provider + kind, dedupe vs built-in
  const myCustomModels = customModels.filter(
    (m) => m.providerAlias === providerAlias
      && getModelKind(m, "llm") === effectiveType
      && !builtInModels.some((b) => b.id === m.id)
  );

  const displayModels = applyQoderModelNames(builtInModels, customModels, providerAlias);
  const configured = (model) => customModels.find((m) => m.providerAlias === providerAlias && m.type === "tts" && m.id === model.id)?.upstreamFormat || "";
  const configure = (model) => { setCodecModel(model); setCodec(configured(model)); setCodecError(""); };

  return (
    <>
      <Card>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">Models{kindFilter ? ` — ${kindFilter.toUpperCase()}` : ""}</h2>
        </div>
        {testError && <p className="text-xs text-red-500 mb-3 break-words">{testError}</p>}
        {catalogError && <p role="alert" className="text-xs text-red-500 mb-3 break-words">{catalogError}</p>}

        <div className="flex flex-wrap gap-2 mb-3">
          {suggestedModels.filter((model) => getModelKind(model) === effectiveType && !myCustomModels.some((custom) => custom.id === model.id) && !builtInModels.some((builtIn) => builtIn.id === model.id)).map((model) => (
            <Button key={model.id} size="sm" variant="secondary" icon="add" title="Quest-eligible: consumes Pollen; not free" onClick={async () => {
              setTestError("");
              try { await handleAddCustomModel(model.id, model.name); }
              catch (error) { setTestError(error.message); }
            }}>Suggest: {model.name || model.id} (Pollen)</Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-3">
          {displayModels.map((model) => (
            <ModelRow
              key={model.id}
              model={{ ...model, upstreamFormat: configured(model) }}
              fullModel={`${providerAlias}/${model.id}`}
              copied={copied}
              onCopy={copy}
              testStatus={modelTestResults[model.id]}
              onTest={canPing ? () => handleTestModel(model.id) : undefined}
              isTesting={testingModelId === model.id}
              isFree={model.isFree}
              onConfigure={kindFilter === "tts" ? () => configure(model) : undefined}
            />
          ))}

          {myCustomModels.map((model) => (
            <ModelRow
              key={`${model.id}-${model.type}`}
              model={model}
              fullModel={`${providerAlias}/${model.id}`}
              copied={copied}
              onCopy={copy}
              onDeleteAlias={() => handleDeleteCustomModel(model.id)}
              testStatus={modelTestResults[model.id]}
              onTest={canPing ? () => handleTestModel(model.id) : undefined}
              isTesting={testingModelId === model.id}
              isCustom
              onConfigure={kindFilter === "tts" ? () => configure(model) : undefined}
            />
          ))}

          {providerId !== "parallel" && <button
            onClick={() => setShowAddCustomModel(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-black/15 dark:border-white/15 text-xs text-text-muted hover:text-primary hover:border-primary/40 transition-colors"
          >
            <span className="material-symbols-outlined text-sm">add</span>
            Add Model
          </button>}
        </div>
      </Card>

      {showAddCustomModel && <AddCustomModelModal onSave={handleAddCustomModel} onClose={() => setShowAddCustomModel(false)} />}
      <Modal isOpen={!!codecModel} title="Model upstream codec" onClose={() => { if (!codecSaving) setCodecModel(null); }}>
        <div className="flex flex-col gap-4">
          <p className="text-sm break-all">{codecModel?.id}</p>
          <p className="text-xs text-text-muted">Codec overrides require an adapter that supports them (OpenAI, OpenRouter or self-hosted TTS).</p>
          <Select label="Forced upstream codec" value={codec || "__default__"} disabled={codecSaving}
            onChange={(e) => setCodec(e.target.value === "__default__" ? "" : e.target.value)} options={[
              { value: "__default__", label: "Provider default" }, { value: "mp3", label: "MP3" }, { value: "wav", label: "WAV" },
              { value: "pcm", label: "PCM 24 kHz mono (16-bit)" },
              ...PCM_RATES.flatMap((rate) => [1, 2].map((channels) => ({ value: `pcm_${rate}_${channels}`, label: `PCM ${rate} Hz ${channels === 1 ? "mono" : "stereo"} (16-bit)` }))),
            ]} />
          {codecError && <p role="alert" className="text-sm text-red-500">{codecError}</p>}
          <Button disabled={codecSaving} onClick={async () => {
            setCodecSaving(true); setCodecError("");
            try {
              const res = await fetch("/api/models/custom", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ providerAlias, id: codecModel.id, type: "tts", upstreamFormat: codec }) });
              if (!res.ok) throw new Error("Failed to save model codec");
              await fetchData(); window.dispatchEvent(new Event("customModelChanged")); setCodecModel(null);
            } catch (err) { setCodecError(err.message); } finally { setCodecSaving(false); }
          }}>Save</Button>
        </div>
      </Modal>
    </>
  );
}

ModelsCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  kindFilter: PropTypes.string, // e.g. "tts", "embedding" — filters models shown
  providerAliasOverride: PropTypes.string, // override alias (e.g. for custom-embedding nodes using prefix)
  catalogModels: PropTypes.array,
  catalogError: PropTypes.string,
  suggestedModels: PropTypes.array,
};
