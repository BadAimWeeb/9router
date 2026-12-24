"use client";

import { useEffect, useMemo, useState } from "react";
import { stringifyYAML } from "confbox/yaml";
import { ompCompactionConfig, ompDiscoveryProviders, ompWebConfig, piModelOverride } from "../../../integrations/9router-usage/compaction.js";
import { discoveredPiModel } from "../utils/piModels.js";
import ManualConfigModal from "./ManualConfigModal";
import Select from "./Select";
import DemoKeySelect, { useDemoKey } from "./DemoKeySelect";

const SOURCE = "https://github.com/BadAimWeeb/9router/tree/master/integrations/9router-usage";
const PI_DIR = "$HOME/.local/share/9router/usage";
const OMP_DIR = "${PI_CODING_AGENT_DIR:-${PI_CONFIG_DIR:-$HOME/.omp}/agent}/extensions/9router-omp";
const OMP_USAGE = `omp usage --provider 9router -e "${OMP_DIR}/index.js"`;

function extensionSource() {
  return `${window.location.origin}/api/integrations/9router-usage`;
}

function installExtension(tool) {
  const omp = tool === "omp";
  if (omp) return `(
  set -eu
  dir="${OMP_DIR}"
  mkdir -p "$dir/9router-usage" "$dir/9router-processing"
  tmp=$(mktemp -d "$dir/.install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  for file in index.js omp.js quotas.js compaction.js omp.mjs files.mjs gateway.mjs; do
    curl -fsS ${shellQuote(extensionSource())}/"$file" -o "$tmp/$file"
  done
  mv "$tmp/omp.js" "$tmp/quotas.js" "$tmp/compaction.js" "$dir/9router-usage/"
  mv "$tmp/omp.mjs" "$tmp/files.mjs" "$tmp/gateway.mjs" "$dir/9router-processing/"
  mv "$tmp/index.js" "$dir/index.js"
)`;
  return `(
  set -eu
  dir="${PI_DIR}"
  mkdir -p "$dir"
  tmp=$(mktemp -d "$dir/.install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  for file in quotas.js pi.js; do
    curl -fsS ${shellQuote(extensionSource())}/"$file" -o "$tmp/$file"
  done
  mv "$tmp/quotas.js" "$tmp/pi.js" "$dir/"
)`;
}

function ompInstructions(url) {
  return `Install the unified 9Router omp extension for the provider at ${url}. Download index.js from ${extensionSource()}/ into extensions/9router-omp/. From the same URL put omp.js, quotas.js and compaction.js in its 9router-usage/ subdirectory, and omp.mjs, files.mjs and gateway.mjs in its 9router-processing/ subdirectory. Register only the new index.js in config.yml; remove old 9Router usage and processing extension registrations and move any old auto-loaded 9Router extension folders outside extensions/. Preserve all other settings and credentials.`;
}

const examples = [
  { value: "kimi", label: "omp · Kimi multi-quota", tool: "omp", hint: "Shows every balance as a percentage. Run in Bash with Node.js and omp installed. Uses a temporary profile, not your Kimi login." },
  { value: "litellm", label: "omp · LiteLLM fallback", tool: "omp", hint: "One USD budget or spend only. Keeps the 9router provider name and needs no plugin." },
  { value: "omp", label: "omp · 9Router extension", tool: "omp", hint: "Live model discovery and /usage. No per-model YAML needed. Copy the setup prompt into omp or follow the manual steps below." },
  { value: "pi", label: "pi · 9Router extension", tool: "pi", hint: "Install both files, select a 9router model and enter /9router-usage." },
];

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function kimiCommand(url, key) {
  // Use a disposable credential store. Built-in Kimi probes require a stored
  // API key and the explicit provider URL, not just a models.yml key reference.
  return `(
  set -eu
  ${key ? `export NINEROUTER_API_KEY=${shellQuote(key)}` : ': "${NINEROUTER_API_KEY:?Set NINEROUTER_API_KEY first}"'}
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  export PI_CODING_AGENT_DIR="$tmp/agent" KIMI_CODE_BASE_URL=${shellQuote(url)}
  cd "$tmp"
  mkdir "$PI_CODING_AGENT_DIR"
  node -e '
    const fs = require("node:fs");
    const provider = {baseUrl: process.env.KIMI_CODE_BASE_URL};
    fs.writeFileSync("agent/models.yml", JSON.stringify({providers: {"kimi-code": provider}}));
    const credential = {type: "api_key", key: process.env.NINEROUTER_API_KEY};
    console.log(JSON.stringify({version: 1, credentials: [{provider: "kimi-code", credential}]}));
  ' | omp auth import -
  omp usage --no-extensions --provider kimi-code
)`;
}

