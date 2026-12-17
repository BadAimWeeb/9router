"use client";

import { useState, useEffect, useRef } from "react";
import PropTypes from "prop-types";
import { Button, Input, Modal, Select, Toggle } from "@/shared/components";
import { CAPACITY_META, STT_TRANSPORT_META, STT_TRANSPORTS } from "@/shared/constants/models";
import { filterModelsByQuery } from "@/shared/utils/modelSearchFilter.js";
import { formatPerMillionPrice, readOpenRouterPricing } from "@/shared/utils/openrouterPricing.js";
import { readOpenRouterCapabilities } from "open-sse/services/openrouterCapabilities.js";
import { deepRelayModelId, deepRelayUpstreamId } from "open-sse/config/connectionModelCatalog.js";

const defaultCaps = () => Object.fromEntries(Object.keys(CAPACITY_META).map((key) => [key, false]));

export default function AddCustomModelModal({ isOpen, providerAlias, providerDisplayAlias, providerId, connectionId, modelPrefix = "", existingModels = [], onSave, onClose }) {
  const [modelId, setModelId] = useState("");
  const [caps, setCaps] = useState(defaultCaps);
  const [manualCaps, setManualCaps] = useState(() => new Set());
  const [modelType, setModelType] = useState("llm");
  const [testStatus, setTestStatus] = useState(null); // null | "testing" | "ok" | "error"
  const [testError, setTestError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const catalogRequest = useRef(null);
  const [catalog, setCatalog] = useState([]);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogState, setCatalogState] = useState("idle");
  const [catalogError, setCatalogError] = useState("");
  const [selectedCatalogModel, setSelectedCatalogModel] = useState(null);
  const isOpenRouter = providerId === "openrouter";
  // Realtime dispatch marker for the transport select; "" = provider default REST.
  const [transport, setTransport] = useState("");

  // Reset state when modal opens
  useEffect(() => {
    if (isOpen) { setModelId(""); setCaps(defaultCaps()); setManualCaps(new Set()); setModelType("llm"); setTransport(""); setTestStatus(null); setTestError(""); setSaveError(""); setCatalog([]); setCatalogQuery(""); setCatalogState("idle"); setCatalogError(""); setSelectedCatalogModel(null); }
  }, [isOpen]);

  useEffect(() => () => catalogRequest.current?.abort(), [isOpen, connectionId, modelType]);

  // Strip provider's own alias prefix (e.g. "cc/model" -> "model" for cc provider)
  const stripAlias = (id) => {
    if (providerId === "deeprelay") return deepRelayModelId(id);
    const prefix = `${providerAlias}/`;
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
  };

  const loadCatalog = async () => {
    if (!connectionId || catalogState === "loading") return;
    const controller = new AbortController();
    catalogRequest.current = controller;
    setCatalogState("loading");
    setCatalogError("");
    try {
      const response = await fetch(`/api/providers/${connectionId}/models${modelType === "stt" ? "?kind=stt" : ""}`, { signal: controller.signal });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || "Failed to fetch OpenRouter models");
      setCatalog(Array.isArray(data.models) ? data.models : []);
      setCatalogState("ready");
    } catch (error) {
      if (controller.signal.aborted) return;
      setCatalogError(error.message);
      setCatalogState("error");
    }
  };

  const selectCatalogModel = (model) => {
    setSelectedCatalogModel(model);
    setManualCaps(new Set());
    if (modelType === "stt") setTransport("openrouter-transcription");
    setModelId(model.id);
    setCaps((previous) => {
      const next = { ...previous };
      if (previous.contextSource === "detected") {
        delete next.contextWindow;
        delete next.contextSource;
      }
      if (model.detectedContextLength) {
        next.contextWindow = model.detectedContextLength;
        next.contextSource = "detected";
      }
      next.vision = model.isVL === true;
      next.reasoning = model.isReasoning === true;
      return next;
    });
    setTestStatus(null);
    setTestError("");
  };

  const changeModelId = (value) => {
    setModelId(value);
    setSelectedCatalogModel(null);
    setCaps((previous) => {
      const next = { ...previous };
      if (previous.contextSource === "detected") {
        delete next.contextWindow;
        delete next.contextSource;
      }
      if (selectedCatalogModel) {
        if (!manualCaps.has("vision")) next.vision = false;
        if (!manualCaps.has("reasoning")) next.reasoning = false;
      }
      return next;
    });
    setTestStatus(null);
    setTestError("");
  };

  const registeredModelIds = new Set(existingModels.filter((model) => (model.type || "llm") === modelType).map((model) => model.id));
  const visibleCatalogModels = filterModelsByQuery(catalog, catalogQuery)
    .filter((model) => {
      const kind = model.kind || readOpenRouterCapabilities(model).kind;
      return modelType === "stt" ? kind === "stt" : kind === "llm" || !model.architecture;
    })
    .filter((model) => !registeredModelIds.has(model.id))
    .slice(0, 50);

  const handleTest = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId) return;
    setTestStatus("testing");
    setTestError("");
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerAlias}/${modelPrefix}${cleanId}`, kind: modelType }),
      });
      const data = await res.json();
      setTestStatus(data.ok ? "ok" : "error");
      setTestError(data.error || "");
    } catch (err) {
      setTestStatus("error");
      setTestError(err.message);
    }
  };

  const handleSave = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      await onSave(cleanId, modelType, modelType === "llm" ? caps : undefined, modelType === "stt" ? transport : null, {
        name: selectedCatalogModel?.id === cleanId ? selectedCatalogModel.name : undefined,
      });
    } catch (error) {
      setSaveError(error.message || "Failed to add custom model");
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") handleTest();
  };

  return (
    <Modal isOpen={isOpen} onClose={() => { if (!saving) onClose(); }} title="Add Custom Model">
      <div className="flex flex-col gap-4">
        <Select
          label="Model type"
          value={modelType}
          options={[
            { value: "llm", label: "Chat / LLM" },
            { value: "stt", label: "Speech to text (STT)" },
          ]}
          onChange={(e) => {
            setModelType(e.target.value);
            if (selectedCatalogModel) setModelId("");
            setSelectedCatalogModel(null);
            setManualCaps(new Set());
            setCatalog([]);
            setCatalogQuery("");
            setCatalogState("idle");
            setCatalogError("");
            setCaps(defaultCaps());
            setTransport("");
            setTestStatus(null);
            setTestError("");
          }}
          disabled={saving || testStatus === "testing"}
          hint={modelType === "llm"
            ? "Chat models appear in this provider's Available Models."
            : "Audio transcription models use /v1/audio/transcriptions."}
        />
        <div>
          <div className="flex items-end gap-2">
            <Input label="Model ID" className="min-w-0 flex-1" value={modelId} onChange={(e) => changeModelId(e.target.value)}
              onKeyDown={handleKeyDown} placeholder="e.g. claude-opus-4-5" disabled={saving || testStatus === "testing"} />
            <Button
              variant="secondary"
              icon="science"
              loading={testStatus === "testing"}
              onClick={handleTest}
              disabled={!modelId.trim() || testStatus === "testing"}
            >
              {testStatus === "testing" ? "Testing..." : "Test"}
            </Button>
          </div>
          <p className="text-xs text-text-muted mt-1">
            Sent to provider as: <code className="font-mono bg-sidebar px-1 rounded">{providerId === "deeprelay"
              ? deepRelayUpstreamId(stripAlias(modelId.trim()) || "model-id") : stripAlias(modelId.trim()) || "model-id"}</code>
          </p>
          {selectedCatalogModel && (
            <p className="text-xs text-text-muted mt-1">
              Catalog name: <span className="text-text-main">{selectedCatalogModel.name}</span> · Vision {selectedCatalogModel.isVL ? "yes" : "no"} · Reasoning {selectedCatalogModel.isReasoning ? "yes" : "no"}
            </p>
          )}
        </div>

        {isOpenRouter && (
          <div className="rounded-lg border border-border p-3 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">OpenRouter model catalog</p>
                <p className="text-xs text-text-muted">Search by name or ID for {modelType === "stt" ? "speech-to-text" : "chat"} models. Prices are USD per million tokens.</p>
              </div>
              <Button size="sm" variant="secondary" icon="search" onClick={loadCatalog} disabled={!connectionId || catalogState === "loading"}>
                {catalogState === "loading" ? "Loading…" : catalogState === "ready" ? "Refresh" : "Browse models"}
              </Button>
            </div>
            {!connectionId && <p className="text-xs text-text-muted">Add an active connection to browse models.</p>}
            {catalogError && <p className="text-xs text-red-500">{catalogError}</p>}
            {catalogState === "ready" && (
              <>
                <Input type="search" value={catalogQuery} onChange={(event) => setCatalogQuery(event.target.value)}
                  placeholder="Search models (e.g. claude coding !free)" aria-label="Search OpenRouter models" />
                <div className="max-h-80 overflow-y-auto flex flex-col gap-2">
                  {visibleCatalogModels.map((model) => {
                    const price = readOpenRouterPricing(model.pricing);
                    return (
                      <button
                        type="button"
                        key={model.id}
                        onClick={() => selectCatalogModel(model)}
                        className="w-full text-left rounded-lg border border-border px-3 py-2 hover:border-primary hover:bg-primary/5"
                      >
                        <p className="text-sm font-medium truncate">{model.name || model.id}</p>
                        <p className="text-xs text-text-muted font-mono truncate">{model.id}</p>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1 text-[11px] text-text-muted">
                          <span>{model.detectedContextLength ? `${Math.round(model.detectedContextLength / 1000)}k ctx` : "Context unknown"}</span>
                          <span>In {formatPerMillionPrice(price.input)}</span>
                          <span>Out {formatPerMillionPrice(price.output)}</span>
                          <span title="Estimated input price per million raw input tokens, weighted by observed uncached, cache-read and cache-write tokens">Eff.Input {formatPerMillionPrice(model.effectiveInputPrice)}</span>
                        </div>
                      </button>
                    );
                  })}
                  {visibleCatalogModels.length === 0 && <p className="text-xs text-text-muted">No models match this search.</p>}
                </div>
                {catalogQuery && <p className="text-[11px] text-text-muted">Showing up to 50 matches.</p>}
              </>
            )}
          </div>
        )}

        {modelType === "llm" && (
          <div>
            <label className="text-sm font-medium mb-1.5 block">Capabilities</label>
            <div className="flex flex-wrap gap-4">
              {Object.entries(CAPACITY_META).map(([key, meta]) => (
                <Toggle
                  key={key}
                  checked={!!caps[key]}
                  onChange={(v) => {
                    setManualCaps((previous) => new Set(previous).add(key));
                    setCaps((prev) => ({ ...prev, [key]: v }));
                  }}
                  label={meta.label}
                  description={meta.desc}
                  size="sm"
                />
              ))}
            </div>
          </div>
        )}

        {modelType === "stt" && (
          <Select
            label="Transport"
            value={transport || "__default__"}
            onChange={(e) => setTransport(e.target.value === "__default__" ? "" : e.target.value)}
            options={[{ value: "__default__", label: "Provider default (REST)" }, ...STT_TRANSPORTS.map((t) => ({ value: t, label: STT_TRANSPORT_META[t].label }))]}
            hint="Realtime transport marker for the STT dispatcher. Empty keeps the provider's REST format."
          />
        )}

        {/* Test result */}
        {testStatus === "ok" && (
          <div className="flex items-center gap-2 text-sm text-green-600">
            <span className="material-symbols-outlined text-base">check_circle</span>
            Model is reachable
          </div>
        )}
        {testStatus === "error" && (
          <div className="flex items-start gap-2 text-sm text-red-500">
            <span className="material-symbols-outlined text-base shrink-0">cancel</span>
            <span>{testError || "Model not reachable"}</span>
          </div>
        )}

        {saveError && <p role="alert" className="text-sm text-red-500">{saveError}</p>}
        <div className="flex gap-2 pt-1">
          <Button onClick={onClose} variant="ghost" fullWidth size="sm" disabled={saving}>Cancel</Button>
          <Button
            onClick={handleSave}
            fullWidth
            size="sm"
            disabled={!modelId.trim() || saving || testStatus === "testing"}
          >
            {saving ? "Adding..." : "Add Model"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

AddCustomModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  providerId: PropTypes.string,
  connectionId: PropTypes.string,
  modelPrefix: PropTypes.string,
  existingModels: PropTypes.arrayOf(PropTypes.object),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
