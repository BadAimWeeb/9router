"use client";

import { useEffect, useState } from "react";
import Button from "./Button";

export default function AlibabaQuotaLogin({ connectionId }) {
  const endpoint = `/api/oauth/alibaba-quota/${encodeURIComponent(connectionId)}`;
  const [url, setUrl] = useState("");
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    let timer;
    async function check() {
      try {
        const response = await fetch(endpoint, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not check Alibaba quota login.");
        if (!active) return;
        setState(data);
        if (data.status === "failed") setError("Alibaba did not accept the console login. Try again.");
        if (data.status === "pending" || data.status === "verifying") timer = setTimeout(check, 1500);
        else if (url) setUrl("");
      } catch (error) {
        if (active) setError(error.message);
      }
    }
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [endpoint, url]);

  async function update(method) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, { method });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update Alibaba quota login.");
      if (method === "POST") setUrl(data.url);
      else { setUrl(""); setState({ connected: false, status: "idle" }); }
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-medium">Alibaba quota tracking (optional)</legend>
      <p className="text-xs text-text-muted">Sign in on the machine running 9Router. The encrypted console session survives restarts until Alibaba expires it and does not change your inference key.</p>
      {state?.connected && <p role="status" className="text-xs text-text-muted">Alibaba console connected. View reported quota in Quota Tracker.</p>}
      {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-primary underline">Open Alibaba console to sign in</a>
        ) : (
          <Button variant="secondary" size="sm" loading={busy} onClick={() => update("POST")}>{state?.connected ? "Reconnect Alibaba account" : "Connect Alibaba account"}</Button>
        )}
        {(url || state?.connected || state?.status === "pending" || state?.status === "verifying") && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => update("DELETE")}>{state?.connected ? "Disconnect quota" : "Cancel login"}</Button>
        )}
      </div>
    </fieldset>
  );
}
