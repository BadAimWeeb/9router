"use client";

import { useState } from "react";
import ManualConfigModal from "./ManualConfigModal";
import Select from "./Select";
import DemoKeySelect, { useDemoKey } from "./DemoKeySelect";

const RELEASE = "v0.6.3-beta.3";
const REPO = "https://github.com/BadAimWeeb/9router";
const SOURCE = `${REPO}/tree/${RELEASE}/integrations/9router-usage`;
const DIR = `$HOME/.local/share/9router/${RELEASE}`;

function installExtension(tool) {
  return `(
  set -eu
  mkdir -p "${DIR}"
  for file in ${tool}.js quotas.js; do
    curl -fsSL "https://raw.githubusercontent.com/BadAimWeeb/9router/${RELEASE}/integrations/9router-usage/$file" -o "${DIR}/$file"
  done
)`;
}

function ompInstructions(url) {
  return `Configure the 9Router usage extension for Oh My Pi (omp).
1. Review ${SOURCE}. Download omp.js and its sibling quotas.js from that release into "${DIR}". Keep both together. No npm install is needed for the extension.
2. Merge a provider named 9router into ~/.omp/agent/models.yml without replacing other providers or existing model overrides. Use baseUrl ${JSON.stringify(url)}, api openai-completions, authHeader true and discovery.type openai-models-list. Reference NINEROUTER_API_KEY; do not ask me to paste a key into chat or write it to disk.
3. Ask me to enable Show local quotas under the key's settings and export NINEROUTER_API_KEY in my shell if needed. Never print the key.
4. Run omp usage --provider 9router -e "${DIR}/omp.js". Verify named USD and token balances, weights, reset windows and hard stops where configured. An uncapped key reports spend only.
5. Show me how to launch omp -e "${DIR}/omp.js" and open /usage. The extension reads /api/v1/key, with /key/info as a fallback for older gateways. On HTTP 401 check the key; on 403 check Show local quotas. Do not enable upstream account access.`;
}

const examples = [
  { value: "kimi", label: "omp · Kimi multi-quota", tool: "omp", hint: "Shows every balance as a percentage. Run in Bash with Node.js and omp installed. Uses a temporary profile, not your Kimi login." },
  { value: "litellm", label: "omp · LiteLLM fallback", tool: "omp", hint: "One USD budget or spend only. Keeps the 9router provider name and needs no plugin." },
  { value: "omp", label: "omp · 9Router extension", tool: "omp", hint: "Show typed USD and token balances in /usage. Copy the setup prompt into omp or follow the manual steps below." },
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

function quotaConfigs(mode, url, models, key) {
  if (mode === "kimi") return [{ filename: "Bash · temporary quota profile", content: kimiCommand(url, key) }];
  if (mode === "pi") {
    const provider = { baseUrl: url, api: "openai-completions", apiKey: key || "$NINEROUTER_API_KEY", models };
    return [
      { filename: "~/.pi/agent/models.json", content: JSON.stringify({ providers: { "9router": provider } }, null, 2) },
      { filename: "Install the pi extension · Bash", content: installExtension("pi") },
      { filename: "Terminal", content: `pi -e "${DIR}/pi.js" --provider 9router` },
    ];
  }
  const extension = mode === "omp";
  return [
    ...(extension ? [
      { filename: "Setup prompt for omp · no key included", content: ompInstructions(url) },
      { filename: "1. Install the extension · Bash", content: installExtension("omp") },
    ] : []),
    { filename: extension ? "2. Merge into ~/.omp/agent/models.yml" : "~/.omp/agent/models.yml", content: `providers:
  9router:
    baseUrl: ${JSON.stringify(url)}
    apiKey: ${key ? JSON.stringify(key) : "NINEROUTER_API_KEY"}
    api: openai-completions
    authHeader: true
    discovery:
      type: ${extension ? "openai-models-list" : "litellm"}` },
    ...(extension ? [
      { filename: "3. Check balances · Terminal", content: `omp usage --provider 9router -e "${DIR}/omp.js"` },
      { filename: "4. Start omp, then enter /usage", content: `omp -e "${DIR}/omp.js"` },
    ] : [{ filename: "Terminal", content: "omp usage --provider 9router" }]),
  ];
}

export default function QuotaConfigExamples({ onClose, baseUrl, tool, standard, models, apiKeys = [], currentKey }) {
  const [mode, setMode] = useState(tool ? "standard" : "kimi");
  const selection = useDemoKey(apiKeys);
  const { demo, reveal, setReveal } = selection;
  const context = demo || apiKeys.find(key => key.key === currentKey);
  const options = tool ? [
    { value: "standard", label: "Standard model setup", hint: "Use the selected endpoint for model requests." },
    ...examples.filter(example => example.tool === tool.id),
  ] : examples;
  const selected = options.find(example => example.value === mode);
  const buildConfigs = key => mode === "standard"
    ? standard(key || (tool.id === "pi" ? "$NINEROUTER_API_KEY" : "NINEROUTER_API_KEY"))
    : quotaConfigs(mode, baseUrl, models?.length ? models : [{ id: "openai/gpt-4o" }], key);
  const configs = buildConfigs(demo?.key);
  if (demo && !reveal) {
    const masked = buildConfigs("••••••••");
    configs.forEach((config, i) => { config.preview = masked[i].content; });
  }
  return (
    <ManualConfigModal isOpen onClose={onClose} title={tool ? `${tool.name} Configuration` : "Local quota examples"} configs={configs} copyScope={`${mode}-${demo?.id || "env"}`}>
      <Select label="Configuration type" options={options} value={mode} onChange={event => { setMode(event.target.value); setReveal(false); }} hint={selected.hint} />
      <DemoKeySelect selection={selection} />
      {!demo && <p className="text-xs text-text-muted">Set <code>NINEROUTER_API_KEY</code> in your shell before starting {selected.tool || tool.id}.</p>}
      {mode !== "standard" && (
        <p className="text-xs leading-relaxed text-text-muted">
          {context?.localQuotaAccess !== true && <strong>Enable Show local quotas for this key. </strong>}
          {(mode === "omp" || mode === "pi") && <>
            Review the <a className="font-medium text-primary underline" href={SOURCE} target="_blank" rel="noopener noreferrer">9Router extension on GitHub</a> before installing. Keep <code>{mode}.js</code> and <code>quotas.js</code> together. Requires curl and {mode}.
          </>}
          {mode === "pi" && !models?.length && " Replace openai/gpt-4o with an available model."}
        </p>
      )}
    </ManualConfigModal>
  );
}