function useModelDiscovery(key, enabled) {
  const [result, setResult] = useState(null);
  // Share one snapshot across configuration types, never across credentials.
  const ready = result !== null && result.key === key;
  useEffect(() => {
    if (!enabled || ready) return;
    const controller = new AbortController();
    fetch("/api/v1/models", {
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
      headers: key ? { Authorization: `Bearer ${key}` } : {},
    })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!controller.signal.aborted) setResult({ key, models: Array.isArray(data?.data) ? data.data : null });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key, models: null });
      });
    return () => controller.abort();
  }, [enabled, key, ready]);
  return ready ? result.models : undefined;
}

function modelConfig(harness, url, discovered, selected) {
  if (harness === "pi") {
    const catalog = new Map(discovered?.map(model => [model.id, model]));
    const entries = selected?.length ? selected : Array.from(catalog.values(), discoveredPiModel);
    const models = [];
    let responses = 0;
    for (const entry of entries) {
      const model = catalog.get(entry.id);
      if (discovered && !model) continue;
      const override = model ? piModelOverride(model, url) : {};
      if (override.api === "openai-responses") responses++;
      models.push({ ...entry, ...override });
    }
    return { models, responses, omitted: entries.length - models.length };
  }

  const { models = [], modelOverrides = {} } = ompCompactionConfig(discovered || [], url);
  const overrides = Object.entries(modelOverrides);
  const v2 = overrides.filter(([, value]) => value.remoteCompaction.v2StreamingEnabled).length;
  return { models, modelOverrides, responses: overrides.length, messages: models.length, v2 };
}

function quotaConfigs(mode, harness, url, config, key) {
  if (mode === "kimi") return [{ filename: "Bash · temporary quota profile", content: kimiCommand(url, key) }];
  if (harness === "pi") {
    const provider = { baseUrl: url, api: "openai-completions", apiKey: key || "$NINEROUTER_API_KEY", models: config.models };
    return [
      ...(config.models.length ? [
        { filename: "~/.pi/agent/models.json", content: JSON.stringify({ providers: { "9router": provider } }, null, 2) },
      ] : []),
      ...(mode === "pi" ? [
        { filename: "Install the pi extension · Bash", content: installExtension("pi") },
        { filename: "Terminal", content: `pi -e "${PI_DIR}/pi.js" --provider 9router` },
      ] : []),
    ];
  }
  const extension = mode === "omp";
  const web = ompWebConfig(url, key || "<your 9Router API key>");
  return [
    ...(extension ? [
      { filename: "Install prompt for omp · no key included", content: ompInstructions(url) },
      { filename: "1. Install in the default omp profile · Bash", content: installExtension("omp") },
      { filename: "2. Add to ~/.omp/agent/config.yml · replace older 9Router entries", content: "extensions:\n  - ~/.omp/agent/extensions/9router-omp/index.js" },
    ] : []),
    { filename: "Merge into ~/.omp/agent/models.yml · keep existing settings", content: stringifyYAML({
      providers: {
        "9router": {
          baseUrl: url,
          apiKey: key || "NINEROUTER_API_KEY",
          api: "openai-completions",
          authHeader: true,
          disableStrictTools: true,
          discovery: { type: mode === "litellm" ? "litellm" : "openai-models-list" },
          ...(!extension && config.models.length && { models: config.models }),
          ...(!extension && config.responses && { modelOverrides: config.modelOverrides }),
        },
        ...ompDiscoveryProviders(url, key || "NINEROUTER_API_KEY"),
      },
    }) },
    { filename: "Optional · 9Router web search and fetch · merge into ~/.omp/agent/config.yml",
      content: stringifyYAML(web.settings) },
    { filename: "Optional · required for web fetch · set in the shell that starts omp",
      content: Object.entries(web.env).map(([name, value]) => `export ${name}=${shellQuote(value)}`).join("\n") },
    ...(extension ? [
      { filename: "4. Restart omp normally · settings sync automatically", content: "omp" },
      { filename: "5. Enter /usage in omp, or check from a separate terminal", content: OMP_USAGE },
    ] : mode === "litellm" ? [{ filename: "Terminal", content: "omp usage --provider 9router" }] : []),
  ];
}

