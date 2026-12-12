"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import PropTypes from "prop-types";
import Link from "next/link";
import { Button, ModelSelectModal, SegmentedControl } from "@/shared/components";
import { KEY_ACCESS_MAX_ENTRIES } from "@/shared/constants/keyAccess.js";
import { normalizeAllowList } from "@/shared/utils/keyAccess.js";
import { updateSelection } from "./keyAccessDraft";
import styles from "./KeyEditor.module.css";

const SCOPES = [
  { value: "all", label: "All models" },
  { value: "selected", label: "Selected only" },
];

export function KeyAccessSummary({ access, onEdit }) {
  const count = access?.allow?.length || 0;
  const denied = access?.restricted && count === 0;
  return (
    <button
      type="button"
      className={`text-xs hover:underline ${denied ? "font-medium text-danger" : "text-text-muted hover:text-text-main"}`}
      onClick={onEdit}
      title={count ? access.allow.join(", ") : "Edit model access"}
    >
      {!access?.restricted ? "All models" : denied ? "No models allowed" : `Selected only · ${count}`}
    </button>
  );
}

// The picker, group links and expansions all edit the same unsaved draft.
export default function KeyAccessControls({ access, onChange, pickerOpen, setPickerOpen, expandingGroup, setExpandingGroup }) {
  const [modelAliases, setModelAliases] = useState({});
  const [groups, setGroups] = useState([]);
  const [groupError, setGroupError] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const groupRequest = useRef(null);

  const loadGroups = useCallback(async () => {
    groupRequest.current?.abort();
    const controller = new AbortController();
    groupRequest.current = controller;
    setGroupError("");
    try {
      const response = await fetch("/api/key-model-groups", { signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load groups.");
      if (controller.signal.aborted) return;
      setGroups(data.groups);
      return data.groups;
    } catch (error) {
      if (controller.signal.aborted) return;
      setGroupError(error.message || "Could not load groups.");
      return null;
    }
  }, []);

  useEffect(() => {
    if (access.restricted) void loadGroups();
    return () => groupRequest.current?.abort();
  }, [access.restricted, loadGroups]);

  const openPicker = async (kind) => {
    setSelectionError("");
    setPickerOpen(kind);
    if (kind === "llm") void loadGroups();
    try {
      const response = await fetch("/api/models/alias");
      if (response.ok) setModelAliases((await response.json()).aliases || {});
    } catch (error) {
      console.log("Error loading picker data:", error);
    }
  };

  const setAllow = (allow) => {
    if (allow.length > KEY_ACCESS_MAX_ENTRIES) {
      setSelectionError(`A key can have at most ${KEY_ACCESS_MAX_ENTRIES} allowed entries.`);
      return;
    }
    setSelectionError("");
    onChange({ restricted: true, allow });
  };
  const select = (models, selected) => setAllow(updateSelection(access.allow, models, selected));

  const expandGroup = async (token) => {
    setSelectionError("");
    setExpandingGroup(true);
    // Copy the current membership, not a stale snapshot from when the editor opened.
    const current = await loadGroups();
    if (current === undefined) return; // Cancelled along with the editor.
    setExpandingGroup(false);
    if (!current) return;
    const group = current.find((item) => `@group/${item.id}`.toLowerCase() === token.toLowerCase());
    if (!group) return setSelectionError("Cannot expand a group that no longer exists. Detach it instead.");
    setAllow(normalizeAllowList([...access.allow.filter((entry) => entry !== token), ...group.allow]));
  };

  return (
    <fieldset disabled={expandingGroup} className="flex min-w-0 flex-col gap-3 border-t border-border pt-4" data-testid="key-access">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-text-main">Model access</span>
        <SegmentedControl
          size="sm"
          ariaLabel="Model access"
          options={SCOPES}
          value={access.restricted ? "selected" : "all"}
          onChange={(scope) => {
            setSelectionError("");
            onChange({ ...access, restricted: scope === "selected" });
          }}
          className={styles.segments}
        />
      </div>
      {access.restricted && (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            {access.allow.length === 0 && (
              <p role="status" className="w-full text-xs text-warning">
                No combos, models, providers or groups selected. This key will not be able to make requests.
              </p>
            )}
            {access.allow.map((entry) => {
              const isGroup = entry.toLowerCase().startsWith("@group/");
              const group = isGroup && groups.find((item) => `@group/${item.id}`.toLowerCase() === entry.toLowerCase());
              const label = group?.name || entry;
              return (
                <span key={entry} className="flex max-w-full items-center gap-1 rounded-xl bg-brand-500/10 pl-2.5 text-xs text-text-main">
                  <span className="min-w-0 break-all font-mono">
                    {isGroup ? `Group: ${label}` : entry}
                    {group && <span className="text-text-muted"> ({group.allow.length ? group.allow.join(", ") : "No entries"})</span>}
                  </span>
                  {group && (
                    <button type="button" className="shrink-0 text-primary" aria-label={`Expand ${label}`} onClick={() => expandGroup(entry)}>Expand</button>
                  )}
                  <button
                    type="button"
                    onClick={() => select([{ value: entry }], false)}
                    className="grid size-7 shrink-0 place-items-center rounded-full text-text-muted hover:text-danger"
                    aria-label={`${isGroup ? "Detach" : "Remove"} ${label}`}
                  >
                    <span aria-hidden="true" className="material-symbols-outlined text-[16px]">close</span>
                  </button>
                </span>
              );
            })}
            <Button size="sm" variant="secondary" icon="add" onClick={() => openPicker("llm")}>
              Add combo, model, or group
            </Button>
            <Button size="sm" variant="secondary" icon="add" onClick={() => openPicker("realtime")}>
              Add realtime model
            </Button>
          </div>
          <p className="text-xs text-text-muted">
            Groups stay linked to their current entries. Expand to detach and copy their entries.{" "}
            <Link href="/dashboard/model-groups" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Manage model groups</Link>
          </p>
          {expandingGroup && <p role="status" className="text-xs text-text-muted">Expanding group...</p>}
          {(selectionError || groupError) && <p role="alert" className="text-xs text-danger">{selectionError || groupError}</p>}
        </>
      )}
      {/* Keep the picker outside the inert, scrollable editor panel. */}
      {pickerOpen && createPortal(
        <ModelSelectModal
          isOpen
          onClose={() => setPickerOpen(null)}
          onSelect={(model) => select([model], true)}
          onDeselect={(model) => select([model], false)}
          onSelectBatch={(models) => select(models, true)}
          onDeselectBatch={(models) => select(models, false)}
          modelAliases={modelAliases}
          title={pickerOpen === "realtime" ? "Allowed realtime models" : "Allowed combos and models"}
          kindFilter={pickerOpen === "realtime" ? "realtime" : null}
          addedModelValues={access.allow}
          modelGroups={pickerOpen === "realtime" ? undefined : groups}
          modelGroupsError={selectionError || (pickerOpen === "llm" ? groupError : "")}
          closeOnSelect={false}
          allowProviderWildcard={pickerOpen !== "realtime"}
          caseInsensitive
        />,
        document.body
      )}
    </fieldset>
  );
}

const accessShape = PropTypes.shape({
  restricted: PropTypes.bool.isRequired,
  allow: PropTypes.arrayOf(PropTypes.string).isRequired,
});
KeyAccessSummary.propTypes = { access: accessShape, onEdit: PropTypes.func.isRequired };
KeyAccessControls.propTypes = {
  access: accessShape.isRequired,
  onChange: PropTypes.func.isRequired,
  pickerOpen: PropTypes.oneOf(["llm", "realtime"]),
  setPickerOpen: PropTypes.func.isRequired,
  expandingGroup: PropTypes.bool.isRequired,
  setExpandingGroup: PropTypes.func.isRequired,
};
