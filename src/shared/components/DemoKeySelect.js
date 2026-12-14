"use client";

import { useEffect, useState } from "react";
import Select from "./Select";
import { isKeyExpired } from "@/shared/utils/keyLimits.js";

const DEFAULT_KEY = "9router:example-key-id";

function savedKeyId() {
  try { return window.localStorage.getItem(DEFAULT_KEY); } catch { return null; }
}

export function useDemoKey(apiKeys) {
  const [loaded, setLoaded] = useState([]);
  const [keyId, setKeyId] = useState(savedKeyId);
  const [visibleId, setVisibleId] = useState(null);
  useEffect(() => {
    if (apiKeys) return;
    const controller = new AbortController();
    fetch("/api/keys", { cache: "no-store", signal: controller.signal })
      .then(response => response.json())
      .then(data => setLoaded(data.keys || []))
      .catch(() => {});
    return () => controller.abort();
  }, [apiKeys]);

  const active = (apiKeys || loaded).filter(key => key.isActive && key.key && !isKeyExpired(key));
  const demo = active.find(key => key.id === keyId);
  const reveal = !!demo && visibleId === demo.id;
  function changeKey(event) {
    const id = event.target.value;
    setKeyId(id);
    setVisibleId(null);
    try {
      if (id === "env") window.localStorage.removeItem(DEFAULT_KEY);
      else window.localStorage.setItem(DEFAULT_KEY, id);
    } catch { /* The selection still works when browser storage is restricted. */ }
  }
  return { active, demo, changeKey, reveal, setReveal: show => setVisibleId(show ? demo?.id : null) };
}

export default function DemoKeySelect({ selection }) {
  const { active, demo, changeKey, reveal, setReveal } = selection;
  const options = [
    { value: "env", label: "Use NINEROUTER_API_KEY (no key included)" },
    ...active.map(key => ({ value: key.id, label: `${key.name} · ••••${key.key.slice(-4)}` })),
  ];
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Select label="Default demo key" options={options} value={demo?.id || "env"} onChange={changeKey}
        hint="Shared by curl, omp and pi examples in this browser. Only the key ID is saved." />
      {demo && (
        <div className="flex items-center justify-between gap-3 text-xs text-amber-700 dark:text-amber-400">
          <span>Copied examples include the real key. Only use them with a trusted endpoint.</span>
          <button type="button" className="shrink-0 font-medium underline" onClick={() => setReveal(!reveal)}>{reveal ? "Hide key" : "Show key"}</button>
        </div>
      )}
    </div>
  );
}

export function useCurlExample({ allowOverride = false } = {}) {
  const selection = useDemoKey();
  const [override, setOverride] = useState("");
  const apiKey = override || selection.demo?.key || "";
  // Escape literal credentials in the double-quoted Authorization header only.
  const curlKey = apiKey ? apiKey.replace(/["$`\\]/g, "\\$&") : "$NINEROUTER_API_KEY";
  const preview = command => apiKey && (override || !selection.reveal)
    ? command.replace(`Authorization: Bearer ${curlKey}`, "Authorization: Bearer ••••••••") : command;
  const picker = (
    <div className="flex min-w-0 flex-col gap-2">
      <DemoKeySelect selection={selection} />
      {allowOverride && <input type="password" aria-label="One-time API key" autoComplete="off" value={override}
        onChange={event => setOverride(event.target.value)} placeholder="Optional one-time key (overrides default)"
        className="lg-inset w-full rounded-xl px-3 py-2 text-sm font-mono" />}
      {override ? <p className="text-xs text-text-muted">Run and Copy use the one-time key. Clear it to use the default.</p>
        : !apiKey && <p className="text-xs text-text-muted">Set NINEROUTER_API_KEY in your shell for curl. Browser requests use no API key.</p>}
    </div>
  );
  return { apiKey, curlKey, preview, picker };
}
