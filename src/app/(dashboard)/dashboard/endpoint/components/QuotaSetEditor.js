"use client";

import { useEffect, useId, useRef, useState } from "react";
import PropTypes from "prop-types";
import Link from "next/link";
import { Button, Input, Modal, ModelSelectModal, Select } from "@/shared/components";
import { API_KEY_NAME_MAX_LENGTH, KEY_LIMIT_MAX, QUOTA_WEIGHT_MAX } from "@/shared/constants/apiKeys.js";
import { KEY_ACCESS_MAX_ENTRIES, KEY_ACCESS_MAX_ENTRY_LENGTH } from "@/shared/constants/keyAccess.js";
import { normalizeAllowList } from "@/shared/utils/keyAccess.js";
import { validateKeyLimitInput } from "@/shared/utils/keyLimits.js";
import { emptyLimit, QuotaLimitFields } from "./KeyLimitFields";

const weightProps = { required: true, type: "number", inputMode: "numeric", min: 0, max: QUOTA_WEIGHT_MAX, step: 1 };
const priceModes = [
  { value: "fixed", label: "Fixed per request" },
  { value: "multiplier", label: "Multiplier" },
  { value: "perMillion", label: "Per million tokens" },
];
const newQuota = { ...emptyLimit, name: "", weight: 0, stopOnExhaustion: false, scope: [] };
const newRate = { mode: "fixed", value: "", scope: [] };
const priceProps = { required: true, type: "number", inputMode: "decimal", step: "any", min: 0, max: KEY_LIMIT_MAX.usd };

function draftFromSet(set, personal) {
  return {
    name: set?.name || (personal ? "Personal quotas" : ""),
    baseWeight: set?.baseWeight ?? 0,
    quotas: set ? set.quotas.map((quota, i) => ({ ...quota, rowKey: quota.id || `draft-${i}` })) : [{ ...newQuota, rowKey: "first" }],
    rates: (set?.rates || []).map((rate, index) => ({ ...rate, rowKey: `rate-${index}` })),
    synthetic: set?.synthetic || { input: 1, output: 3 },
  };
}

// Include an ID typed just before Save even if the user didn't click Add.
const scopeOf = (row) => row.model ? normalizeAllowList([...row.scope, row.model]) : row.scope;
const pricesOf = (row) => ({ input: Number(row.input), output: Number(row.output) });

function PriceFields({ prices, update }) {
  return (
    <>
      <Input {...priceProps} label="Input ($ / 1M)" value={prices.input ?? ""} onChange={(e) => update({ input: e.target.value })} />
      <Input {...priceProps} label="Output ($ / 1M)" value={prices.output ?? ""} onChange={(e) => update({ output: e.target.value })} />
    </>
  );
}

