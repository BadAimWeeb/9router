export const ASTRA_PERSISTENT_MODEL = "gpt-6.3-astra";

export function hasAstraPersistence(body) {
  const experimental = body?.reasoning?.experimental;
  return experimental != null && Object.hasOwn(experimental, "persistent");
}

export function validateAstraPersistence(body, model) {
  if (model !== ASTRA_PERSISTENT_MODEL) {
    return "Persistent reasoning requires GPT-6.3 Astra.";
  }
  const { reasoning, tools } = body;
  const { persistent } = reasoning.experimental;
  if (persistent?.deadline !== "24h" || Object.keys(persistent).length !== 1) {
    return 'Persistent reasoning requires reasoning.experimental.persistent.deadline to be "24h".';
  }
  if (reasoning.effort != null || body.reasoning_effort != null) {
    return "Leave reasoning effort unset or null when using persistent reasoning.";
  }
  if (!Array.isArray(tools) || !tools.some((tool) => tool?.type === "clock" && Object.keys(tool).length === 1)) {
    return 'Persistent reasoning requires the hosted tool {"type":"clock"}.';
  }
  if (Object.hasOwn(body, "background") && typeof body.background !== "boolean") {
    return "Set background to true or false, or omit it when using persistent reasoning.";
  }
  return null;
}

export function validateCodexAstraPersistence(body, upstreamModel) {
  if (process.env.CODEX_EXPERIMENTAL_PERSISTENT_REASONING !== "true") {
    return "Codex persistent reasoning is experimental and is not enabled on this gateway.";
  }
  if (body._compact || (body.background !== undefined && body.background !== false) ||
      body.background_options !== undefined || body.previous_response_id != null || body.store === true) {
    return "Codex persistent reasoning only supports foreground Responses without stored-response references.";
  }
  return validateAstraPersistence(body, upstreamModel);
}
