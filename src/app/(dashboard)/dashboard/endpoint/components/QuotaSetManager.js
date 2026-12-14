"use client";

import { useEffect, useState } from "react";
import PropTypes from "prop-types";
import { Button, ConfirmModal, Modal, Select } from "@/shared/components";
import { KEY_ACCESS_MAX_ENTRIES } from "@/shared/constants/keyAccess.js";
import QuotaSetEditor from "./QuotaSetEditor";
import KeyLimitFields from "./KeyLimitFields";
import { validateKeyLimitInput } from "@/shared/utils/keyLimits.js";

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
  const eligible = keys.filter((key) => unlink
    ? key.quotaSetIds.includes(quotaSet.id)
    : key.quotaSetIds.length < KEY_ACCESS_MAX_ENTRIES && !key.quotaSetIds.includes(quotaSet.id));
  const all = eligible.length > 0 && selected.size === eligible.length;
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
        {unlink ? "Only this template is removed." : "This template is appended after existing templates."} Personal quotas and key budgets stay in place.
      </p>
      {!eligible.length && <p className="mt-2 text-sm">All remaining keys are at the template limit.</p>}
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
              <span className="block text-xs text-text-muted">
                {key.personalQuotaSet && `Personal: ${key.personalQuotaSet.name} · `}
                Templates: {key.quotaSetNames.join(" → ") || "None"}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="mt-3 text-sm text-red-500">{error}</p>}
    </Modal>
  );
}

