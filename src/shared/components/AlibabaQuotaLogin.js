"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Button from "./Button";
import Select from "./Select";
import BrowserProfilePicker from "@/app/(dashboard)/dashboard/providers/components/BrowserProfilePicker";
import RemoteLoginBrowser from "@/app/(dashboard)/dashboard/providers/components/RemoteLoginBrowser";

const isPending = (status) => status === "pending" || status === "verifying";

function AlibabaBrowserDialog({ state, onboarding, error, busy, onCancel }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return createPortal(
    <dialog ref={dialogRef} aria-label="Alibaba console sign-in"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-surface p-3 text-text-main open:flex open:flex-col sm:p-4">
      <header className="mb-3 flex shrink-0 items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Alibaba console sign-in</h2>
          <p role="status" className="text-xs text-text-muted">{state.status === "verifying" ? onboarding ? "Validating the Model Studio key…" : "Checking quota authorization…" : "Sign in to Alibaba below."}</p>
          {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
        </div>
        <Button variant="ghost" size="sm" loading={busy} onClick={onCancel}>Cancel login</Button>
      </header>
      {state.viewer?.token ? <RemoteLoginBrowser token={state.viewer.token} /> : <p className="p-4 text-sm text-text-muted">Waiting for the browser…</p>}
    </dialog>, document.body,
  );
}

export default function AlibabaQuotaLogin({ connectionId, attemptId, onPendingChange, onAdded }) {
  const onboarding = Boolean(attemptId);
  const endpoint = onboarding ? `/api/oauth/alibaba-studio/${encodeURIComponent(attemptId)}`
    : `/api/oauth/alibaba-quota/${encodeURIComponent(connectionId)}`;
  const [state, setState] = useState(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState("default");
  const [reuseFrom, setReuseFrom] = useState("");
  const [profileAvailable, setProfileAvailable] = useState(false);
  const pending = isPending(state?.status);
  const added = state?.added === true;

  useEffect(() => { onPendingChange?.(busy || pending); }, [busy, pending, onPendingChange]);
  useEffect(() => { if (added) void onAdded?.(); }, [added, onAdded]);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    if (busy) return () => controller.abort();
    let waiting = pending;
    async function check() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not check Alibaba quota login.");
        if (controller.signal.aborted) return;
        waiting = isPending(data.status);
        setState(data);
        setError(data.status === "failed" ? data.error || "Alibaba did not accept the console login. Try again." : "");
      } catch (error) {
        if (!controller.signal.aborted) setError(error.message);
      } finally {
        if (waiting && !controller.signal.aborted) timer = setTimeout(check, 1500);
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [endpoint, revision, busy, pending]);

  async function update(action) {
    setBusy(true);
    setError("");
    try {
      const connect = action === "start" || action === "reuse";
      const response = await fetch(action === "cancel" ? `${endpoint}?cancel=1` : endpoint, connect ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "reuse" ? { reuseFrom } : { profile }),
      } : { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update Alibaba quota login.");
      setState((previous) => ({ ...previous, ...data, viewer: data.viewer || null }));
      if (action === "reuse") setReuseFrom("");
      setRevision((value) => value + 1);
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-medium">{onboarding ? "Model Studio account" : "Alibaba quota tracking (optional)"}</legend>
      <p className="text-xs text-text-muted">{onboarding ? "Authorize on Alibaba’s site to create a standard pay-as-you-go Model Studio API key. This does not use Token Plan credits." : "Sign in with 9Router’s embedded browser. Your encrypted quota session survives restarts until Alibaba expires it. Your inference key is unchanged."} Use the same browser profile to keep your Alibaba sign-in.</p>
      {added ? <p role="status" className="text-xs text-text-muted">Model Studio connection added. {state.connected ? "Quota tracking is connected." : "Quota tracking can be connected separately."}</p>
        : state?.connected && <p role="status" className="text-xs text-text-muted">Alibaba console connected. View reported quota in Quota Tracker.</p>}
      {!pending && error && <p role="alert" className="text-xs text-red-500">{error}</p>}
      {!added && (
      <>
      <BrowserProfilePicker value={profile} onChange={setProfile} disabled={busy || pending} onAvailabilityChange={(item) => setProfileAvailable(Boolean(item && !item.busy))} />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" loading={busy} disabled={!profileAvailable || pending} onClick={() => update("start")}>{onboarding ? "Authorize Model Studio" : state?.connected ? "Reconnect Alibaba account" : "Connect Alibaba account"}</Button>
        {!onboarding && state?.connected && !pending && <Button variant="ghost" size="sm" disabled={busy} onClick={() => update("disconnect")}>Disconnect quota</Button>}
      </div>
      {!onboarding && !pending && !state?.connected && state?.reusable?.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Saved Alibaba sign-in" placeholder="Choose a saved Alibaba sign-in" value={reuseFrom} disabled={busy}
            options={state.reusable.map(({ id, name, provider }) => ({ value: id, label: `${name} (${provider === "alims-intl" ? "Studio" : "Token Plan"})` }))}
            onChange={(event) => setReuseFrom(event.target.value)} />
          <Button variant="secondary" size="sm" disabled={busy || !state.reusable.some(({ id }) => id === reuseFrom)} onClick={() => update("reuse")}>Reuse sign-in for this account</Button>
          <p className="w-full text-xs text-text-muted">Choose a connection that belongs to the same Alibaba account. This links quota only; it does not copy the inference key.</p>
        </div>
      )}
      </>
      )}
      {pending && <AlibabaBrowserDialog state={state} onboarding={onboarding} error={error} busy={busy} onCancel={() => update("cancel")} />}
    </fieldset>
  );
}