function ScopeFields({ row, groups, update, onBrowse }) {
  const inputId = useId();
  const add = () => {
    if (row.model?.trim() && document.getElementById(inputId).reportValidity()) {
      update({ scope: scopeOf(row), model: "" });
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-medium">Applies to:</span>
        {!row.scope.length && !row.model?.trim() && <span className="text-text-muted">All models</span>}
        {row.scope.map((entry) => {
          const group = groups.find(({ id }) => `@group/${id}` === entry.toLowerCase());
          const text = group ? `Group: ${group.name}` : entry;
          return (
            <button
              type="button" key={entry} className="flex min-w-0 max-w-full items-center gap-1 rounded-xl border border-brand-500/30 bg-brand-500/10 px-2 py-1 hover:text-red-500"
              aria-label={`Remove ${text}`} title={`Remove ${text}`}
              onClick={() => update({ scope: row.scope.filter((item) => item !== entry) })}
            >
              <span className="break-all">{text}</span>
              <span aria-hidden="true" className="material-symbols-outlined text-[14px]">close</span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" icon="search" onClick={onBrowse}>Choose models or groups</Button>
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-2">
          <Input
            id={inputId} className="min-w-0 flex-1" inputClassName="py-1.5"
            aria-label="Custom model ID or provider wildcard" placeholder="provider/model or provider/*"
            pattern={String.raw`[^@\/*\s]+\/(?:\*|[^\/*\s]+(?:\/[^\/*\s]+)*)`} title="Enter provider/model or provider/*"
            maxLength={KEY_ACCESS_MAX_ENTRY_LENGTH} value={row.model || ""}
            onChange={(e) => update({ model: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          />
          <Button size="sm" variant="outline" disabled={!row.model?.trim()} onClick={add}>Add</Button>
        </div>
      </div>
    </div>
  );
}

function QuotaFields({ row, update }) {
  const hard = row.mode === "hard";
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Input required className="col-span-full" label="Quota name" maxLength={API_KEY_NAME_MAX_LENGTH} pattern=".*\S.*" value={row.name} onChange={(e) => update({ name: e.target.value })} />
      <QuotaLimitFields row={row} update={update} />
      {hard ? (
        <p className="col-span-full text-xs text-text-muted">
          Billed usage counts toward every matching cap. Once exhausted, this cap blocks matching requests even if a weighted quota is still available.
        </p>
      ) : (
        <>
          <Input {...weightProps} label="Weight" value={row.weight} onChange={(e) => update({ weight: e.target.value })} />
          <label className="flex items-center gap-2 text-xs lg:col-span-3">
            <input type="checkbox" className="accent-primary" checked={row.stopOnExhaustion} onChange={(e) => update({ stopOnExhaustion: e.target.checked })} />
            When this tier is reached and this quota is exhausted, block instead of trying lower weights.
          </label>
        </>
      )}
    </div>
  );
}

function RateFields({ row, update }) {
  return (
    <div className="grid gap-3 sm:grid-cols-[1.4fr_1fr_1fr]">
      <Select label="Price rule" options={priceModes} value={row.mode} onChange={(e) => update({ mode: e.target.value, value: "" })} />
      {row.mode === "perMillion" ? <PriceFields prices={row} update={update} /> : (
        <Input
          {...priceProps} label={row.mode === "fixed" ? "USD per request" : "Multiplier (×)"}
          value={row.value ?? ""} onChange={(e) => update({ value: e.target.value })}
        />
      )}
    </div>
  );
}

function TierPreview({ draft, weightedBudget, onChange }) {
  const tiers = new Map();
  const add = (weight, name) => {
    if (weight === "") return;
    const priority = Number(weight);
    if (!tiers.has(priority)) tiers.set(priority, []);
    tiers.get(priority).push(name);
  };
  if (weightedBudget) add(draft.baseWeight, "Key budget (if weighted)");
  draft.quotas.forEach((q, i) => {
    if (q.mode !== "hard") add(q.weight, q.name.trim() || `Quota ${i + 1}`);
  });
  if (!weightedBudget && !tiers.size) return null;
  return (
    <section className="space-y-3 rounded-2xl border border-border p-3">
      <h3 className="font-semibold">Weighted tiers in this set</h3>
      <p className="text-xs leading-relaxed text-text-muted">
        Matching quotas across all sets share a charge at the highest available weight. If any is exhausted, the entire tier is skipped unless that quota blocks fallback. Hard caps apply independently.
      </p>
      {weightedBudget && (
        <Input
          {...weightProps} label="Key budget weight" value={draft.baseWeight} onChange={(e) => onChange({ baseWeight: e.target.value })}
          hint="Only the first set determines the weight of a weighted key budget. Personal quotas come before linked templates."
        />
      )}
      <ol aria-label="Charging order" className="space-y-1 text-xs">
        {[...tiers.keys()].sort((a, b) => b - a).map(weight => (
          <li key={weight} className="flex items-baseline gap-2">
            <span className="shrink-0 rounded bg-primary/10 px-2 py-1 font-medium tabular-nums text-primary">Weight {weight}</span>
            <span className="min-w-0 break-words">{tiers.get(weight).join(" + ")}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RuleList({ quotas, rows, groups, onChange, onBrowse, onAdd }) {
  const rule = quotas ? "Quota" : "Price rule";
  const Fields = quotas ? QuotaFields : RateFields;
  const move = (index, offset) => {
    const next = [...rows];
    const [moved] = next.splice(index, 1);
    next.splice(index + offset, 0, moved);
    onChange(next);
  };
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">{quotas ? "Quotas" : "Pricing rules"}</h3>
      {!quotas && (
        <p className="text-xs leading-relaxed text-text-muted">
          The first matching rule sets the USD charge. Set a fixed price per request, multiply the original price, or replace input and output rates. Token quotas still count tokens.
        </p>
      )}
      {rows.map((row, index) => {
        const title = `${rule} ${index + 1}`;
        const update = (patch) => onChange(rows.map((item) => item === row ? { ...row, ...patch } : item));
        return (
          <fieldset key={row.rowKey} aria-label={title} className="min-w-0 space-y-3 rounded-2xl border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-sm font-semibold">{title}</span>
              <div className="flex">
                {!quotas && (
                  <>
                    <Button variant="ghost" size="sm" icon="arrow_upward" aria-label={`Move ${title} up`} title="Move up" disabled={!index} onClick={() => move(index, -1)} />
                    <Button variant="ghost" size="sm" icon="arrow_downward" aria-label={`Move ${title} down`} title="Move down" disabled={index === rows.length - 1} onClick={() => move(index, 1)} />
                  </>
                )}
                <Button variant="ghost" size="sm" icon="delete" aria-label={`Remove ${title}`} title="Remove" onClick={() => onChange(rows.filter((item) => item !== row))} />
              </div>
            </div>
            <Fields row={row} update={update} />
            <ScopeFields row={row} groups={groups} update={update} onBrowse={() => onBrowse(index)} />
          </fieldset>
        );
      })}
      <Button variant="outline" size="sm" icon="add" disabled={rows.length >= KEY_ACCESS_MAX_ENTRIES} onClick={onAdd}>
        {quotas ? "Add quota" : "Add price rule"}
      </Button>
    </section>
  );
}

export default function QuotaSetEditor({ quotaSet, personal = false, weightedBudget = true, linked, busy, error, onClose, onSave }) {
  const formId = useId();
  const sequence = useRef(0);
  const [draft, setDraft] = useState(() => draftFromSet(quotaSet, personal));
  const [groups, setGroups] = useState([]);
  const [groupError, setGroupError] = useState("");
  const [picker, setPicker] = useState(null);
  const [invalid, setInvalid] = useState("");

  useEffect(() => {
    // Resolve existing group labels on open; new sets need groups only in the picker.
    if (!picker && !quotaSet) return;
    const controller = new AbortController();
    fetch("/api/key-model-groups", { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load model groups.");
        setGroupError("");
        setGroups(data.groups);
      })
      .catch((err) => { if (!controller.signal.aborted) setGroupError(err.message); });
    return () => controller.abort();
  }, [picker, quotaSet]);

  const change = (patch) => {
    setInvalid("");
    setDraft({ ...draft, ...patch });
  };
  const row = picker && draft[picker.list][picker.index];
  const select = (models, remove = false) => {
    const values = models.map((model) => model.value);
    const removed = remove && new Set(values.map((value) => value.toLowerCase()));
    const scope = remove ? row.scope.filter((item) => !removed.has(item.toLowerCase())) : normalizeAllowList([...row.scope, ...values]);
    change({ [picker.list]: draft[picker.list].map((item) => item === row ? { ...item, scope } : item) });
  };

  const submit = (event) => {
    event.preventDefault();
    const quotas = [];
    for (const [index, quota] of draft.quotas.entries()) {
      const parsed = validateKeyLimitInput({ limit: quota });
      if (!parsed.ok) return setInvalid(`Quota ${index + 1}: ${parsed.error}`);
      const hard = quota.mode === "hard";
      quotas.push({
        ...(quota.id && { id: quota.id }),
        ...parsed.value.limit,
        name: quota.name.trim(), scope: scopeOf(quota),
        weight: hard ? 0 : Number(quota.weight),
        stopOnExhaustion: hard || quota.stopOnExhaustion,
      });
    }
    onSave({
      ...(quotaSet?.id && { id: quotaSet.id }),
      name: draft.name.trim(),
      baseWeight: Number(draft.baseWeight),
      quotas: quotas.sort((a, b) => b.weight - a.weight),
      rates: draft.rates.map((rate) => ({
        mode: rate.mode, scope: scopeOf(rate),
        ...(rate.mode === "perMillion" ? pricesOf(rate) : { value: Number(rate.value) }),
      })),
      synthetic: pricesOf(draft.synthetic),
    });
  };

  return (
    <>
      <Modal
        isOpen size="full" title={`${quotaSet ? "Edit" : "New"} ${personal ? "personal quotas" : "quota set"}`} onClose={onClose} closeOnOverlay={false}
        inert={!!picker}
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {(invalid || error) && <p role="alert" className="min-w-0 flex-1 basis-48 break-words text-xs text-red-500">{invalid || error}</p>}
            <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" form={formId} loading={busy}>{personal ? "Apply to draft" : "Save set"}</Button>
          </div>
        }
      >
        <form id={formId} onSubmit={submit}>
          <fieldset className="min-w-0 space-y-5" disabled={busy}>
            {personal && <p className="text-sm text-text-muted">Only this API key uses these quotas. Personal pricing rules run before template rules. Save changes on the next screen.</p>}
            <Input label="Set name" required pattern=".*\S.*" maxLength={API_KEY_NAME_MAX_LENGTH} value={draft.name} onChange={(e) => change({ name: e.target.value })} />
            {linked > 0 && <p className="text-sm text-amber-700 dark:text-amber-400">Saving updates all linked keys ({linked}).</p>}
            <p className="text-xs text-text-muted">
              Leave the scope empty for all models, or choose models, providers (provider/*) or groups. Quotas and prices match the individual model used by a combo. Groups follow membership changes. {" "}
              <Link href="/dashboard/model-groups" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Manage model groups</Link>
            </p>
            {groupError && <p role="alert" className="text-sm text-red-500">{groupError}</p>}
            <TierPreview draft={draft} weightedBudget={weightedBudget} onChange={change} />
            {["quotas", "rates"].map((list) => (
              <RuleList
                key={list} quotas={list === "quotas"} rows={draft[list]} groups={groups}
                onChange={(rows) => change({ [list]: rows })}
                onBrowse={(index) => setPicker({ list, index })}
                onAdd={() => {
                  const rule = list === "quotas" ? { ...newQuota, weight: draft.baseWeight } : newRate;
                  change({ [list]: [...draft[list], { ...rule, rowKey: `new-${sequence.current++}` }] });
                }}
              />
            ))}
            <section className="space-y-3">
              <h3 className="font-semibold">Missing price fallback</h3>
              <p className="text-xs text-text-muted">
                The first set supplies these USD prices when upstream pricing is unavailable. Multipliers apply to fallback prices too.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <PriceFields prices={draft.synthetic} update={(patch) => change({ synthetic: { ...draft.synthetic, ...patch } })} />
              </div>
            </section>
          </fieldset>
        </form>
      </Modal>
      {picker && (
        <ModelSelectModal
          isOpen title="Choose models or groups" onClose={() => setPicker(null)}
          kindFilter="llm" allowProviderWildcard caseInsensitive closeOnSelect={false}
          modelGroups={groups} modelGroupsError={groupError} addedModelValues={row.scope}
          onSelect={(model) => select([model])} onDeselect={(model) => select([model], true)}
          onSelectBatch={(models) => select(models)} onDeselectBatch={(models) => select(models, true)}
        />
      )}
    </>
  );
}

QuotaSetEditor.propTypes = {
  quotaSet: PropTypes.object,
  personal: PropTypes.bool,
  weightedBudget: PropTypes.bool,
  linked: PropTypes.number.isRequired,
  busy: PropTypes.bool.isRequired,
  error: PropTypes.string.isRequired,
  onClose: PropTypes.func.isRequired,
  onSave: PropTypes.func.isRequired,
};
