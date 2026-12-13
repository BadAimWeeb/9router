"use client";

import { useState } from "react";
import { Button, Card, Input } from "@/shared/components";

const PROVIDERS = { openai: "OpenAI", openrouter: "OpenRouter" };
const CANCELLABLE = new Set(["validating", "in_progress", "finalizing"]);
const fieldClass = "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-main";

async function batchFetch(key, path, { method = "GET", body } = {}) {
  const headers = { Authorization: `Bearer ${key}` };
  if (typeof body === "string") headers["Content-Type"] = "application/json";
  const response = await fetch(`/api/v1${path}`, { method, body, headers, cache: "no-store" });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error?.message || `Batch request failed (${response.status}).`);
  }
  return response;
}

function saveDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function BatchJobsPage() {
  const [draftKey, setDraftKey] = useState("");
  const [key, setKey] = useState("");
  const [catalog, setCatalog] = useState(null);
  const [provider, setProvider] = useState("openai");
  const [model, setModel] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [file, setFile] = useState(null);
  const [inputFileId, setInputFileId] = useState("");
  const [inline, setInline] = useState("");
  const [jobProvider, setJobProvider] = useState("openai");
  const [jobs, setJobs] = useState([]);
  const [nextJob, setNextJob] = useState(null);
  const [resultPages, setResultPages] = useState({});
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const models = catalog?.data.filter((entry) => entry.provider === provider) ?? [];
  const selection = models.find((entry) => entry.id === model) ?? models[0];
  const selectedEndpoint = selection?.endpoints.includes(endpoint) ? endpoint : selection?.endpoints[0];

  async function run(action) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    setNotice("");
    try { await action(); }
    catch (error) { setProblem(error.message); }
    finally { setBusy(false); }
  }

  async function refreshJobs(token, source, after = null) {
    const params = new URLSearchParams({ provider: source });
    if (after) params.set("after", after);
    const payload = await (await batchFetch(token, `/batches?${params}`)).json();
    setJobs((items) => after ? [...items, ...payload.data] : payload.data);
    setNextJob(payload.has_more ? payload.last_id : null);
  }

  function connect(event) {
    event.preventDefault();
    const token = draftKey.trim();
    void run(async () => {
      const catalogs = await batchFetch(token, "/batches/models").then((response) => response.json()).catch((error) => error);
      const source = catalogs.data?.[0]?.provider ?? "openai";
      await refreshJobs(token, source);
      setCatalog(catalogs instanceof Error ? null : catalogs);
      setProvider(source);
      setJobProvider(source);
      setKey(token);
      setDraftKey("");
      if (catalogs instanceof Error) setProblem(catalogs.message);
    });
  }

  function disconnect() {
    setKey("");
    setCatalog(null);
    setModel("");
    setEndpoint("");
    setFile(null);
    setInputFileId("");
    setInline("");
    setJobs([]);
    setNextJob(null);
    setResultPages({});
    setNotice("");
    setProblem("");
  }

  function submit(event) {
    event.preventDefault();
    void run(async () => {
      let input;
      if (provider === "openai") {
        let uploaded = inputFileId;
        if (!uploaded) {
          const form = new FormData();
          form.set("purpose", "batch");
          form.set("file", file);
          form.set("model", selection.id);
          form.set("endpoint", selectedEndpoint);
          const resource = await (await batchFetch(key, "/files", { method: "POST", body: form })).json();
          uploaded = resource.id;
          setInputFileId(uploaded);
        }
        input = { input_file_id: uploaded, endpoint: selectedEndpoint, completion_window: "24h" };
      } else {
        let requests;
        try { requests = JSON.parse(inline); }
        catch { throw new Error("Enter valid JSON for the request rows."); }
        if (!Array.isArray(requests) || !requests.length) throw new Error("Enter a non-empty JSON array of request rows.");
        input = { model: selection.id, endpoint: selectedEndpoint, requests };
      }
      const job = await (await batchFetch(key, "/batches", { method: "POST", body: JSON.stringify(input) })).json();
      setInputFileId("");
      setInline("");
      setJobProvider(provider);
      setJobs((items) => jobProvider === provider ? [job, ...items.filter(({ id }) => id !== job.id)] : [job]);
      if (jobProvider !== provider) setNextJob(null);
      setNotice(`Submitted ${job.id}.`);
    });
  }

  function cancel(job) {
    void run(async () => {
      const updated = await (await batchFetch(key, `/batches/${encodeURIComponent(job.id)}/cancel`, { method: "POST" })).json();
      setJobs((items) => items.map((item) => item.id === job.id ? updated : item));
      setNotice(`Cancellation requested for ${job.id}.`);
    });
  }

  function downloadFile(id, kind, job) {
    void run(async () => {
      const response = await batchFetch(key, `/files/${encodeURIComponent(id)}/content`);
      saveDownload(await response.blob(), `${job.id}-${kind}.jsonl`);
    });
  }

  function downloadResults(job) {
    void run(async () => {
      const page = resultPages[job.id];
      const params = new URLSearchParams({ limit: "20" });
      if (page?.cursor) params.set("cursor", page.cursor);
      const response = await batchFetch(key, `/batches/${encodeURIComponent(job.id)}/results?${params}`);
      const blob = await response.blob();
      const { next_cursor: cursor } = await blob.text().then(JSON.parse);
      const number = (page?.number ?? 0) + 1;
      saveDownload(blob, `${job.id}-results-${number}.json`);
      setResultPages((pages) => ({ ...pages, [job.id]: { cursor, number } }));
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {problem && <p role="alert" className="text-sm text-red-500">{problem}</p>}
      {notice && <p role="status" className="text-sm text-text-muted">{notice}</p>}
      <Card>
        {!key ? (
          <form onSubmit={connect} className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">Connect a 9Router API key</h2>
            <p className="text-sm text-text-muted">Use the key that owns your jobs. It stays in this page until you disconnect or navigate away.</p>
            <Input id="batch-key" label="9Router API key" type="password" autoComplete="off" value={draftKey} onChange={(event) => setDraftKey(event.target.value)} required />
            <div><Button type="submit" disabled={busy || !draftKey.trim()}>Connect</Button></div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-text-muted">Connected to your key’s Batch jobs.</p>
            <Button variant="secondary" disabled={busy} onClick={disconnect}>Disconnect</Button>
          </div>
        )}
      </Card>
      {key && <>
        <Card>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold">New Batch job</h2>
            <p className="text-sm text-text-muted">The pool lists Batch models only. OpenAI project access and OpenRouter account limits still apply.</p>
            {!!catalog?.unavailable.length && <p className="text-sm text-text-muted">Catalog unavailable: {catalog.unavailable.map((id) => PROVIDERS[id]).join(", ")}.</p>}
            <fieldset disabled={busy || !catalog?.data.length} className="grid gap-4 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-sm">Batch provider
                <select className={fieldClass} value={provider} onChange={(event) => { setProvider(event.target.value); setModel(""); setEndpoint(""); setFile(null); setInputFileId(""); }}>
                  {Object.entries(PROVIDERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">Batch model
                <select className={fieldClass} value={selection?.id ?? ""} disabled={!models.length} onChange={(event) => { setModel(event.target.value); setEndpoint(""); setInputFileId(""); }}>
                  {!models.length && <option value="">No eligible models</option>}
                  {models.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} — {entry.id}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">Batch endpoint
                <select className={fieldClass} value={selectedEndpoint ?? ""} disabled={!selection} onChange={(event) => { setEndpoint(event.target.value); setInputFileId(""); }}>
                  {selection?.endpoints.map((path) => <option key={path} value={path}>{path}</option>)}
                </select>
              </label>
            </fieldset>
            {selection && (provider === "openai" ? (
              <label className="flex flex-col gap-1 text-sm">OpenAI JSONL input file
                <input type="file" accept=".jsonl" className={fieldClass} disabled={busy} onChange={(event) => { setFile(event.target.files[0] ?? null); setInputFileId(""); }} />
                <span className="text-text-muted">Every row must use the selected model and endpoint.</span>
              </label>
            ) : (
              <label className="flex flex-col gap-1 text-sm">OpenRouter inline request rows
                <textarea className={`${fieldClass} font-mono`} rows={6} disabled={busy} value={inline} onChange={(event) => setInline(event.target.value)} placeholder={'[{"custom_id":"row-1","body":{…}}]'} />
                <span className="text-text-muted">Use the selected endpoint’s request body format for each row.</span>
              </label>
            ))}
            <div className="flex gap-2">
              <Button type="submit" disabled={busy || !selectedEndpoint || (provider === "openai" ? !file : !inline.trim())}>Submit Batch job</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(async () => {
                const payload = await (await batchFetch(key, "/batches/models")).json();
                setCatalog(payload);
                setInputFileId("");
              })}>Refresh model pool</Button>
            </div>
          </form>
        </Card>
        <Card>
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-lg font-semibold">Your Batch jobs</h2>
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-sm">Job provider
                  <select className={fieldClass} disabled={busy} value={jobProvider} onChange={(event) => {
                    const source = event.target.value;
                    void run(async () => { await refreshJobs(key, source); setJobProvider(source); });
                  }}>
                    {Object.entries(PROVIDERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                <Button variant="secondary" disabled={busy} onClick={() => void run(() => refreshJobs(key, jobProvider))}>Refresh jobs</Button>
              </div>
            </div>
            {!jobs.length ? <p className="text-sm text-text-muted">No Batch jobs for this key and provider.</p> : (
              <ul className="divide-y divide-border">
                {jobs.map((job) => (
                  <li key={job.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="break-all font-mono text-sm">{job.id}</p>
                      <p className="text-sm text-text-muted">{job.status}{job.endpoint ? ` · ${job.endpoint}` : ""}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {CANCELLABLE.has(job.status) && <Button variant="secondary" disabled={busy} onClick={() => cancel(job)}>Cancel job</Button>}
                      {jobProvider === "openai" && job.output_file_id && <Button variant="secondary" disabled={busy} onClick={() => downloadFile(job.output_file_id, "output", job)}>Download output</Button>}
                      {jobProvider === "openai" && job.error_file_id && <Button variant="secondary" disabled={busy} onClick={() => downloadFile(job.error_file_id, "errors", job)}>Download errors</Button>}
                      {jobProvider === "openrouter" && ["completed", "cancelled"].includes(job.status) && (!resultPages[job.id] || resultPages[job.id].cursor) && <Button variant="secondary" disabled={busy} onClick={() => downloadResults(job)}>{resultPages[job.id] ? "Download next page" : "Download results"}</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {nextJob && <div><Button variant="secondary" disabled={busy} onClick={() => void run(() => refreshJobs(key, jobProvider, nextJob))}>Load more jobs</Button></div>}
          </div>
        </Card>
      </>}
    </div>
  );
}
