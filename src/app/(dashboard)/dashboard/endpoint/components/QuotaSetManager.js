"use client";

import { useEffect, useState } from "react";
import PropTypes from "prop-types";
import { Button, ConfirmModal, Modal } from "@/shared/components";
import QuotaSetEditor from "./QuotaSetEditor";

const endpoint = "/api/keys/quota-sets";

async function request(method, body, signal) {
  const deleting = method === "DELETE";
  const res = await fetch(deleting ? `${endpoint}?id=${encodeURIComponent(body.id)}` : endpoint, {
    method,
    signal,
    ...(body && !deleting && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Quota set request failed (${res.status}).`);
  return data;
}

function AssignKeys({ quotaSet, unlink, keys, onSave, onClose, busy, error }) {
  const [selected, setSelected] = useState(() => new Set());
  const eligible = keys.filter((key) => (key.quotaSetId === quotaSet.id) === unlink);
  const all = selected.size === eligible.length;
  const action = unlink ? "Unlink" : "Link";
  return (
    <Modal
      isOpen
      title={`${action} API keys`}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={!selected.size} loading={busy} onClick={() => onSave([...selected])}>
            {action} ({selected.size})
          </Button>
        </>
      }
    >
      <p className="break-words text-sm">
        {unlink ? "Unlink selected keys from " : "Link selected keys to "}<strong>{quotaSet.name}</strong>.
      </p>
      <p className="mt-1 text-xs text-text-muted">
        {unlink ? "These keys will use only their own budgets." : "This replaces any current quota set. Each key keeps its own balances and base budget."}
      </p>
      <fieldset disabled={busy} className="mt-4 min-w-0 divide-y divide-border text-sm">
        <label className="flex cursor-pointer items-center gap-2 py-2 font-medium">
          <input type="checkbox" className="accent-primary" checked={all} onChange={() => setSelected(new Set(all ? [] : eligible.map((key) => key.id)))} />
          Select all ({eligible.length})
        </label>
        {eligible.map((key) => (
          <label key={key.id} className="flex cursor-pointer items-center gap-2 py-2">
            <input
              type="checkbox"
              className="accent-primary"
              checked={selected.has(key.id)}
              onChange={(event) => {
                const next = new Set(selected);
                if (event.target.checked) next.add(key.id);
                else next.delete(key.id);
                setSelected(next);
              }}
            />
            <span className="min-w-0 break-words">
              {key.name} <code className="text-xs text-text-muted">••••{key.key.slice(-4)}</code>
              {!unlink && key.quotaSetName && <span className="block text-xs text-amber-700 dark:text-amber-400">Replaces: {key.quotaSetName}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="mt-3 text-sm text-red-500">{error}</p>}
    </Modal>
  );
}

export default function QuotaSetManager({ keys, onRefreshKeys, onClose }) {
  const [sets, setSets] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refreshFailed, setRefreshFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request("GET", null, controller.signal)
      .then((data) => setSets(data.sets))
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, []);

  const open = (type, set, linked) => {
    setError("");
    setDialog({ type, set, linked });
  };
  const dismiss = () => {
    if (busy) return;
    setError("");
    setDialog(null);
  };

  const refreshKeys = async () => {
    setBusy(true);
    try {
      await onRefreshKeys();
      setRefreshFailed(false);
    } catch {
      // The mutation succeeded. Retry only the refresh, never the write.
      setRefreshFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const save = async (method, body) => {
    setBusy(true);
    setError("");
    try {
      const data = await request(method, body);
      if (method === "POST") setSets([data.set, ...sets]);
      if (method === "PUT") setSets(sets.map((set) => set.id === data.set.id ? data.set : set));
      if (method === "DELETE") setSets(sets.filter((set) => set.id !== body.id));
      setDialog(null);
      if (method === "PATCH" || (method === "PUT" && dialog.linked)) await refreshKeys();
    } catch (err) {
      if (method === "DELETE") setDialog(null);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const linkedCounts = new Map();
  for (const { quotaSetId } of keys) {
    if (quotaSetId) linkedCounts.set(quotaSetId, (linkedCounts.get(quotaSetId) || 0) + 1);
  }

  return (
    <>
      <Modal isOpen title="Quota sets" size="xl" onClose={() => { if (!busy) onClose(); }}>
        <div className="space-y-4">
          <p className="text-sm text-text-muted">
            Reuse quotas and pricing across API keys. Each key has its own balances. Editing a set updates all linked keys.
          </p>
          {!dialog && error && <p role="alert" className="text-sm text-red-500">{error}</p>}
          {refreshFailed && (
            <div role="alert" className="text-sm text-red-500">
              Changes saved, but keys could not be refreshed. {" "}
              <button type="button" className="underline" disabled={busy} onClick={refreshKeys}>Retry refresh</button>
            </div>
          )}
          {!sets && !error && <p role="status" className="text-sm text-text-muted">Loading quota sets…</p>}
          {sets && (
            <fieldset disabled={busy || refreshFailed} className="min-w-0 space-y-3">
              <Button icon="add" onClick={() => open("edit", null, 0)}>New quota set</Button>
              {sets.length === 0 && <p className="text-sm text-text-muted">No quota sets yet.</p>}
              {sets.map((set) => {
                const linked = linkedCounts.get(set.id) || 0;
                return (
                  <div key={set.id} className="space-y-2 rounded-2xl border border-border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="break-words text-sm font-semibold">{set.name}</h3>
                        <p className="text-xs text-text-muted">
                          Quotas: {set.quotas.length} · Price rules: {set.rates.length} · Linked keys: {linked}
                        </p>
                      </div>
                      <div className="flex shrink-0">
                        <Button variant="ghost" size="sm" icon="edit" title="Edit quota set" aria-label={`Edit ${set.name}`} onClick={() => open("edit", set, linked)} />
                        <Button
                          variant="ghost" size="sm" icon="delete" aria-label={`Delete ${set.name}`}
                          title={linked ? "Unlink all keys before deleting" : "Delete quota set"}
                          disabled={linked > 0} onClick={() => open("delete", set, linked)}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" disabled={linked === keys.length} onClick={() => open("link", set, linked)}>Link keys</Button>
                      {linked > 0 && <Button size="sm" variant="outline" onClick={() => open("unlink", set, linked)}>Unlink keys</Button>}
                    </div>
                  </div>
                );
              })}
            </fieldset>
          )}
        </div>
      </Modal>
      {dialog?.type === "edit" && (
        <QuotaSetEditor
          quotaSet={dialog.set} linked={dialog.linked} busy={busy} error={error} onClose={dismiss}
          onSave={(payload) => save(dialog.set ? "PUT" : "POST", payload)}
        />
      )}
      {(dialog?.type === "link" || dialog?.type === "unlink") && (
        <AssignKeys
          quotaSet={dialog.set} unlink={dialog.type === "unlink"} keys={keys} busy={busy} error={error} onClose={dismiss}
          onSave={(keyIds) => save("PATCH", { keyIds, quotaSetId: dialog.type === "link" ? dialog.set.id : null })}
        />
      )}
      {dialog?.type === "delete" && (
        <ConfirmModal
          isOpen title="Delete quota set" confirmText="Delete" loading={busy} onClose={dismiss}
          message={<span className="break-words">Delete “{dialog.set.name}” and its pricing rules?</span>}
          onConfirm={() => save("DELETE", dialog.set)}
        />
      )}
    </>
  );
}

QuotaSetManager.propTypes = {
  keys: PropTypes.array.isRequired,
  onRefreshKeys: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
