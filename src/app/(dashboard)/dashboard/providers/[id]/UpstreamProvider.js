import { useEffect, useState } from "react";
import { Button, Modal, Select } from "@/shared/components";

export default function UpstreamProvider({ providerId, providerName, billingNotice, modelId, onClose, onSave }) {
  const url = `/api/providers/${providerId}/upstream-provider?${new URLSearchParams({ model: modelId })}`;
  const [settings, setSettings] = useState(null);
  const [selected, setSelected] = useState("__automatic__");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load the provider setting.");
        if (controller.signal.aborted) return;
        setSettings(data);
        setSelected(data.slug ?? "__automatic__");
      } catch (error) {
        if (!controller.signal.aborted) setError(`${error.message || "Could not load the provider setting."} Reopen to try again.`);
      }
    }
    void load();
    return () => controller.abort();
  }, [url]);

  async function save() {
    setSaving(true);
    setError("");
    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: selected === "__automatic__" ? null : selected }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save the provider setting.");
      onSave(data.slug);
    } catch (error) {
      setError(error.message || "Could not save the provider setting.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal isOpen title="Model upstream provider" onClose={() => { if (!saving) onClose(); }}>
      <div className="flex min-w-0 flex-col gap-3">
        <p className="break-all text-sm">{modelId}</p>
        {billingNotice && <p className="text-xs text-text-muted">{billingNotice}</p>}
        {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
        {!settings ? (!error && <p role="status" className="text-xs text-text-muted">Loading {providerName} endpoints...</p>) : (
          <>
            <Select label="Default upstream provider" value={selected} disabled={saving}
              onChange={(event) => setSelected(event.target.value)}
              options={[
                { value: "__automatic__", label: `Automatic (${providerName} chooses)` },
                ...(settings.slug && !settings.providers.some(({ slug }) => slug === settings.slug)
                  ? [{ value: settings.slug, label: `${settings.slug} (not listed)` }] : []),
                ...settings.providers.map(({ slug, name }) => ({ value: slug, label: name === slug ? slug : `${name} (${slug})` })),
              ]}
              hint={settings.warning || (!settings.providers.length && `${providerName} lists no available endpoints for this model.`) || "A [provider] tag on a request overrides this default."} />
            <Button onClick={save} loading={saving} disabled={selected === (settings.slug ?? "__automatic__")}>
              Save default
            </Button>
          </>
        )}
        <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
      </div>
    </Modal>
  );
}