function KeyQuotas({ apiKey, sets, byId, busy, error, onSave, onClose }) {
  const [ids, setIds] = useState(apiKey.quotaSetIds);
  const [personal, setPersonal] = useState(apiKey.personalQuotaSet);
  const [budgetDraft, setBudget] = useState();
  const budget = budgetDraft === undefined ? apiKey.limit : budgetDraft;
  const [invalid, setInvalid] = useState("");
  const [editing, setEditing] = useState(false);
  const linked = new Set(ids);
  const selected = ids.map((id) => byId.get(id));
  const sources = personal ? [personal, ...selected] : selected;
  const personalChanged = personal !== apiKey.personalQuotaSet;
  const budgetChanged = budget?.type !== apiKey.limit?.type || budget?.reset !== apiKey.limit?.reset ||
    Number(budget?.value ?? 0) !== (apiKey.limit?.value ?? 0) || (budget?.mode ?? "weighted") !== (apiKey.limit?.mode ?? "weighted");
  const orderChanged = ids.length !== apiKey.quotaSetIds.length || ids.some((id, i) => apiKey.quotaSetIds[i] !== id);
  const move = (index, offset) => {
    const next = [...ids];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setIds(next);
  };
  const save = () => {
    const parsed = validateKeyLimitInput({ limit: budget });
    if (!parsed.ok) return setInvalid(parsed.error);
    onSave({
      keyIds: [apiKey.id],
      ...(budgetChanged && { limit: parsed.value.limit }),
      ...(orderChanged && { quotaSetIds: ids }),
      ...(personalChanged && { personalQuotaSet: personal }),
    });
  };

  return (
    <>
      <Modal
        isOpen title="Manage key quotas" size="lg" onClose={onClose} closeOnOverlay={false}
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {(invalid || error) && <p role="alert" className="min-w-0 flex-1 basis-48 break-words text-xs text-red-500">{invalid || error}</p>}
            <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button loading={busy} disabled={!budgetChanged && !orderChanged && !personalChanged} onClick={save}>Save changes</Button>
          </div>
        }
      >
        <fieldset disabled={busy} className="min-w-0 space-y-4 text-sm">
          <p className="break-words font-semibold">{apiKey.name} <code className="text-xs text-text-muted">••••{apiKey.key.slice(-4)}</code></p>
          <p className="text-xs leading-relaxed text-text-muted">
            Every matching hard cap counts billed usage. Any exhausted cap blocks matching requests. Weighted quotas share charges at the highest available weight, then fall back to lower weights unless stopped.
          </p>
          <KeyLimitFields value={budget} weightSource={sources[0]} onChange={(value) => { setBudget(value); setInvalid(""); }} />
          <section className="space-y-2 rounded-2xl border border-border p-3">
            <h3 className="font-semibold">Personal quotas · This key only</h3>
            {personal && <p className="break-words">{personal.name} · Quotas: {personal.quotas.length} · Price rules: {personal.rates.length}</p>}
            {!personal && apiKey.personalQuotaSet && <p className="text-xs text-amber-700 dark:text-amber-400">Saving will delete this key’s personal quotas and pricing rules.</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" icon={personal ? "edit" : "add"} onClick={() => setEditing(true)}>
                {personal ? "Edit personal quotas" : "Add personal quotas"}
              </Button>
              {personal && <Button size="sm" variant="outline" onClick={() => setPersonal(null)}>Delete personal quotas</Button>}
              {!personal && apiKey.personalQuotaSet && <Button size="sm" variant="outline" onClick={() => setPersonal(apiKey.personalQuotaSet)}>Undo deletion</Button>}
            </div>
          </section>
          <section className="space-y-2">
            <h3 className="font-semibold">Linked templates ({ids.length})</h3>
            {!ids.length && <p className="text-xs text-text-muted">No templates linked. Personal quotas work without a template.</p>}
            {selected.map((set, i) => (
              <div key={set.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border p-2">
                <div className="min-w-0">
                  <p className="break-words">{i + 1}. {set.name}</p>
                  <p className="text-xs text-text-muted">Quotas: {set.quotas.length} · Price rules: {set.rates.length}</p>
                </div>
                <div className="flex">
                  <Button size="sm" variant="ghost" icon="arrow_upward" title="Move up" aria-label={`Move ${set.name} up`} disabled={!i} onClick={() => move(i, -1)} />
                  <Button size="sm" variant="ghost" icon="arrow_downward" title="Move down" aria-label={`Move ${set.name} down`} disabled={i === ids.length - 1} onClick={() => move(i, 1)} />
                  <Button size="sm" variant="ghost" aria-label={`Unlink ${set.name}`} onClick={() => setIds(ids.filter((id) => id !== set.id))}>Unlink</Button>
                </div>
              </div>
            ))}
            {sets.length > ids.length && (
              <Select
                aria-label="Link template" value="" disabled={ids.length >= KEY_ACCESS_MAX_ENTRIES}
                placeholder={ids.length >= KEY_ACCESS_MAX_ENTRIES ? "Template limit reached" : "Link a template…"}
                onChange={(e) => setIds([...ids, e.target.value])}
                options={sets.filter((set) => !linked.has(set.id)).map((set) => ({ value: set.id, label: set.name }))}
              />
            )}
          </section>
          <p className="break-words text-xs text-text-muted">
            Total quotas: {sources.reduce((sum, set) => sum + set.quotas.length, budget ? 1 : 0)} · Price rules: {sources.reduce((sum, set) => sum + set.rates.length, 0)}
          </p>
          {sources.length > 0 && (
            <p className="break-words text-xs text-text-muted">
              The first matching price rule wins, starting with personal rules and then templates in order. {sources[0].name} supplies the fallback for missing prices.
            </p>
          )}
        </fieldset>
      </Modal>
      {editing && (
        <QuotaSetEditor
          personal weightedBudget={!!budget && budget.mode !== "hard"} quotaSet={personal} linked={0} busy={false} error="" onClose={() => setEditing(false)}
          onSave={(draft) => { setPersonal(draft); setEditing(false); }}
        />
      )}
    </>
  );
}

export default function QuotaSetManager({ keys, keyId, onRefreshKeys, onClose }) {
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
      if (keyId) onClose();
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

  const refreshAlert = refreshFailed && (
    <div role="alert" className="text-sm text-red-500">
      Changes saved, but keys could not be refreshed. {" "}
      <button type="button" className="underline" disabled={busy} onClick={refreshKeys}>Retry refresh</button>
    </div>
  );
  const loading = !sets && !error && <p role="status" className="text-sm text-text-muted">Loading quota sets…</p>;
  const close = () => { if (!busy) onClose(); };
  if (keyId) {
    const apiKey = keys.find((key) => key.id === keyId);
    const byId = sets && new Map(sets.map((set) => [set.id, set]));
    if (!sets || refreshFailed || !apiKey || apiKey.quotaSetIds.some((id) => !byId.has(id))) {
      return (
        <Modal isOpen title="Manage key quotas" size="lg" onClose={close}>
          {refreshAlert || loading || <p role="alert" className="text-sm text-red-500">{error || "Quota links have changed. Reload the page to refresh API keys."}</p>}
        </Modal>
      );
    }
    return <KeyQuotas apiKey={apiKey} sets={sets} byId={byId} busy={busy} error={error} onClose={close} onSave={(body) => save("PATCH", body)} />;
  }

  const linkedCounts = new Map();
  for (const { quotaSetIds } of keys) {
    for (const id of quotaSetIds) linkedCounts.set(id, (linkedCounts.get(id) || 0) + 1);
  }

  return (
    <>
      <Modal isOpen title="Quota sets" size="xl" onClose={close}>
        <div className="space-y-4">
          <p className="text-sm text-text-muted">
            Each linked key has its own balances. Editing a template updates all linked keys. Use “Manage key quotas” on a key to set its budget, add personal quotas or reorder templates.
          </p>
          {!dialog && error && <p role="alert" className="text-sm text-red-500">{error}</p>}
          {refreshAlert}
          {loading}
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
          onSave={(keyIds) => save("PATCH", { keyIds, quotaSetId: dialog.set.id, action: dialog.type })}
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
  keyId: PropTypes.string,
  onRefreshKeys: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
