export function isOpenRouterRerankModel(model) {
  return model?.architecture?.output_modalities?.includes("rerank") || model?.endpoints?.includes("/api/v1/rerank");
}

export function readOpenRouterCapabilities(model) {
  const architecture = model?.architecture;
  const input = architecture?.input_modalities;
  const output = architecture?.output_modalities;
  const vision = Array.isArray(input) ? input.includes("image") : undefined;
  const reasoning = Array.isArray(model?.supported_parameters)
    ? model.supported_parameters.includes("reasoning")
    : undefined;
  const kind = isOpenRouterRerankModel(model) ? "rerank" : Array.isArray(output)
    ? output.includes("transcription") ? "stt" : output.includes("text") ? "llm" : null
    : null;
  return { vision, reasoning, kind };
}
