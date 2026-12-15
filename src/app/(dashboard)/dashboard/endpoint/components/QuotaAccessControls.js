"use client";

// Per-key upstream quota visibility on /api/quota and /api/v1/key.
// "none" (default) denies access; "full" shows real connection
// names/emails; "anonymized-account" replaces identities with stable one-way
// labels; "anonymized-aggregate" additionally merges same-provider
// connections into provider-level totals when possible.
import { useState } from "react";
import { AI_PROVIDERS, resolveProviderId, USAGE_SUPPORTED_PROVIDERS, USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers";
import PropTypes from "prop-types";
import {
  QUOTA_ACCESS_NONE,
  QUOTA_ACCESS_FULL,
  QUOTA_ACCESS_ACCOUNT,
  QUOTA_ACCESS_AGGREGATE,
  QUOTA_ACCESS_MODES,
} from "@/shared/utils/quotaAccess";

const providerName = id => AI_PROVIDERS[id]?.name || id;
const providers = [...new Set([...USAGE_SUPPORTED_PROVIDERS, ...USAGE_APIKEY_PROVIDERS])]
  .sort((a, b) => providerName(a).localeCompare(providerName(b)));
const selectStyle = "max-w-full rounded-xl border border-black/10 bg-bg-primary px-2 py-0.5 text-xs dark:border-white/10";

export default function QuotaAccessControls({ apiKey, onChange }) {
  const mode = apiKey.quotaAccess || QUOTA_ACCESS_NONE;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selected = apiKey.quotaProviders;
  const save = async changes => {
    setSaving(true);
    setError("");
    try {
      await onChange(changes);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <fieldset disabled={saving} className="mt-2 min-w-0 space-y-2 text-xs" data-testid="key-quota-access">
      <label className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-text-muted">Upstream quota view:</span>
        <select
          value={mode}
          onChange={(e) => save({ quotaAccess: e.target.value })}
          className={selectStyle}
          title="Provider account information visible to this key on /api/v1/key and /api/quota"
        >
          <option value={QUOTA_ACCESS_NONE}>None</option>
          <option value={QUOTA_ACCESS_FULL}>Full</option>
          <option value={QUOTA_ACCESS_ACCOUNT}>Anonymized (account)</option>
          <option value={QUOTA_ACCESS_AGGREGATE}>Anonymized (aggregate)</option>
        </select>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="text-text-muted">Quota providers:</span>
        <select className={selectStyle} value={selected == null ? "inherit" : "selected"}
          onChange={e => save({ quotaProviders: e.target.value === "inherit" ? null : [] })}>
          <option value="inherit">Follow model access</option>
          <option value="selected">Selected providers only</option>
        </select>
      </label>
      {selected != null && <>
        <div className="flex flex-wrap items-center gap-2">
          {selected.map(id => (
            <button key={id} type="button" aria-label={`Remove ${providerName(resolveProviderId(id))} from quota view`}
              className="rounded-lg border border-border px-2 py-1 hover:text-red-500"
              onClick={() => save({ quotaProviders: selected.filter(value => value !== id) })}>
              {providerName(resolveProviderId(id))} ×
            </button>
          ))}
          <select aria-label="Add quota provider" className={selectStyle} value=""
            onChange={e => save({ quotaProviders: [...selected, e.target.value] })}>
            <option value="" disabled>Add provider…</option>
            {providers.filter(id => !selected.some(value => resolveProviderId(value) === id)).map(id => (
              <option key={id} value={id}>{providerName(id)}</option>
            ))}
          </select>
        </div>
        <p className="text-text-muted">
          {mode === QUOTA_ACCESS_NONE ? "Upstream quota view is off." : selected.length === 0 ? "No upstream quotas are shared." : "Only these providers’ quotas are shared, even if their models are blocked."}{" "}
          This list does not grant model access.
        </p>
      </>}
      {error && <p role="alert" className="text-red-500">{error}</p>}
    </fieldset>
  );
}

QuotaAccessControls.propTypes = {
  apiKey: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string,
    quotaAccess: PropTypes.oneOf(QUOTA_ACCESS_MODES),
    quotaProviders: PropTypes.arrayOf(PropTypes.string),
  }).isRequired,
  onChange: PropTypes.func.isRequired,
};
