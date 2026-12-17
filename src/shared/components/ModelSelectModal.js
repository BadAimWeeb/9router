"use client";

import { useState, useMemo, useEffect } from "react";
import PropTypes from "prop-types";
import Modal from "./Modal";
import ProviderIcon from "./ProviderIcon";
import CapacityBadges from "./CapacityBadges";
import CompactionBadge from "./CompactionBadge";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { parseSearchQuery, matchesSearch } from "@/shared/utils/modelSearchFilter";
import { translate } from "@/i18n/runtime";
import { buildModelGroups, LIVE_CATALOG_PROVIDERS } from "@/shared/utils/selectableModels";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";

const EMPTY_LIST = [];
const EMPTY_MAP = {};

async function loadPickerData(path, signal) {
  try {
    const response = await fetch(path, { cache: "no-store", signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    if (!signal.aborted) console.error(`Could not load model picker data from ${path}:`, error);
    return null;
  }
}

// Fetch a provider's account-scoped catalog for every active connection and merge
// the results. Entries collapse by model id on purpose: two connections of the
// same provider produce the same picker value (`alias/id`), so keeping the first
// avoids duplicate rows. There is no per-connection metadata to preserve beyond
// {id,name}. Empty array means "nothing live" so callers keep the static fallback.
function useLiveProviderModels(isOpen, connectionIdsByProvider, kindFilter) {
  const [models, setModels] = useState({});

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all(Object.entries(connectionIdsByProvider).filter(([, ids]) => ids.length).map(async ([providerId, ids]) => {
      const query = kindFilter && kindFilter !== "llm" && NANO_GPT_PROVIDERS.includes(providerId)
        ? `?kind=${encodeURIComponent(kindFilter)}` : "";
      const lists = await Promise.all(ids.map(async (id) => {
        const data = await loadPickerData(`/api/providers/${id}/models${query}`, signal);
        return Array.isArray(data?.models) ? data.models : EMPTY_LIST;
      }));
      const unique = new Map();
      for (const list of lists) {
        for (const model of list) if (model?.id && !unique.has(model.id)) unique.set(model.id, model);
      }
      return [providerId, [...unique.values()]];
    })).then((entries) => { if (!signal.aborted) setModels(Object.fromEntries(entries)); });
    return () => controller.abort();
  }, [isOpen, connectionIdsByProvider, kindFilter]);

  return models;
}

