"use client";

import { useState } from "react";
import ManualConfigModal from "./ManualConfigModal";
import Select from "./Select";

const examples = [
  { value: "kimi", label: "omp · Kimi multi-quota", tool: "omp", hint: "Shows every balance as a percentage. Run in Bash with Node.js and omp installed. Uses a temporary profile, not your Kimi login." },
  { value: "litellm", label: "omp · LiteLLM fallback", tool: "omp", hint: "One USD budget or spend only. Keeps the 9router provider name and needs no plugin." },
  { value: "omp", label: "omp · 9Router plugin", tool: "omp", hint: "Typed USD and token balances in /usage. Run the command from the 9Router repository." },
  { value: "pi", label: "pi · 9Router plugin", tool: "pi", hint: "Run from the 9Router repository, select a 9router model and enter /9router-usage." },
];

function kimiCommand(url) {
  // Use a disposable credential store. Built-in Kimi probes require a stored
  // API key and the explicit provider URL, not just a models.yml key reference.
  const quoted = `'${url.replaceAll("'", "'\\''")}'`;
  return `(
  set -eu
  : "\${NINEROUTER_API_KEY:?Set NINEROUTER_API_KEY first}"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  export PI_CODING_AGENT_DIR="$tmp/agent" KIMI_CODE_BASE_URL=${quoted}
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

function quotaConfigs(mode, url, models) {
  if (mode === "kimi") return [{ filename: "Bash · temporary quota profile", content: kimiCommand(url) }];
  if (mode === "pi") {
    const provider = { baseUrl: url, api: "openai-completions", apiKey: "$NINEROUTER_API_KEY", models };
    return [
      { filename: "~/.pi/agent/models.json", content: JSON.stringify({ providers: { "9router": provider } }, null, 2) },
      { filename: "Terminal", content: "pi -e ./integrations/9router-usage/pi.js --provider 9router" },
    ];
  }
  return [
    { filename: "~/.omp/agent/models.yml", content: `providers:
  9router:
    baseUrl: ${JSON.stringify(url)}
    apiKey: NINEROUTER_API_KEY
    api: openai-completions
    discovery:
      type: litellm` },
    { filename: "Terminal", content: `omp usage --provider 9router${mode === "omp" ? " -e ./integrations/9router-usage/omp.js" : ""}` },
  ];
}

export default function QuotaConfigExamples({ onClose, baseUrl, tool, standard, models, enabled }) {
  const [mode, setMode] = useState(tool ? "standard" : "kimi");
  const options = tool ? [
    { value: "standard", label: "Standard model setup", hint: "Use the selected endpoint and API key for model requests." },
    ...examples.filter(example => example.tool === tool.id),
  ] : examples;
  const selected = options.find(example => example.value === mode);
  const configs = mode === "standard" ? standard : quotaConfigs(mode, baseUrl, models?.length ? models : [{ id: "openai/gpt-4o" }]);
  return (
    <ManualConfigModal isOpen onClose={onClose} title={tool ? `${tool.name} Configuration` : "Local quota examples"} configs={configs} copyScope={mode}>
      <Select label="Configuration type" options={options} value={mode} onChange={event => setMode(event.target.value)} hint={selected.hint} />
      {mode !== "standard" && (
        <p className="text-xs leading-relaxed text-text-muted">
          {enabled !== true && <strong>Enable Show local quotas for this key. </strong>}
          Set <code>NINEROUTER_API_KEY</code> in your shell. No key is included in the example.
          {mode === "pi" && !models?.length && " Replace openai/gpt-4o with an available model."}
        </p>
      )}
    </ManualConfigModal>
  );
}
