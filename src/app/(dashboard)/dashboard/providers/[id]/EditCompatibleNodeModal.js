"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Button, Badge, Input, Modal, Select } from "@/shared/components";

export default function EditCompatibleNodeModal({ isOpen, node, onSave, onClose, isAnthropic }) {
  const [formData, setFormData] = useState({
    name: "",
    prefix: "",
    apiType: "chat",
    baseUrl: "https://api.openai.com/v1",
    customBody: "",
  });
  const [saving, setSaving] = useState(false);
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

  useEffect(() => {
    if (node) {
      setFormData({
        name: node.name || "",
        prefix: node.prefix || "",
        apiType: node.apiType || "chat",
        baseUrl: node.baseUrl || (isAnthropic ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"),
        customBody: JSON.stringify(node.customBody || {}, null, 2),
      });
      setCheckKey("");
      setCheckModelId("");
      setValidationResult(null);
      setSaveError("");
    }
  }, [node, isAnthropic, isOpen]);

  const apiTypeOptions = [
    { value: "chat", label: "Chat Completions" },
    { value: "responses", label: "Responses API" },
  ];

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    if (customBodyError) return;
    setSaving(true);
    setSaveError("");
    try {
      const payload = {
        name: formData.name,
        prefix: formData.prefix,
        baseUrl: formData.baseUrl,
        customBody,
      };
      if (!isAnthropic) {
        payload.apiType = formData.apiType;
      }
      await onSave(payload);
    } catch (error) {
      setSaveError(error.message || "Could not update the provider node.");
    } finally {
      setSaving(false);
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
          type: isAnthropic ? "anthropic-compatible" : "openai-compatible",
          apiType: isAnthropic ? undefined : formData.apiType,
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

  if (!node) return null;

  return (
    <Modal isOpen={isOpen} title={`Edit ${isAnthropic ? "Anthropic" : "OpenAI"} Compatible`} onClose={() => { if (!saving && !validating) onClose(); }}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="edit-compatible-custom-body" className="text-sm font-medium text-text-main">
            Custom Body (JSON)
          </label>
          <textarea
            id="edit-compatible-custom-body"
            value={formData.customBody}
            onChange={(e) => setFormData({ ...formData, customBody: e.target.value })}
            placeholder="{}"
            rows={5}
            aria-invalid={!!customBodyError}
            aria-describedby="edit-compatible-custom-body-hint"
            className="w-full py-2.5 px-3 text-[16px] sm:text-sm font-mono text-text-main bg-surface-2 rounded-[10px] border border-border focus:outline-none focus:ring-2 focus:ring-brand-500/30"
          />
          <p id="edit-compatible-custom-body-hint" className="text-xs text-text-muted">
            Custom keys override request fields. Use dots for nested paths (metadata.region). In JSON, use {"\\\\."} for a literal dot and {"\\\\\\\\"} for a literal backslash. Object values replace their target. Leave empty or use {"{}"} to clear overrides.
          </p>
          {customBodyError && <p role="alert" className="text-xs text-red-500">{customBodyError}</p>}
        </div>
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={`${isAnthropic ? "Anthropic" : "OpenAI"} Compatible (Prod)`}
          hint="Required. A friendly label for this node."
        />
        <Input
          label="Prefix"
          value={formData.prefix}
          onChange={(e) => setFormData({ ...formData, prefix: e.target.value })}
          placeholder={isAnthropic ? "ac-prod" : "oc-prod"}
          hint="Required. Used as the provider prefix for model IDs."
        />
        {!isAnthropic && (
          <Select
            label="API Type"
            options={apiTypeOptions}
            value={formData.apiType}
            onChange={(e) => { setFormData({ ...formData, apiType: e.target.value }); setValidationResult(null); }}
          />
        )}
        <Input
          label="Base URL"
          value={formData.baseUrl}
          onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
          placeholder={isAnthropic ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"}
          hint={`Use the base URL (ending in /v1) for your ${isAnthropic ? "Anthropic" : "OpenAI"}-compatible API.`}
        />
        <div className="flex gap-2">
          <Input
            label="API Key (for Check)"
            type="password"
            value={checkKey}
            onChange={(e) => setCheckKey(e.target.value)}
            className="flex-1"
          />
          <div className="pt-6">
            <Button onClick={handleValidate} disabled={!checkKey || validating || saving || !!customBodyError || !formData.baseUrl.trim()} variant="secondary">
              {validating ? "Checking..." : "Check"}
            </Button>
          </div>
        </div>
        <Input
          label="Model ID (optional)"
          value={checkModelId}
          onChange={(e) => setCheckModelId(e.target.value)}
          placeholder="e.g. my-model-id"
          hint="Enter a model ID to test inference and custom body overrides. Leave blank to check /models."
        />
        {validationResult && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={validationResult.valid ? "success" : "error"}>
              {validationResult.valid ? "Valid" : "Invalid"}
            </Badge>
            {validationResult.error && <p role="alert" className="text-sm text-red-500">{validationResult.error}</p>}
          </div>
        )}
        {saveError && <p role="alert" className="text-sm text-red-500">{saveError}</p>}
        <div className="flex gap-2">
          <Button onClick={handleSubmit} fullWidth disabled={!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim() || !!customBodyError || validating || saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
          <Button onClick={onClose} variant="ghost" fullWidth disabled={saving || validating}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

EditCompatibleNodeModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  node: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    prefix: PropTypes.string,
    apiType: PropTypes.string,
    baseUrl: PropTypes.string,
    customBody: PropTypes.object,
  }),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  isAnthropic: PropTypes.bool,
};