export default function ModelSelectModal({
  isOpen,
  onClose,
  onSelect,
  onDeselect,
  onSelectBatch,
  onDeselectBatch,
  selectedModel,
  activeProviders = EMPTY_LIST,
  title = "Select Model",
  size = "lg",
  modelAliases = EMPTY_MAP,
  kindFilter = null,
  capFilter = null,
  addedModelValues = EMPTY_LIST,
  closeOnSelect = true,
  allowProviderWildcard = false,
  caseInsensitive = false,
  modelGroups = EMPTY_LIST,
  modelGroupsError = "",
}) {
  // Live-fetched connections on modal open, fallback to activeProviders prop
  const [fetchedConnections, setFetchedConnections] = useState(null);

  const effectiveConnections = fetchedConnections ?? activeProviders;
  const activeConnections = useMemo(() => effectiveConnections.filter((connection) => connection && connection.isActive !== false), [effectiveConnections]);

  const { getCaps } = useModelCaps();
  const [searchQuery, setSearchQuery] = useState("");
  const [combos, setCombos] = useState([]);
  const [providerNodes, setProviderNodes] = useState([]);
  const [customModels, setCustomModels] = useState([]);
  const [modelDisplayNames, setModelDisplayNames] = useState({});
  const [disabledModels, setDisabledModels] = useState({});
  // Cursor and Cline expose the usable catalog per account, so the static catalog is
  // kept only as a fallback: it goes stale quickly and entitlements differ per account.
  // Single map driven by LIVE_CATALOG_PROVIDERS so the constant cannot drift
  // from the memos below; per-provider arrays stay referentially stable unless
  // activeProviders itself changes.
  const liveConnectionIdsByProvider = useMemo(() => {
    const map = Object.fromEntries(LIVE_CATALOG_PROVIDERS.map((id) => [id, []]));
    for (const p of activeConnections) {
      if (p?.id && Object.prototype.hasOwnProperty.call(map, p.provider)) map[p.provider].push(p.id);
    }
    return map;
  }, [activeConnections]);
  const liveModelsByProvider = useLiveProviderModels(isOpen, liveConnectionIdsByProvider, kindFilter);

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = (path, apply) => {
      void loadPickerData(path, signal).then((data) => {
        if (!signal.aborted) apply(data);
      });
    };
    load("/api/providers", (data) => setFetchedConnections(data?.connections ?? null));
    if (!kindFilter && !capFilter) load("/api/combos", (data) => setCombos(data?.combos ?? EMPTY_LIST));
    load("/api/provider-nodes", (data) => setProviderNodes(data?.nodes ?? EMPTY_LIST));
    load("/api/models/custom", (data) => setCustomModels(data?.models ?? EMPTY_LIST));
    load("/api/models/display-name", (data) => setModelDisplayNames(data?.names ?? EMPTY_MAP));
    load("/api/models/disabled", (data) => setDisabledModels(data?.disabled ?? EMPTY_MAP));
    return () => controller.abort();
  }, [isOpen, kindFilter, capFilter]);

  const groupedModels = useMemo(() => isOpen ? buildModelGroups({
    connections: activeConnections,
    allConnections: effectiveConnections,
    kindFilter,
    modelAliases,
    providerNodes,
    customModels,
    modelDisplayNames,
    disabledModels,
    liveModels: liveModelsByProvider,
  }) : EMPTY_MAP, [isOpen, activeConnections, effectiveConnections, kindFilter, modelAliases, providerNodes, customModels, modelDisplayNames, disabledModels, liveModelsByProvider]);

  // Parse search query into structured query (regex, positive tokens, negative tokens)
  const parsedQuery = useMemo(() => parseSearchQuery(searchQuery), [searchQuery]);

  // Filter combos by search query (and hide combos when kindFilter is set — combos are LLM-only by design)
  const filteredCombos = useMemo(() => {
    if (kindFilter || capFilter) return [];
    if (parsedQuery.isEmpty) return combos;
    return combos.filter(c => matchesSearch([c.name, c.displayName].filter(Boolean), parsedQuery));
  }, [combos, parsedQuery, kindFilter, capFilter]);

  const filteredModelGroups = useMemo(() => modelGroups
    .filter((group) => parsedQuery.isEmpty || matchesSearch(group.name, parsedQuery))
    .map((group) => ({ value: `@group/${group.id}`, name: group.name })), [modelGroups, parsedQuery]);
  const selectionKey = useMemo(() => caseInsensitive ? (value) => value.toLowerCase() : (value) => value, [caseInsensitive]);
  const selectedValues = useMemo(() => new Set(addedModelValues.map(selectionKey)), [addedModelValues, selectionKey]);
  const isGroupAdded = (value) => selectedValues.has(selectionKey(value));

  // Filter models by search query (supports substring, regex, and negation !token / -token)
  const filteredGroups = useMemo(() => {
    const filtered = {};
    Object.entries(groupedModels).forEach(([providerId, group]) => {
      let models = group.models;
      // Filter by input-modality capability (vision/pdf/audioInput/videoInput).
      if (capFilter) {
        models = models.filter((m) => (m.caps?.[capFilter] ?? getCaps(m.value)?.[capFilter]) === true);
        if (models.length === 0) return;
      }
      if (!parsedQuery.isEmpty) {
        const providerNameMatches = matchesSearch(group.name, parsedQuery);
        const aliasMatches = allowProviderWildcard && (
          (group.alias && matchesSearch(group.alias, parsedQuery)) ||
          (providerId && matchesSearch(providerId, parsedQuery)) ||
          matchesSearch(`${group.alias}/*`, parsedQuery)
        );

        models = models.filter((m) => {
          if (matchesSearch(m, parsedQuery)) return true;
          // If provider or alias matches, but model doesn't violate negative exclusion terms
          if (providerNameMatches || aliasMatches) {
            if (parsedQuery.negativeTerms.length > 0) {
              return matchesSearch(m, { ...parsedQuery, positiveTerms: [] });
            }
            return true;
          }
          return false;
        });

        if (models.length === 0) return;
      }
      filtered[providerId] = {
        ...group,
        models: [...models].sort((a, b) => Number(selectedValues.has(selectionKey(b.value))) - Number(selectedValues.has(selectionKey(a.value))) || a.name.localeCompare(b.name)),
      };
    });

    return filtered;
  }, [groupedModels, parsedQuery, selectedValues, selectionKey, allowProviderWildcard, capFilter, getCaps]);

  // Visible models available for batch actions (excluding placeholders)
  const visibleModels = useMemo(() => [
    ...Object.values(filteredGroups).flatMap(({ models }) => models.filter((model) => !model.isPlaceholder)),
    ...filteredCombos.map((combo) => ({ id: combo.name, name: combo.displayName || combo.name, value: combo.name })),
    ...filteredModelGroups,
  ], [filteredGroups, filteredCombos, filteredModelGroups]);

  const visibleUnadded = useMemo(() => {
    return visibleModels.filter((model) => !selectedValues.has(selectionKey(model.value)));
  }, [visibleModels, selectedValues, selectionKey]);

  const visibleAdded = useMemo(() => {
    return visibleModels.filter((model) => selectedValues.has(selectionKey(model.value)));
  }, [visibleModels, selectedValues, selectionKey]);

  const handleSelectAllVisible = () => {
    if (visibleUnadded.length === 0) return;
    if (onSelectBatch) {
      onSelectBatch(visibleUnadded);
    } else {
      visibleUnadded.forEach((model) => onSelect(model));
    }
  };

  const handleDeselectAllVisible = () => {
    if (visibleAdded.length === 0) return;
    if (onDeselectBatch) {
      onDeselectBatch(visibleAdded);
    } else if (onDeselect) {
      visibleAdded.forEach((model) => onDeselect(model));
    }
  };

  const handleSelect = (model) => {
    const value = model?.value || model?.name || model;
    const isAdded = typeof value === "string" && selectedValues.has(selectionKey(value));

    if (isAdded && onDeselect) {
      onDeselect(model);
    } else {
      onSelect(model);
    }

    if (closeOnSelect) {
      onClose();
      setSearchQuery("");
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        onClose();
        setSearchQuery("");
      }}
      title={title}
      size={size}
      className="p-4!"
      footer={null}
    >
      {/* Info bar */}
      <div className="flex items-center gap-2 mb-3 px-2.5 py-2 bg-brand-500/8 border border-brand-500/20 rounded-lg text-xs text-text-muted">
        <span className="material-symbols-outlined text-primary shrink-0" style={{ fontSize: "14px" }}>info</span>
        <span>
          {allowProviderWildcard
            ? "Click to add/remove a model, or click a provider name for wildcard (e.g. provider/*). Search supports exclusions (e.g. claude -haiku) and RegEx (/pattern/)."
            : "Click to add, click again to remove. Search supports exclusions (e.g. claude -haiku) and RegEx (/pattern/)."}
        </span>
      </div>
      {modelGroupsError && <p className="mb-2 text-xs text-red-500" role="alert">{modelGroupsError}</p>}

      {/* Search & batch actions */}
      <div className="mb-3 space-y-2">
        <div className="relative">
          <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted text-[16px]">
            search
          </span>
          <input
            type="text"
            placeholder={
              allowProviderWildcard
                ? "Search models (e.g. claude -haiku, oc/*, /regex/)..."
                : "Search models (e.g. claude -haiku, !embed, /regex/)..."
            }
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-8 pr-20 py-1.5 bg-surface border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50"
          />
          <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
            {parsedQuery.isRegex && (
              <span className="text-[10px] px-1 py-0.2 rounded bg-brand-500/10 text-primary font-mono font-medium">
                regex
              </span>
            )}
            {parsedQuery.negativeTerms.length > 0 && !parsedQuery.isRegex && (
              <span className="text-[10px] px-1 py-0.2 rounded bg-amber-500/10 text-amber-500 font-mono font-medium">
                !exclude
              </span>
            )}
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="text-text-muted hover:text-text-main cursor-pointer p-0.5 rounded"
                title="Clear search"
              >
                <span className="material-symbols-outlined text-[14px] leading-none">close</span>
              </button>
            )}
          </div>
        </div>

        {!closeOnSelect && visibleModels.length > 0 && (
          <div className="flex items-center justify-between px-1 text-[11px] text-text-muted">
            <span className="flex items-center gap-1.5">
              <span>{visibleModels.length} {translate(modelGroups.length ? "models and groups" : "models")}</span>
              {addedModelValues.length > 0 && (
                <span className="text-primary font-medium">({addedModelValues.length} {translate("selected")})</span>
              )}
            </span>
            <div className="flex items-center gap-1.5">
              {visibleUnadded.length > 0 && (
                <button
                  type="button"
                  onClick={handleSelectAllVisible}
                  className="px-2 py-0.5 rounded text-[11px] font-medium bg-brand-500/10 text-primary hover:bg-brand-500/20 transition-colors cursor-pointer"
                  title="Select all filtered models"
                >
                  {translate("Select All")} ({visibleUnadded.length})
                </button>
              )}
              {visibleAdded.length > 0 && (
                <button
                  type="button"
                  onClick={handleDeselectAllVisible}
                  className="px-2 py-0.5 rounded text-[11px] font-medium bg-border/40 text-text-muted hover:text-text-main hover:bg-border/60 transition-colors cursor-pointer"
                  title="Deselect all filtered models"
                >
                  {translate("Deselect All")} ({visibleAdded.length})
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Models grouped by provider - compact */}
      <div className="max-h-[400px] overflow-y-auto space-y-3">
        {filteredModelGroups.length > 0 && (
          <div>
            <div className="flex items-center gap-1.5 mb-1.5 sticky top-0 bg-surface py-0.5">
              <span className="material-symbols-outlined text-primary text-[14px]">folder_shared</span>
              <span className="text-xs font-medium text-primary">Model groups</span>
              <span className="text-[10px] text-text-muted">({filteredModelGroups.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {filteredModelGroups.map((group) => (
                <button
                  type="button"
                  key={group.value}
                  onClick={() => handleSelect(group)}
                  aria-pressed={isGroupAdded(group.value)}
                  className={`px-2 py-1 rounded-xl text-xs font-medium transition-all border cursor-pointer flex items-center gap-1 ${isGroupAdded(group.value) ? "bg-primary border-primary text-white hover:bg-primary-hover" : "bg-surface border-border text-text-main hover:border-primary/50 hover:bg-primary/5"}`}
                >
                  {isGroupAdded(group.value) && <span className="material-symbols-outlined leading-none" style={{ fontSize: "10px" }}>check</span>}
                  {group.name}
                </button>
              ))}
            </div>
          </div>
        )}
        {/* Combos section */}
        {filteredCombos.length > 0 && (
          <div>
            <div className="flex items-center gap-1.5 mb-1.5 sticky top-0 bg-surface py-0.5">
              <span className="material-symbols-outlined text-primary text-[14px]">layers</span>
              <span className="text-xs font-medium text-primary">Combos</span>
              <span className="text-[10px] text-text-muted">({filteredCombos.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {filteredCombos.map((combo) => {
                const isSelected = selectedModel === combo.name;
                return (
                  <button
                    key={combo.id}
                    type="button"
                    onClick={() => handleSelect({ id: combo.name, name: combo.displayName || combo.name, value: combo.name })}
                    title={`Routing ID: ${combo.name}`}
                    className={`
                      px-2 py-1 rounded-xl text-xs font-medium transition-all border hover:cursor-pointer flex items-center gap-1
                      ${isSelected
                        ? "bg-brand-500/10 text-primary border-brand-500/40"
                        : selectedValues.has(selectionKey(combo.name))
                          ? "bg-brand-500/10 border-brand-500/40 text-primary hover:bg-brand-500/15"
                          : "bg-surface border-border text-text-main hover:border-brand-500/50 hover:bg-brand-500/5"
                      }
                    `}
                  >
                    {selectedValues.has(selectionKey(combo.name)) && (
                      <span className="material-symbols-outlined leading-none" style={{ fontSize: "10px" }}>check</span>
                    )}
                    <span>{combo.displayName || combo.name}</span>
                    {combo.displayName && <code className="text-[9px] font-normal opacity-70">{combo.name}</code>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Provider models */}
        {Object.entries(filteredGroups).map(([providerId, group]) => {
          const wildcardValue = `${group.alias || providerId}/*`;
          const isWildcardAdded = allowProviderWildcard && selectedValues.has(selectionKey(wildcardValue));

          return (
            <div key={providerId}>
              {/* Provider header */}
              <div className="flex items-center gap-1.5 mb-1.5 sticky top-0 bg-surface py-0.5 z-10">
                <ProviderIcon
                  src={group.isCustom ? undefined : `/providers/${providerId}.png`}
                  alt={group.name}
                  size={14}
                  fallbackText={(group.name || providerId).slice(0, 2).toUpperCase()}
                  fallbackColor={group.color}
                />
                {allowProviderWildcard ? (
                  <button
                    type="button"
                    onClick={() => handleSelect({ value: wildcardValue, name: wildcardValue })}
                    title={isWildcardAdded ? `${translate("Click to remove wildcard")} ${wildcardValue}` : `${translate("Click to allow all models from")} ${group.name} (${wildcardValue})`}
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium transition-all cursor-pointer border ${
                      isWildcardAdded
                        ? "bg-brand-500/10 text-primary border-brand-500/40 shadow-2xs hover:bg-brand-500/90"
                        : "text-primary border-transparent hover:bg-brand-500/10 hover:border-brand-500/20"
                    }`}
                  >
                    {isWildcardAdded && (
                      <span className="material-symbols-outlined leading-none text-[12px]">check</span>
                    )}
                    <span>{group.name}</span>
                    <span className={`text-[10px] font-mono px-1 py-0.2 rounded ${isWildcardAdded ? "bg-white/20 text-white" : "text-text-muted bg-sidebar border border-border/50"}`}>
                      {wildcardValue}
                    </span>
                  </button>
                ) : (
                  <span className="text-xs font-medium text-primary">
                    {group.name}
                  </span>
                )}
                <span className="text-[10px] text-text-muted">
                  ({group.models.length})
                </span>
              </div>

            <div className="flex flex-wrap gap-1.5">
              {group.models.map((model) => {
                const isSelected = selectedModel === model.value;
                const isPlaceholder = model.isPlaceholder;
                const isAdded = selectedValues.has(selectionKey(model.value));
                const caps = isPlaceholder ? null : getCaps(model.value);
                return (
                  <button
                    key={model.value}
                    type="button"
                    onClick={() => handleSelect(model)}
                    title={isPlaceholder ? "Select to pre-fill, then edit model ID in the input" : `Routing ID: ${model.value}`}
                    className={`
                      px-2 py-1 rounded-xl text-xs font-medium transition-all border hover:cursor-pointer
                      ${isPlaceholder
                        ? "border-dashed border-border text-text-muted hover:border-brand-500/50 hover:text-primary bg-surface italic"
                        : isSelected
                          ? "bg-brand-500/10 text-primary border-brand-500/40"
                          : isAdded
                            ? "bg-brand-500/10 border-brand-500/40 text-primary hover:bg-brand-500/15"
                            : "bg-surface border-border text-text-main hover:border-brand-500/50 hover:bg-brand-500/5"
                      }
                    `}
                  >
                    <span className="flex items-center gap-1">
                      {isAdded && !isPlaceholder && (
                        <span className="material-symbols-outlined leading-none" style={{ fontSize: "10px" }}>check</span>
                      )}
                      {isPlaceholder ? (
                        <>
                          <span className="material-symbols-outlined text-[11px]">edit</span>
                          {model.name}
                        </>
                      ) : (
                        <>
                          {model.name}
                          {model.isCustom && <span className="text-[9px] opacity-60 font-normal">custom</span>}
                          <CapacityBadges caps={model.caps || caps} />
                          <CompactionBadge capability={caps?.compaction} />
                        </>
                      )}
                      {!isPlaceholder && model.name !== model.value && (
                        <code className="max-w-52 truncate text-[9px] font-normal opacity-60">{model.value}</code>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {Object.keys(filteredGroups).length === 0 && filteredCombos.length === 0 && filteredModelGroups.length === 0 && (
        <div className="text-center py-4 text-text-muted">
          <span className="material-symbols-outlined text-2xl mb-1 block">
            search_off
          </span>
          <p className="text-xs">No models found</p>
        </div>
      )}
      </div>
    </Modal>
  );
}

ModelSelectModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
  onDeselect: PropTypes.func,
  onSelectBatch: PropTypes.func,
  onDeselectBatch: PropTypes.func,
  selectedModel: PropTypes.string,
  activeProviders: PropTypes.arrayOf(
    PropTypes.shape({
      provider: PropTypes.string.isRequired,
    })
  ),
  title: PropTypes.string,
  size: PropTypes.string,
  modelAliases: PropTypes.object,
  kindFilter: PropTypes.string,
  capFilter: PropTypes.string,
  addedModelValues: PropTypes.arrayOf(PropTypes.string),
  closeOnSelect: PropTypes.bool,
  allowProviderWildcard: PropTypes.bool,
  caseInsensitive: PropTypes.bool,
  modelGroups: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.string.isRequired, name: PropTypes.string.isRequired })),
  modelGroupsError: PropTypes.string,
};
