"use client";

import { useEffect, useState } from "react";
import { Button, Card } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useCurlExample } from "@/shared/components/DemoKeySelect";
import { MEDIA_FIELD_CLASS, Row } from "./exampleShared";

export function BatchModelPool({ providerId, endpoint }) {
  const { curlKey, picker, preview } = useCurlExample();
  const [catalog, setCatalog] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [modelId, setModelId] = useState("");
  const { copied, copy } = useCopyToClipboard();

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ provider: providerId });
    fetch(`/api/media-providers/batch/models?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load the Batch model pool");
        const { models } = await response.json();
        if (!controller.signal.aborted) setCatalog({ models, origin: window.location.origin });
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalog({ error: true });
      });
    return () => controller.abort();
  }, [providerId, refresh]);

  const models = catalog?.models;
  const selected = models?.find((model) => model.id === modelId) ?? models?.find((model) => model.supportsTextInput) ?? models?.[0];
  const embedding = selected?.supportsEmbeddingInput === true;
  const chat = selected?.supportsChatInput === true || providerId === "inference-net";
  let curl = "";
  if (selected && (selected.supportsTextInput || embedding || chat)) {
    const prompt = embedding ? "Embed this batch input." : "Summarize what a batch job does.";
    const rowBody = embedding || selected.supportsTextInput
      ? { input: prompt }
      : { messages: [{ role: "user", content: prompt }] };
    if ((providerId === "nanogpt-payg" || providerId === "deeprelay") && !embedding) {
      rowBody[selected.supportsTextInput ? "max_output_tokens" : "max_completion_tokens"] = 256;
    }
    const body = {
      model: selected.id,
      requests: [{ custom_id: "request-1", body: rowBody }],
    };
    curl = [
      `curl -X ${endpoint.method} "${catalog.origin}${endpoint.path}"`,
      `  -H "Authorization: Bearer ${curlKey}"`,
      '  -H "Content-Type: application/json"',
      "  --data-binary @- <<'JSON'",
    ].join(" \\\n") + `\n${JSON.stringify(body, null, 2)}\nJSON`;
  }

  return (
    <>
      <Card
        title="Batch Model Pool"
        icon="batch_prediction"
        action={(
          <Button
            size="sm"
            variant="secondary"
            icon="refresh"
            disabled={!catalog}
            onClick={() => { setCatalog(null); setRefresh((previous) => previous + 1); }}
          >
            Refresh
          </Button>
        )}
      >
        <div aria-live="polite">
          {!catalog ? (
            <p className="text-sm text-text-muted">Loading Batch models…</p>
          ) : catalog.error ? (
            <p className="text-sm text-text-muted">Could not load the model pool. Try refreshing.</p>
          ) : !models ? (
            <p className="text-sm text-text-muted">The model pool is unavailable. Check that a provider connection is active, then refresh.</p>
          ) : !selected ? (
            <p className="text-sm text-text-muted">No models are currently available for Batch.</p>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-text-muted">The curl example is available for models that support text or embedding requests.</p>
              <Row label="Model">
                <select className={MEDIA_FIELD_CLASS} value={selected.id} onChange={(event) => setModelId(event.target.value)}>
                  {models.map(({ id, name }) => <option key={id} value={id}>{name === id ? id : `${name} (${id})`}</option>)}
                </select>
              </Row>
            </div>
          )}
        </div>
      </Card>
      {curl && (
        <Card
          title="API Example"
          icon="terminal"
          action={<Button size="sm" variant="secondary" icon={copied ? "check" : "content_copy"} onClick={() => copy(curl)}>{copied ? "Copied" : "Copy curl"}</Button>}
        >
          <p className="mb-3 text-sm text-text-muted">
            Use a key with access to the selected model. This request submits a job; it does not wait for results.
          </p>
          {picker}
          <pre className="lg-inset mt-3 overflow-x-auto rounded-xl p-3 text-xs"><code>{preview(curl)}</code></pre>
        </Card>
      )}
    </>
  );
}
