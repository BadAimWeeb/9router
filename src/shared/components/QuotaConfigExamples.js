"use client";

import { useEffect, useMemo, useState } from "react";
import { ompCompactionConfig, ompDiscoveryProviders, ompWebConfig, piModelOverride } from "../../../integrations/9router-usage/compaction.js";
import { discoveredPiModel } from "../utils/piModels.js";
import ManualConfigModal from "./ManualConfigModal";
import Select from "./Select";
import DemoKeySelect, { useDemoKey } from "./DemoKeySelect";

const SOURCE = "https://github.com/BadAimWeeb/9router/tree/master/integrations/9router-usage";
const PI_DIR = "$HOME/.local/share/9router/usage";
const OMP_DIR = "${PI_CODING_AGENT_DIR:-${PI_CONFIG_DIR:-$HOME/.omp}/agent}/extensions/9router-usage";
const OMP_USAGE = `omp usage --provider 9router -e "${OMP_DIR}/index.js"`;

function extensionSource() {
  return `${window.location.origin}/api/integrations/9router-usage`;
}

function installExtension(tool) {
  const omp = tool === "omp";
  return `(
  set -eu
  dir="${omp ? OMP_DIR : PI_DIR}"
  mkdir -p "$dir"
  tmp=$(mktemp -d "$dir/.install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  for file in quotas.js${omp ? " compaction.js" : ""} ${tool}.js; do
    curl -fsS ${shellQuote(extensionSource())}/"$file" -o "$tmp/$file"
  done
  mv "$tmp/quotas.js"${omp ? ' "$tmp/compaction.js"' : ""} "$dir/"
  mv "$tmp/${tool}.js" "$dir/${omp ? "index" : "pi"}.js"
)`;
}

function ompInstructions(url) {
  return `Install the BadAimWeeb/9router usage and compaction plugin (${SOURCE}) in my active omp profile for the 9router provider at ${url}. Download omp.js (save as index.js), quotas.js and compaction.js from ${extensionSource()}/ into extensions/9router-usage/. Register index.js once in config.yml under extensions. Preserve all other settings and credentials.`;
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
  // JSON flow values are valid YAML, including model IDs with ':' or '#'.
  const lines = [];
  if (models.length) {
    lines.push("    models:");
    for (const model of models) lines.push(`      - ${JSON.stringify(model)}`);
  }
  if (overrides.length) {
    lines.push("    modelOverrides:");
    for (const [id, override] of overrides) lines.push(`      ${JSON.stringify(id)}: ${JSON.stringify(override)}`);
  }
  return { yaml: lines.length ? `\n${lines.join("\n")}` : "", responses: overrides.length, messages: models.length, v2 };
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
      { filename: "2. Add once to ~/.omp/agent/config.yml · keep existing extensions", content: "extensions:\n  - ~/.omp/agent/extensions/9router-usage/index.js" },
    ] : []),
    { filename: "Merge into ~/.omp/agent/models.yml · keep existing settings", content: `providers:
  9router:
    baseUrl: ${JSON.stringify(url)}
    apiKey: ${key ? JSON.stringify(key) : "NINEROUTER_API_KEY"}
    api: openai-completions
    authHeader: true
    disableStrictTools: true
    discovery:
      type: ${mode === "litellm" ? "litellm" : "openai-models-list"}${extension ? "" : config.yaml}
${Object.entries(ompDiscoveryProviders(url, key || "NINEROUTER_API_KEY")).map(([id, provider]) => `  ${id}: ${JSON.stringify(provider)}`).join("\n")}` },
    { filename: "Optional · 9Router web search and fetch · merge into ~/.omp/agent/config.yml",
      content: Object.entries(web.settings).map(([section, values]) => `${section}:\n${Object.entries(values).map(([name, value]) => `  ${name}: ${JSON.stringify(value)}`).join("\n")}`).join("\n") },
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
        Restart omp to discover speech, dictation, image, and embedding models under <code>9router-media</code>, and decision models under <code>9router-judge</code>. Assign them to omp roles only if you want to change those assignments. No model IDs are written to YAML. Web search and fetch use the optional settings below. omp has no native video generation tool; use the 9Router processing extension for that.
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
            Review the <a className="font-medium text-primary underline" href={SOURCE} target="_blank" rel="noopener noreferrer">9Router extension on GitHub</a> before installing from this instance. Requires curl and {mode}.
            {mode === "omp" && <> The installer saves <code>omp.js</code> as <code>index.js</code>. Start omp without <code>-e</code>. Only the standalone usage check needs the explicit path. For a named profile, use its agent directory for both the extension and <code>models.yml</code>, and run omp with that profile.</>}
          </>}
        </p>
      )}
    </ManualConfigModal>
  );
}
