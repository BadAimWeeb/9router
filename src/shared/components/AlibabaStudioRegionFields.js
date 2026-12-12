"use client";

import Input from "./Input";
import Select from "./Select";
import { ALIBABA_STUDIO_REGIONS, getAlibabaStudioKeyPage, getAlibabaStudioRegion } from "open-sse/config/alibabaStudio.js";

const options = ALIBABA_STUDIO_REGIONS.map(({ id, label }) => ({ value: id, label }));

export default function AlibabaStudioRegionFields({ region, workspaceId, onRegionChange, onWorkspaceChange, disabled }) {
  const selected = getAlibabaStudioRegion(region);
  return (
    <div className="flex flex-col gap-2">
      <Select label="Region" aria-label="Model Studio region" value={region} options={options} disabled={disabled}
        onChange={(event) => onRegionChange(event.target.value)} />
      {selected?.workspaceRequired && <Input label="Workspace ID" value={workspaceId} disabled={disabled} required
        onChange={(event) => onWorkspaceChange(event.target.value)} placeholder="llm-…" spellCheck={false} autoCapitalize="none"
        hint="Use the ID from the API Host in your Alibaba workspace, not the full hostname." />}
      {selected && <p className="text-xs text-text-muted">Use a pay-as-you-go key from this region. {" "}
        <a className="text-primary underline" href={getAlibabaStudioKeyPage(selected)} target="_blank" rel="noopener noreferrer">Get {selected.label} API key</a>
        {!selected.consoleLogin && " · Browser onboarding and quota tracking are unavailable for this region."}
      </p>}
    </div>
  );
}
