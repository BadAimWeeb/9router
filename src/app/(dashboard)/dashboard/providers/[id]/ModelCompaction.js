"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { canConfigureCompaction, getCompactionCapability } from "open-sse/providers/compaction.js";
import CompactionBadge from "@/shared/components/CompactionBadge";

const CompactionContext = createContext(null);
const endpoint = "/api/models/compaction";

async function requestOverrides(options) {
  const response = await fetch(endpoint, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Compaction settings: HTTP ${response.status}`);
  return data.overrides;
}

export function ModelCompactionProvider({ providerId, apiType, children }) {
  const [overrides, setOverrides] = useState(null);
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  const configurable = canConfigureCompaction(providerId, { apiType });

  useEffect(() => {
    const controller = new AbortController();
    requestOverrides({ signal: controller.signal })
      .then(setOverrides)
      .catch((err) => {
        if (!controller.signal.aborted) setError({ message: err.message });
      });
    return () => controller.abort();
  }, []);

  async function save(model, enabled) {
    setSaving(model);
    setError(null);
    try {
      const updated = await requestOverrides({
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId, model, enabled }),
      });
      setOverrides(updated);
      window.dispatchEvent(new CustomEvent("customModelChanged"));
    } catch (err) {
      setError({ model, message: err.message });
    } finally {
      setSaving(null);
    }
  }

  return (
    <CompactionContext.Provider value={{ providerId, apiType, configurable, overrides, saving, save, error }}>
      {error && !error.model && (
        <p role="alert" className="mb-3 text-xs text-red-500">Could not load compaction settings: {error.message}</p>
      )}
      {children}
    </CompactionContext.Provider>
  );
}

export function ModelCompaction({ modelId }) {
  const { providerId, apiType, configurable, overrides, saving, save, error } = useContext(CompactionContext);
  if (!overrides) return null;
  const override = overrides[`${providerId}/${modelId}`];
  const capability = getCompactionCapability(providerId, modelId, { apiType, override });
  if (!configurable && override === undefined && !capability.supported) return null;

  return (
    <div className="flex flex-wrap items-center gap-1 text-[11px] text-text-muted">
      <span role="status">
        {saving === modelId ? "Saving…" : capability.supported
          ? <CompactionBadge capability={capability} />
          : override === false ? "Compaction disabled" : "Compaction unavailable"}
      </span>
      {(configurable || override !== undefined) && (
        <select
          aria-label={`Compaction for ${modelId}`}
          title="Auto uses the provider default. Only turn on compaction if the upstream model supports it."
          className="rounded border border-border bg-surface px-1 py-0.5 text-text-main disabled:opacity-60"
          disabled={saving !== null}
          value={override === undefined ? "auto" : override ? "on" : "off"}
          onChange={({ target }) => save(modelId, target.value === "auto" ? null : target.value === "on")}
        >
          <option value="auto">Auto</option>
          <option value="on" disabled={!configurable}>On</option>
          <option value="off">Off</option>
        </select>
      )}
      {error?.model === modelId && <span role="alert" className="break-words text-red-500">{error.message}</span>}
    </div>
  );
}
