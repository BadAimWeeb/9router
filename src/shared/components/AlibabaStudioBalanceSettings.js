"use client";

import { useEffect, useState } from "react";
import Button from "./Button";
import Input from "./Input";
import Select from "./Select";

const initial = { site: "international", accessKeyId: "", accessKeySecret: "", securityToken: "" };
const sites = [{ value: "international", label: "International" }, { value: "china", label: "China" }];

export default function AlibabaStudioBalanceSettings({ connectionId, onChanged }) {
  const endpoint = `/api/oauth/alibaba-billing/${encodeURIComponent(connectionId)}`;
  const [configured, setConfigured] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Sign in to the dashboard to manage billing credentials.");
        const data = await response.json();
        if (!controller.signal.aborted) setConfigured(data.configured);
      })
      .catch((error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [endpoint]);

  async function update(method) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, method === "PUT"
        ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) }
        : { method });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update Alibaba billing credentials.");
      setDraft(initial);
      setConfigured(data.configured);
      setEditing(false);
      onChanged?.();
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-3">
    <legend className="px-1 text-sm font-medium">Alibaba Cloud account balance (optional)</legend>
    <p className="text-xs text-text-muted">Use a read-only RAM AccessKey for the same Alibaba Cloud account. This balance is shared across cloud services. Browser sign-in still handles free quotas separately.</p>
    {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
    {configured && <p role="status" className="text-xs text-text-muted">Billing credentials configured. View the balance in Quota Tracker.</p>}
    {!editing && configured !== null && <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { setError(""); setEditing(true); }}>{configured ? "Replace billing credentials" : "Add billing credentials"}</Button>
      {configured && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => update("DELETE")}>Remove billing credentials</Button>}
    </div>}
    {editing && <>
      <Select label="Billing account site" aria-label="Billing account site" options={sites} value={draft.site} disabled={busy}
        onChange={(event) => setDraft({ ...draft, site: event.target.value })} />
      {[["accessKeyId", "Billing AccessKey ID"], ["accessKeySecret", "Billing AccessKey secret"], ["securityToken", "STS security token (optional)"]].map(([field, label]) => (
        <Input key={field} label={label} aria-label={label} type="password" autoComplete="off" disabled={busy} value={draft[field]}
          onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} />
      ))}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" loading={busy} disabled={!draft.accessKeyId.trim() || !draft.accessKeySecret.trim()} onClick={() => update("PUT")}>Verify and save billing credentials</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setEditing(false); setDraft(initial); setError(""); }}>Cancel billing setup</Button>
      </div>
    </>}
  </fieldset>;
}