export default function QuotaConfigExamples({ onClose, baseUrl, tool, models, apiKeys = [], currentKey }) {
  const [mode, setMode] = useState(tool ? "standard" : "kimi");
  const selection = useDemoKey(apiKeys);
  const { demo, reveal, setReveal } = selection;
  const options = tool ? [
    { value: "standard", label: "Standard model setup", hint: "Use the selected endpoint for model requests." },
    ...examples.filter(example => example.tool === tool.id),
  ] : examples;
  const selected = options.find(example => example.value === mode);
  const harness = selected.tool || tool.id;
  const discover = mode !== "kimi" && mode !== "omp";
  const discovered = useModelDiscovery(demo?.key || currentKey, discover);
  const loading = discover && discovered === undefined;
  const config = useMemo(() => discover && !loading ? modelConfig(harness, baseUrl, discovered, models) : null,
    [discover, loading, harness, baseUrl, discovered, models]);
  const buildConfigs = key => quotaConfigs(mode, harness, baseUrl, config, key);
  const configs = loading ? [] : buildConfigs(demo?.key);
  if (!loading && demo && !reveal) {
    const masked = buildConfigs("••••••••");
    configs.forEach((config, i) => { config.preview = masked[i].content; });
  }
  return (
    <ManualConfigModal isOpen onClose={onClose} title={tool ? `${tool.name} Configuration` : "Local quota examples"} configs={configs} copyScope={`${mode}-${demo?.id || "env"}`}>
      <Select label="Configuration type" options={options} value={mode} onChange={event => { setMode(event.target.value); setReveal(false); }} hint={selected.hint} />
      <DemoKeySelect selection={selection} />
      {!demo && <p className="text-xs text-text-muted">Set <code>NINEROUTER_API_KEY</code> in your shell before starting {harness}.</p>}
      {harness === "omp" && mode !== "kimi" && <p className="text-xs leading-relaxed text-text-muted">
        Restart omp to discover speech, dictation, image, and embedding models under <code>9router-media</code>, and decision models under <code>9router-judge</code>. Existing role assignments are unchanged. The 9Router omp extension discovers video and rerank models and adds web fetch without Firecrawl environment variables. The optional settings below configure native web search and the built-in URL reader.
      </p>}
      {discover && <div className="text-xs leading-relaxed text-text-muted" role="status">
        {loading ? "Checking model capabilities on this 9Router instance…" : <>
          {discovered === null ? "Model discovery failed. No native compaction overrides included. Check the key and reopen this example." : <>
            {harness === "pi" ? <>
              {config.responses} of {config.models.length} models use Responses. Pi selects the transport only; it does not read omp’s remote compaction settings.
              {config.omitted > 0 && ` ${config.omitted} selected models aren’t listed for this key and were omitted.`}
            </> : <>
              Native compaction across {discovered.length} models: {config.responses} Responses ({config.v2} streaming V2), {config.messages} Messages. Other models keep the default compaction behavior.
            </>}
            {" "}Based on this instance’s model list{demo ? " for the demo key" : currentKey ? " for the selected key" : " without a key"}. Regenerate if the endpoint or key differs.
          </>}
          {harness === "pi" && !config.models.length && " No Pi configuration to copy. Select an available model or choose another key."}
        </>}
      </div>}
      {mode !== "standard" && (
        <p className="text-xs leading-relaxed text-text-muted">
          Every active key can read its own local quotas.{" "}
          {(mode === "omp" || mode === "pi") && <>
            Review the <a className="font-medium text-primary underline" href={mode === "omp" ? "https://github.com/BadAimWeeb/9router/blob/master/integrations/omp.js" : SOURCE} target="_blank" rel="noopener noreferrer">9Router extension on GitHub</a> before installing from this instance. Requires curl and {mode}.
            {mode === "omp" && <> Remove the old usage and processing registrations and move any old auto-loaded 9Router extension folders outside <code>extensions/</code> before restarting. For a named profile, use its agent directory for the extension and <code>models.yml</code>.</>}
          </>}
        </p>
      )}
    </ManualConfigModal>
  );
}
