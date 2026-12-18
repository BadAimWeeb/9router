"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getModelKind, getModelsByProviderId } from "@/shared/constants/models";
import { getProviderAlias, isCustomSystemoneProvider } from "@/shared/constants/providers";
import { getCustomSystemoneModels } from "@/shared/utils/providerCustomModels";

export function useProviderModels(providerId, kind, customAlias) {
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState("");
  const [registrations, setRegistrations] = useState([]);
  const [registrationError, setRegistrationError] = useState("");
  const refreshCustomModels = useCallback(async (signal) => {
    const query = providerId === "openrouter" ? "?provider=openrouter" : "";
    try {
      const response = await fetch(`/api/models/custom${query}`, { cache: "no-store", signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to load custom models");
      setRegistrations(data.models || []);
      setRegistrationError("");
    } catch (err) {
      if (!signal?.aborted) setRegistrationError(err.message);
    }
  }, [providerId]);

  useEffect(() => {
    if (kind === "batch" || kind === "webSearch" || kind === "webFetch") return;
    const controller = new AbortController();
    refreshCustomModels(controller.signal);
    return () => controller.abort();
  }, [kind, refreshCustomModels]);

  const customModels = useMemo(() => {
    if (isCustomSystemoneProvider(providerId)) return getCustomSystemoneModels(registrations, providerId, customAlias);
    const alias = customAlias || getProviderAlias(providerId);
    return registrations.filter((model) => model.providerAlias === alias && getModelKind(model, "llm") === kind);
  }, [registrations, providerId, kind, customAlias]);

  useEffect(() => {
    setCatalog(null);
    setError("");
    const inferenceMedia = providerId === "inference-net" && (kind === "embedding" || kind === "systemone");
    // NanoGPT media lists are per kind (chat uses the default list).
    const nanoGptMedia = (providerId === "nanogpt" || providerId === "nanogpt-payg") && kind !== "llm" && kind !== "batch";
    const openRouterRerank = providerId === "openrouter" && kind === "rerank";
    const connectionMedia = (providerId === "deeprelay" && ["image", "video", "embedding"].includes(kind)) ||
      (providerId === "tokenharbor" && kind === "image");
    if (!connectionMedia && !inferenceMedia && !nanoGptMedia && !openRouterRerank && !["cohere", "pollinations"].includes(providerId)) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/providers", { cache: "no-store" });
        if (!response.ok) throw new Error("Failed to load provider connections");
        const { connections = [] } = await response.json();
        const connection = connections.find((item) => item.provider === providerId && item.isActive !== false);
        if (!connection && providerId !== "pollinations") return;
        const query = inferenceMedia || nanoGptMedia || openRouterRerank ? `?kind=${kind}` : "";
        const responseModels = await fetch(`/api/providers/${connection?.id || providerId}/models${query}`, { cache: "no-store" });
        const data = await responseModels.json();
        if (!responseModels.ok || !Array.isArray(data.models)) throw new Error(data.error || "Failed to load model catalog");
        if (!cancelled) setCatalog({ providerId, models: data.models, suggestedModels: data.suggestedModels || [] });
      } catch (error) {
        if (!cancelled) setError(error.message);
      }
    })();
    return () => { cancelled = true; };
  }, [providerId, kind]);
  return {
    models: catalog?.providerId === providerId ? catalog.models : getModelsByProviderId(providerId),
    suggestedModels: catalog?.providerId === providerId ? catalog.suggestedModels : [],
    customModels,
    refreshCustomModels,
    error: error || registrationError,
  };
}
