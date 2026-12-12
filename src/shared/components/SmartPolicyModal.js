"use client";

import { useState, useEffect } from "react";
import Modal from "./Modal";
import Button from "./Button";
import Badge from "./Badge";

const QUICK_THRESHOLDS = [60, 70, 75, 80, 85, 90];

export default function SmartPolicyModal({
  isOpen,
  onClose,
  comboName,
  currentPolicy = "smart",
  currentThreshold = 80,
  models,
  routingInstructions = "",
  modelHints = {},
  onSave,
}) {
  const [selectedPolicy, setSelectedPolicy] = useState("smart");
  const [threshold, setThreshold] = useState(80);
  const [instructions, setInstructions] = useState(routingInstructions);
  const [hints, setHints] = useState(modelHints);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const members = [...new Set(models)];

  useEffect(() => {
    if (isOpen) {
      setSelectedPolicy(["strict", "per-turn", "custom"].includes(currentPolicy) ? currentPolicy : "smart");
      const pct = Math.round(currentThreshold * (currentThreshold <= 1 ? 100 : 1));
      setThreshold(pct >= 50 && pct <= 95 ? pct : 80);
    }
  }, [isOpen, currentPolicy, currentThreshold]);

  const handleSave = async () => {
    const finalThreshold = selectedPolicy === "custom"
      ? threshold / 100
      : selectedPolicy === "smart"
        ? 0.8
        : 0;

    setSaving(true);
    setSaveError(false);
    try {
      const saved = await onSave({
        smartPolicy: selectedPolicy,
        sessionSticky: selectedPolicy !== "per-turn",
        confidenceThreshold: finalThreshold,
        routingInstructions: instructions.trim(),
        modelHints: Object.fromEntries(members
          .map((model) => [model, Object.hasOwn(hints, model) ? hints[model].trim() : ""])
          .filter(([, hint]) => hint)),
      });
      if (saved === false) setSaveError(true);
      else onClose();
    } catch (error) {
      console.log("Error saving routing policy:", error);
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const policies = [
    {
      id: "smart",
      title: "Smart Switch",
      badge: <><span>Adaptive</span> ≥80%</>,
      badgeVariant: "success",
      icon: "auto_mode",
      recommended: true,
      desc: "Preserves warm prompt cache across turns. Seamlessly switches models if the conversation topic shifts with high confidence (≥80%).",
    },
    {
      id: "strict",
      title: "Strict Lock",
      badge: "1 Task = 1 Session",
      badgeVariant: "default",
      icon: "lock",
      desc: "Selects a model at the start of a session and reuses it on later turns without calling System One again.",
    },
    {
      id: "per-turn",
      title: "Per-Turn",
      badge: "Dynamic",
      badgeVariant: "default",
      icon: "refresh",
      desc: "Evaluates System One independently on every prompt without session stickiness.",
    },
    {
      id: "custom",
      title: "Custom Threshold",
      badge: <><span>Adaptive</span> ≥{threshold}%</>,
      badgeVariant: "default",
      icon: "tune",
      desc: "Configure your own confidence threshold required to trigger a model switch.",
    },
  ];

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!saving) onClose(); }}
      title="Router Policy"
      size="lg"
    >
      <div className="flex flex-col gap-4">
        {comboName && <p data-i18n-skip className="break-all text-sm font-medium">{comboName}</p>}
        <p className="text-xs text-text-muted">
          Choose how the System One router manages model selection across conversation turns:
        </p>

        <fieldset disabled={saving} className="flex min-w-0 flex-col gap-2.5">
          <legend className="sr-only">Router Policy</legend>
          {policies.map((p) => {
            const isSelected = selectedPolicy === p.id;
            return (
              <div key={p.id}
                className={`relative flex flex-col rounded-[14px] border p-3 transition-colors focus-within:ring-2 focus-within:ring-primary/40 ${
                  isSelected
                    ? "border-brand-500 bg-brand-500/5"
                    : "border-border/60 hover:border-border hover:bg-black/[0.01] dark:hover:bg-white/[0.01]"
                }`}>
                <label className="cursor-pointer">
                  <input type="radio" name="smart-routing-policy" className="sr-only" checked={isSelected}
                    tabIndex={isSelected ? 0 : -1} onChange={() => setSelectedPolicy(p.id)} />
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-wrap items-center gap-2">
                      <span aria-hidden="true" className={`size-4 rounded-full border flex items-center justify-center shrink-0 ${
                        isSelected ? "border-brand-500 bg-brand-500/10" : "border-border-subtle bg-surface"
                      }`}>
                        {isSelected && <span className="size-1.5 rounded-full bg-brand-500" />}
                      </span>
                      <span aria-hidden="true" className="material-symbols-outlined text-[15px] leading-none text-text-muted">{p.icon}</span>
                      <span className="text-sm font-medium text-text-main">{p.title}</span>
                      {p.recommended && (
                        <span className="text-[10px] uppercase tracking-wide font-semibold text-primary bg-brand-500/10 px-1.5 py-0.5 rounded">
                          Recommended
                        </span>
                      )}
                    </span>
                    <Badge variant={p.badgeVariant} size="sm">{p.badge}</Badge>
                  </span>
                  <span className="block text-xs text-text-muted mt-1.5 pl-6 leading-relaxed">{p.desc}</span>
                </label>

                {/* Custom Threshold Slider & Chips */}
                {p.id === "custom" && isSelected && (
                  <div className="mt-3 pl-6 pt-3 border-t border-border/40 flex flex-col gap-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-text-muted">Switch Confidence Threshold:</span>
                      <span className="font-mono font-semibold text-primary text-sm">{threshold}%</span>
                    </div>

                    <input
                      type="range"
                      aria-label="Switch confidence threshold"
                      min="50"
                      max="95"
                      step="1"
                      value={threshold}
                      onChange={(e) => setThreshold(Number(e.target.value))}
                      className="w-full accent-primary cursor-pointer h-1.5 bg-black/10 dark:bg-white/10 rounded-lg appearance-none"
                    />

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[10px] text-text-muted mr-1">Presets:</span>
                      {QUICK_THRESHOLDS.map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setThreshold(pct)}
                          className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                            threshold === pct
                              ? "bg-brand-500/10 text-primary font-semibold"
                              : "bg-black/5 dark:bg-white/5 text-text-muted hover:text-text-main"
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </fieldset>

        <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3 border-t border-border pt-3">
          <legend className="text-sm font-medium">Routing preferences</legend>
          <p className="text-xs text-text-muted">
            Only System One sees these preferences. Smart Switch and Custom Threshold still require enough confidence to switch. Strict Lock uses them only when it needs a new model.
          </p>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Routing instructions
            <textarea rows={3} maxLength={2000} value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Prefer the fast model for routine work; use the stronger model for complex debugging."
              className="lg-inset w-full rounded-[14px] px-3 py-2 text-sm font-normal text-text-main" />
          </label>
          {members.map((model) => (
            <label key={model} className="flex flex-col gap-1 text-xs font-medium">
              <span>Routing hint: <code className="break-all">{model}</code></span>
              <textarea rows={2} maxLength={500} value={Object.hasOwn(hints, model) ? hints[model] : ""}
                onChange={(e) => setHints((previous) => ({ ...previous, [model]: e.target.value }))}
                className="lg-inset w-full rounded-[14px] px-3 py-2 text-sm font-normal text-text-main" />
            </label>
          ))}
        </fieldset>

        {/* Prompt Cache Benefit Callout */}
        <div className="rounded-xl border border-brand-500/20 bg-brand-500/[0.03] p-3 text-xs flex items-start gap-2.5">
          <span className="material-symbols-outlined text-primary text-[18px] shrink-0 mt-0.5">
            bolt
          </span>
          <div className="text-text-muted leading-relaxed">
            <span className="font-medium text-text-main">Prompt Cache Benefits: </span>
            Retaining the same model across session turns keeps upstream prompt caches warm,
            reducing input token costs by up to <strong className="text-text-main">90%</strong> and
            cutting latency in half (Claude Prompt Cache, DeepSeek KV-cache, Gemini Implicit Cache).
          </div>
        </div>
        {saveError && <p role="alert" className="text-xs text-red-500">Could not save routing policy. Try again.</p>}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/40">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={handleSave} loading={saving}>
            Save Policy
          </Button>
        </div>
      </div>
    </Modal>
  );
}
