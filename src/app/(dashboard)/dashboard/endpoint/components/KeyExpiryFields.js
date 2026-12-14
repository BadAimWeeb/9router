"use client";

import PropTypes from "prop-types";
import { Input, Select } from "@/shared/components";
import { KEY_EXPIRY_PRESETS } from "@/shared/constants/apiKeys.js";
import styles from "./KeyEditor.module.css";

const pad = (n) => String(n).padStart(2, "0");
const toDateInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function expiryFormFromKey(key) {
  const expires = key?.expiresAt ? new Date(key.expiresAt) : null;
  return {
    expiry: expires ? "custom" : "never",
    customDate: expires ? toDateInput(expires) : "",
    originalExpiresAt: key?.expiresAt || null,
  };
}

// Keep the exact original timestamp unless the user picks a different day.
export function expiryFromForm(form) {
  const preset = KEY_EXPIRY_PRESETS.find((p) => p.value === form.expiry);
  if (preset?.days) return new Date(Date.now() + preset.days * 86400000).toISOString();
  if (form.expiry !== "custom" || !form.customDate) return null;
  const original = form.originalExpiresAt ? new Date(form.originalExpiresAt) : null;
  if (original && toDateInput(original) === form.customDate) return form.originalExpiresAt;
  const [y, m, d] = form.customDate.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
}

export function expiryFormError(form) {
  if (form.expiry !== "custom") return null;
  const expires = expiryFromForm(form);
  if (!expires) return "Pick an expiry date.";
  if (expires !== form.originalExpiresAt && new Date(expires) <= new Date()) return "Expiry date must be in the future.";
  return null;
}

export default function KeyExpiryFields({ value, onChange, idPrefix }) {
  const expires = expiryFromForm(value);
  return (
    <div className={styles.fields}>
      <Select
        id={`${idPrefix}-expiry`}
        label="Expires"
        options={KEY_EXPIRY_PRESETS}
        value={value.expiry}
        onChange={(e) => onChange({ ...value, expiry: e.target.value })}
      />
      {value.expiry === "custom" && (
        <Input
          id={`${idPrefix}-expiry-date`}
          label="Expiry date"
          type="date"
          min={toDateInput(new Date())}
          value={value.customDate}
          onChange={(e) => onChange({ ...value, customDate: e.target.value })}
        />
      )}
      {expires && (
        <p className="col-span-full text-xs text-text-muted">
          Expires {new Date(expires).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.
        </p>
      )}
    </div>
  );
}

KeyExpiryFields.propTypes = {
  value: PropTypes.shape({
    expiry: PropTypes.string.isRequired,
    customDate: PropTypes.string.isRequired,
    originalExpiresAt: PropTypes.string,
  }).isRequired,
  onChange: PropTypes.func.isRequired,
  idPrefix: PropTypes.string.isRequired,
};
