export function readOpenRouterCapabilities(model) {
  const architecture = model?.architecture;
  const input = architecture?.input_modalities;
  const output = architecture?.output_modalities;
  const vision = Array.isArray(input) ? input.includes("image") : undefined;
  const reasoning = Array.isArray(model?.supported_parameters)
    ? model.supported_parameters.includes("reasoning")
    : undefined;
  const kind = Array.isArray(output)
    ? output.includes("transcription") ? "stt" : output.includes("text") ? "llm" : null
    : null;
  return { vision, reasoning, kind };
}
