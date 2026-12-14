"use client";

// The badge stays next to the name even when budget details wrap on mobile.
import PropTypes from "prop-types";
import Tooltip from "@/shared/components/Tooltip";
import { KEY_LIMIT_WARN_RATIO } from "@/shared/constants/apiKeys.js";
import { formatLimitAmount } from "@/shared/utils/keyLimits.js";

const formatTime = (iso) => new Date(iso).toLocaleString(undefined, {
  dateStyle: "medium", timeStyle: "short",
});

export function KeyLimitBadge({ status }) {
  if (!status?.expired && !(status?.blocked && status.limit.mode === "hard")) return null;
  return (
    <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[10px] font-medium text-red-600 dark:text-red-400">
      {status.expired ? "Expired" : "Cap reached"}
    </span>
  );
}

export function KeyLimitMeter({ status }) {
  if (!status) return <span className="text-text-muted">None</span>;
  const { limit, used, ratio, resetsAt, expiresAt, expired } = status;
  const pct = limit ? Math.min(100, Math.round(ratio * 100)) : 0;
  const barColor = ratio >= 1 ? "bg-red-500" : ratio >= KEY_LIMIT_WARN_RATIO ? "bg-amber-500" : "bg-primary";
  const reset = resetsAt ? `Resets ${formatTime(resetsAt)}` : "No reset";
  const expiry = expiresAt && `${expired ? "Expired" : "Expires"} ${formatTime(expiresAt)}`;
  const timing = limit && expiry ? `${reset} · ${expiry}` : expiry || reset;

  return (
    <div className="min-w-0 flex-1 space-y-1">
      <div className="flex items-center gap-1">
        <span className="min-w-0 break-words tabular-nums">
          {limit ? `${formatLimitAmount(limit.type, used, { unit: false })} / ${formatLimitAmount(limit.type, limit.value)}` : "None"}
        </span>
        <Tooltip text={timing}>
          <span role="img" tabIndex={0} aria-label={timing} className="material-symbols-outlined cursor-help rounded-full text-[15px] text-text-muted focus-visible:ring-2 focus-visible:ring-primary/40">info</span>
        </Tooltip>
      </div>
      {limit && (
        <div
          role="progressbar"
          aria-label="Quota usage"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="h-1.5 overflow-hidden rounded-full bg-black/5 dark:bg-white/10"
        >
          <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

const statusShape = PropTypes.shape({
  expired: PropTypes.bool,
  blocked: PropTypes.bool,
  expiresAt: PropTypes.string,
  limit: PropTypes.shape({ type: PropTypes.string, value: PropTypes.number, reset: PropTypes.string, mode: PropTypes.string }),
  used: PropTypes.number,
  ratio: PropTypes.number,
  resetsAt: PropTypes.string,
});
KeyLimitBadge.propTypes = { status: statusShape };
KeyLimitMeter.propTypes = { status: statusShape };
