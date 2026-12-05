export function readReportedContextWindow(model) {
  const candidates = [
    model?.loaded_context_length,
    model?.max_model_len,
    model?.context_length,
    model?.context_window,
    model?.limit?.context,
    model?.model_info?.context_window,
    model?.top_provider?.context_length,
  ];
  for (const value of candidates) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return null;
}

export function readOpenRouterContextWindow(model) {
  const providerContext = Number(model?.top_provider?.context_length);
  return Number.isFinite(providerContext) && providerContext > 0
    ? Math.floor(providerContext)
    : readReportedContextWindow(model);
}
