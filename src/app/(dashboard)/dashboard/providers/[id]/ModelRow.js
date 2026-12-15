import { useState } from "react";
import PropTypes from "prop-types";
import { CapacityBadges } from "@/shared/components";
import { ModelCompaction } from "./ModelCompaction";

export default function ModelRow({ model, fullModel, alias, copied, onCopy, testStatus, isCustom, isFree, onDeleteAlias, onTest, isTesting, onDisable, onRename, caps, thinkingSuffix, onConfigure, upstreamProvider }) {
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [nameError, setNameError] = useState("");
  const [savingName, setSavingName] = useState(false);
  const currentName = model.displayName || model.name || model.id;

  const saveDisplayName = async (value) => {
    if (savingName) return;
    const displayName = value?.trim() || null;
    if (displayName && displayName.length > 128) {
      setNameError("Display name must be 128 characters or fewer");
      return;
    }
    setSavingName(true);
    setNameError("");
    try {
      await onRename(displayName);
      setEditingName(false);
    } catch (error) {
      setNameError(error?.message || "Failed to update display name");
    } finally {
      setSavingName(false);
    }
  };
  const displayModel = thinkingSuffix ? `${fullModel}(${thinkingSuffix})` : fullModel;
  const borderColor = testStatus === "ok"
    ? "border-green-500/40"
    : testStatus === "error"
    ? "border-red-500/40"
    : "border-border";

  const iconColor = testStatus === "ok"
    ? "#22c55e"
    : testStatus === "error"
    ? "#ef4444"
    : undefined;

  return (
    <div className={`group w-full sm:w-auto min-w-0 max-w-full rounded-lg border px-3 py-2 ${borderColor} hover:bg-sidebar/50`}>
      <div className="flex min-w-0 items-start gap-2 sm:items-center">
        <span
          className="material-symbols-outlined shrink-0 text-base mt-0.5 sm:mt-0"
          style={iconColor ? { color: iconColor } : undefined}
        >
          {testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <code className="w-fit max-w-full break-all rounded bg-sidebar px-1.5 py-0.5 font-mono text-xs text-text-muted sm:max-w-[360px] sm:truncate">{displayModel}</code>
          <span className="flex min-w-0 items-center text-[9px] gap-1 pl-1">
            {editingName ? (
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                <input
                  value={draftName}
                  onChange={(event) => setDraftName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") saveDisplayName(draftName);
                    if (event.key === "Escape") { setEditingName(false); setNameError(""); }
                  }}
                  placeholder={model.name || model.id}
                  maxLength={128}
                  aria-label={`Display name for ${model.id}`}
                  disabled={savingName}
                  className="min-w-20 flex-1 rounded-lg px-2 py-1 text-base not-italic lg-inset focus:outline-none focus:ring-2 focus:ring-brand-500/25 sm:text-xs"
                  autoFocus
                />
                <button type="button" onClick={() => saveDisplayName(draftName)} disabled={savingName} className="text-[10px] text-primary" title="Save display name">Save</button>
                <button type="button" onClick={() => saveDisplayName(null)} disabled={savingName} className="text-[10px] text-text-muted" title="Reset to default name">Reset</button>
                <button type="button" onClick={() => { setEditingName(false); setNameError(""); }} disabled={savingName} className="text-[10px] text-text-muted">Cancel</button>
              </span>
            ) : (
              <span className="break-all text-xs italic text-text-muted/80 sm:truncate">{currentName}</span>
            )}
            {nameError && <span role="alert" className="text-[10px] text-red-500">{nameError}</span>}
            {isFree && <span className="shrink-0 rounded bg-green-500/10 px-1.5 py-0.5 font-semibold text-green-700 dark:text-green-400">FREE</span>}
            {upstreamProvider && <span className="break-all text-primary" title="Upstream provider override">({upstreamProvider})</span>}
            <CapacityBadges caps={caps} colorOverride="text-text-muted/70" size={12} />
          </span>
          <ModelCompaction modelId={model.id} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          {onRename && !editingName && (
            <button
              type="button"
              onClick={() => { setDraftName(model.displayName || ""); setNameError(""); setEditingName(true); }}
              aria-label={`Edit display name for ${model.id}`}
              title="Edit display name"
              className="rounded p-0.5 text-text-muted hover:bg-sidebar hover:text-primary"
            >
              <span className="material-symbols-outlined text-sm" aria-hidden="true">edit</span>
            </button>
          )}
          {onConfigure && (
            <button type="button" onClick={onConfigure} aria-label={`Configure upstream provider for ${model.id}`} title="Configure upstream provider" className="rounded p-0.5 text-text-muted hover:bg-sidebar hover:text-primary">
              <span className="material-symbols-outlined text-sm" aria-hidden="true">settings</span>
            </button>
          )}
          {onTest && (
            <div className="relative shrink-0 group/btn">
              <button
                type="button"
                aria-label={`Test ${displayModel}`}
                onClick={onTest}
                disabled={isTesting}
                className={`rounded p-0.5 text-text-muted transition-opacity hover:bg-sidebar hover:text-primary ${isTesting ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"}`}
              >
                <span className="material-symbols-outlined text-base" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
                  {isTesting ? "progress_activity" : "science"}
                </span>
              </button>
              <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                {isTesting ? "Testing..." : "Test"}
              </span>
            </div>
          )}
          <div className="relative shrink-0 group/btn">
            <button
              type="button"
              aria-label={`Copy ${displayModel}`}
              onClick={() => onCopy(displayModel, `model-${model.id}`)}
              className="rounded p-0.5 text-text-muted hover:bg-sidebar hover:text-primary"
            >
              <span className="material-symbols-outlined text-base">
                {copied === `model-${model.id}` ? "check" : "content_copy"}
              </span>
            </button>
            <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
              {copied === `model-${model.id}` ? "Copied!" : "Copy"}
            </span>
          </div>
          {isCustom ? (
            <button
              type="button"
              aria-label={`Remove ${displayModel}`}
              onClick={onDeleteAlias}
              className="rounded p-0.5 text-text-muted opacity-100 transition-opacity hover:bg-red-500/10 hover:text-red-500 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
              title="Remove custom model"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          ) : onDisable ? (
            <button
              type="button"
              aria-label={`Disable ${displayModel}`}
              onClick={onDisable}
              className="rounded p-0.5 text-text-muted opacity-100 transition-opacity hover:bg-red-500/10 hover:text-red-500 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
              title="Disable this model"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

ModelRow.propTypes = {
  model: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string,
    displayName: PropTypes.string,
  }).isRequired,
  fullModel: PropTypes.string.isRequired,
  alias: PropTypes.string,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  onConfigure: PropTypes.func,
  upstreamProvider: PropTypes.string,
  onDeleteAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onDisable: PropTypes.func,
  onRename: PropTypes.func,
  caps: PropTypes.object,
  thinkingSuffix: PropTypes.string,
};
