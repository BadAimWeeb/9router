"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Badge, Button, Input, Modal, Select } from "@/shared/components";

const VARIANT_CONFIG = {
  openai: {
    title: "Add OpenAI Compatible",
    type: "openai-compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    namePlaceholder: "OpenAI Compatible (Prod)",
    prefixPlaceholder: "oc-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your OpenAI-compatible API.",
    modelIdPlaceholder: "e.g. gpt-4, claude-3-opus",
    hasApiType: true,
  },
  anthropic: {
    title: "Add Anthropic Compatible",
    type: "anthropic-compatible",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    namePlaceholder: "Anthropic Compatible (Prod)",
    prefixPlaceholder: "ac-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your Anthropic-compatible API. The system will append /messages.",
    modelIdPlaceholder: "e.g. claude-3-opus",
    hasApiType: false,
  },
};

const API_TYPE_OPTIONS = [
  { value: "chat", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
];

function AddCompatibleModal({ variant, isOpen, onClose, onCreated }) {
  const config = VARIANT_CONFIG[variant];
  const initialFormData = () => ({
    name: "",
    prefix: "",
    ...(config.hasApiType ? { apiType: "chat" } : {}),
    baseUrl: config.defaultBaseUrl,
    customBody: "",
  });

  const [formData, setFormData] = useState(initialFormData);
  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

  let customBody = {};
  let customBodyError = "";
  try {
    customBody = JSON.parse(formData.customBody.trim() || "{}");
    if (!customBody || typeof customBody !== "object" || Array.isArray(customBody)) {
      customBodyError = "Custom body must be a JSON object.";
    }
  } catch {
    customBodyError = "Enter a valid JSON object.";
  }

  const resetCheck = () => {
    setCheckKey("");
    setCheckModelId("");
    setValidationResult(null);
  };

  const handleClose = () => {
    if (submitting || validating) return;
    resetCheck();
    setSaveError("");
    onClose();
  };

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    if (customBodyError) return;
    setSubmitting(true);
    setSaveError("");
    try {
      const res = await fetch("/api/provider-nodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.name,
          prefix: formData.prefix,
          ...(config.hasApiType ? { apiType: formData.apiType } : {}),
          baseUrl: formData.baseUrl,
          type: config.type,
          customBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not create the provider node.");
      setFormData(initialFormData());
      resetCheck();
      onCreated(data.node);
    } catch (error) {
      setSaveError(error.message || "Could not create the provider node.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleValidate = async () => {
    if (customBodyError) return;
    setValidating(true);
    try {
      const res = await fetch("/api/provider-nodes/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: formData.baseUrl,
          apiKey: checkKey,
          type: config.type,
          apiType: formData.apiType,
          modelId: checkModelId.trim() || undefined,
          customBody,
        }),
      });
      const data = await res.json();
      setValidationResult(data);
    } catch {
      setValidationResult({ valid: false, error: "Network error" });
    } finally {
      setValidating(false);
    }
  };

  const renderValidationResult = () => {
    if (!validationResult) return null;
    const { valid, error, method } = validationResult;
    if (valid) {
      return (
        <>
          <Badge variant="success">Valid</Badge>
          {method && (
            <span className="text-sm text-text-muted">(via inference test)</span>
          )}
        </>
      );
    }
    return (
      <div className="flex flex-col gap-1">
        <Badge variant="error">Invalid</Badge>
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    );
  };

  return (
    <Modal isOpen={isOpen} title={config.title} onClose={handleClose}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="add-compatible-custom-body" className="text-sm font-medium text-text-main">
            Custom Body (JSON)
          </label>
          <textarea
            id="add-compatible-custom-body"
            value={formData.customBody}
            onChange={(e) => setFormData({ ...formData, customBody: e.target.value })}
            placeholder="{}"
            rows={5}
            aria-invalid={!!customBodyError}
            aria-describedby="add-compatible-custom-body-hint"
            className="w-full py-2.5 px-3 text-[16px] sm:text-sm font-mono text-text-main bg-surface-2 rounded-[10px] border border-border focus:outline-none focus:ring-2 focus:ring-brand-500/30"
          />
          <p id="add-compatible-custom-body-hint" className="text-xs text-text-muted">
            Custom keys override request fields. Use dots for nested paths (metadata.region). In JSON, use {"\\\\."} for a literal dot and {"\\\\\\\\"} for a literal backslash. Object values replace their target. Leave empty or use {"{}"} for no overrides.
          </p>
          {customBodyError && <p role="alert" className="text-xs text-red-500">{customBodyError}</p>}
        </div>
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={config.namePlaceholder}
          hint="Required. A friendly label for this node."
        />
        <Input
          label="Prefix"
          value={formData.prefix}
          onChange={(e) => setFormData({ ...formData, prefix: e.target.value })}
          placeholder={config.prefixPlaceholder}
          hint="Required. Used as the provider prefix for model IDs."
        />
        {config.hasApiType && (
          <Select
            label="API Type"
            options={API_TYPE_OPTIONS}
            value={formData.apiType}
            onChange={(e) => { setFormData({ ...formData, apiType: e.target.value }); setValidationResult(null); }}
          />
        )}
        <Input
          label="Base URL"
          value={formData.baseUrl}
          onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
          placeholder={config.defaultBaseUrl}
          hint={config.baseUrlHint}
        />
        <Input
          label="API Key (for Check)"
          type="password"
          value={checkKey}
          onChange={(e) => setCheckKey(e.target.value)}
        />
        <Input
          label="Model ID (optional)"
          value={checkModelId}
          onChange={(e) => setCheckModelId(e.target.value)}
          placeholder={config.modelIdPlaceholder}
          hint="Enter a model ID to test inference and custom body overrides. Leave blank to check /models."
        />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button
            onClick={handleValidate}
            disabled={!checkKey || validating || submitting || !!customBodyError || !formData.baseUrl.trim()}
            variant="secondary"
            className="w-full sm:w-auto"
          >
            {validating ? "Checking..." : "Check"}
          </Button>
          {renderValidationResult()}
        </div>
        {saveError && <p role="alert" className="text-sm text-red-500">{saveError}</p>}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            onClick={handleSubmit}
            fullWidth
            disabled={
              !formData.name.trim() ||
              !formData.prefix.trim() ||
              !formData.baseUrl.trim() ||
              !!customBodyError || validating || submitting
            }
          >
            {submitting ? "Creating..." : "Create"}
          </Button>
          <Button onClick={handleClose} variant="ghost" fullWidth disabled={submitting || validating}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

AddCompatibleModal.propTypes = {
  variant: PropTypes.oneOf(["openai", "anthropic"]).isRequired,
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onCreated: PropTypes.func.isRequired,
};

export default AddCompatibleModal;
