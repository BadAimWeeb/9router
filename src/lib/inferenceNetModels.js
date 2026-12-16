import { createHash } from "node:crypto";
import inferenceNet from "open-sse/providers/registry/inference-net.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";

const catalogs = new Map();

// Decision and embedding IDs belong to a team. Do not guess from a model name.
function modelKind(model) {
  const endpoints = Array.isArray(model.supported_endpoints) ? model.supported_endpoints : [];
  const types = [model.kind, model.type, ...endpoints.map(path => String(path).split("/").pop())];
  if (types.includes("systemone") || types.includes("decision")) return "systemone";
  if (types.includes("embedding") || types.includes("embeddings")) return "embedding";
  return "llm";
}

export async function resolveInferenceNetModels(connection) {
  const token = connection.apiKey || connection.accessToken;
  if (!token) return { error: "Inference.net API key is required", status: 401 };
  const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  const key = createHash("sha256").update(JSON.stringify([token, proxy])).digest("hex");
  const cached = catalogs.get(key);
  if (cached?.expiresAt > Date.now()) return cached;

  const response = await proxyAwareFetch(inferenceNet.transport.modelsFetcher.url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  }, proxy);
  if (!response.ok) return { error: `Inference.net model discovery failed (${response.status})`, status: response.status };
  const data = await response.json();
  if (!Array.isArray(data?.data)) return { error: "Invalid Inference.net catalog", status: 502 };
  const models = [];
  for (const item of data.data) {
    if (typeof item?.id !== "string" || !item.id.trim()) continue;
    const kind = modelKind(item);
    models.push({ ...item, kind, type: kind });
  }
  const entry = { models, expiresAt: Date.now() + 5 * 60_000 };
  if (catalogs.size >= 128) catalogs.delete(catalogs.keys().next().value);
  catalogs.set(key, entry);
  return entry;
}
