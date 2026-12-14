"use client";

import PropTypes from "prop-types";
import { Input, SegmentedControl, Select } from "@/shared/components";
import styles from "./KeyEditor.module.css";
import { KEY_LIMIT_DEFAULT_RESET, KEY_LIMIT_MAX, KEY_LIMIT_RESETS, KEY_LIMIT_TYPES } from "@/shared/constants/apiKeys.js";

export const emptyLimit = { type: "usd", value: "", reset: KEY_LIMIT_DEFAULT_RESET, mode: "weighted" };
const modes = [
  { value: "weighted", label: "Weighted" },
  { value: "hard", label: "Hard cap" },
];
const budgetModes = [modes[0], { value: "hard", label: "Global hard cap" }];
const budgetTypes = [
  { value: "none", label: "No limit" },
  { value: "usd", label: "USD" },
  { value: "tokens", label: "Tokens" },
];

export function QuotaLimitFields({ row, update, global = false }) {
  const tokens = row.type === "tokens";
  return (
    <>
      <Select label="Mode" options={global ? budgetModes : modes} value={row.mode ?? "weighted"} onChange={(e) => update({ mode: e.target.value })} />
      {!global && <Select label="Unit" options={KEY_LIMIT_TYPES} value={row.type} onChange={(e) => update({ type: e.target.value, value: "" })} />}
      <Input
        required label={global ? (tokens ? "Amount (tokens)" : "Amount (USD)") : "Amount"} type="number" inputMode={tokens ? "numeric" : "decimal"}
        placeholder={tokens ? "1000000" : "10.00"}
        min={tokens ? 1 : 0} max={KEY_LIMIT_MAX[row.type]} step={tokens ? 1 : "any"}
        value={row.value} onChange={(e) => update({ value: e.target.value })}
      />
      <Select label="Resets" options={KEY_LIMIT_RESETS} value={row.reset} onChange={(e) => update({ reset: e.target.value })} />
    </>
  );
}

export default function KeyLimitFields({ value, onChange, weightSource }) {
  const changeType = (type) => {
    if (type === "none") onChange(null);
    else if (type !== value?.type) onChange({ ...(value || emptyLimit), type, value: "" });
  };
  return (
    <section className="@container space-y-3 rounded-2xl border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Key budget · All models</h3>
        <SegmentedControl
          size="sm" ariaLabel="Usage limit type" options={budgetTypes}
          value={value?.type ?? "none"} onChange={changeType} className={styles.segments}
        />
      </div>
      {value && (
        <>
          <div className={styles.details}>
            <QuotaLimitFields global row={value} update={(patch) => onChange({ ...value, ...patch })} />
          </div>
          <p className="break-words text-xs leading-relaxed text-text-muted">
            {value.mode === "hard" ? (
              "Counts all billed usage in the current period, including earlier usage. Once exhausted, this cap blocks every model even if other quotas remain."
            ) : (
              <>
                {weightSource && `Weight ${weightSource.baseWeight} from ${weightSource.name}. `}
                This budget can share charges with other weighted quotas or fall back to a lower weight. Choose a global hard cap to limit total usage.
              </>
            )}
          </p>
        </>
      )}
    </section>
  );
}

const limitShape = PropTypes.shape({
  mode: PropTypes.oneOf(["weighted", "hard"]),
  type: PropTypes.string.isRequired,
  value: PropTypes.oneOfType([PropTypes.string, PropTypes.number]).isRequired,
  reset: PropTypes.string.isRequired,
});
QuotaLimitFields.propTypes = {
  row: limitShape.isRequired,
  update: PropTypes.func.isRequired,
  global: PropTypes.bool,
};
KeyLimitFields.propTypes = {
  value: limitShape,
  onChange: PropTypes.func.isRequired,
  weightSource: PropTypes.object,
};
