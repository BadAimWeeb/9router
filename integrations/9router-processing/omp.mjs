import { createFiles } from "./files.mjs";
import { gatewayBase, gatewayTools } from "./gateway.mjs";

const NATIVE_OMP_TOOLS = new Set(["nine_router_speak", "nine_router_generate_image", "nine_router_edit_image",
  "nine_router_decision", "nine_router_search"]);
const RUNNERS = [
  { kind: "video", api: "openrouter-video", catalog: "omp-video" },
  { kind: "rerank", api: "openrouter-rerank", catalog: "rerank" },
];
const TOOL_MODEL_KINDS = new Map([
  ["nine_router_generate_video", "video"], ["nine_router_rerank", "rerank"],
]);
const NO_AUTH = "N/A";

function configuredGatewayBase(registry, provider) {
  try {
    return gatewayBase(registry.getProviderBaseUrl(provider));
  } catch {
    throw new Error(`Configure the ${provider} provider's HTTP(S) base URL in omp first.`);
  }
}

async function gatewayAuth(registry, provider, signal) {
  const baseUrl = configuredGatewayBase(registry, provider);
  let key;
  try {
    key = await registry.getApiKeyForProvider(provider, undefined, { baseUrl, signal });
  } catch {
    // Registry errors can include output from credential commands.
    throw new Error("Could not resolve the configured 9router credential in omp.");
  }
  signal?.throwIfAborted();
  if (!key) throw new Error(`Configure the ${provider} provider's API key or auth: none in omp first.`);
  // The omp registry returns N/A for providers explicitly configured without auth.
  return { baseUrl, apiKey: key === NO_AUTH ? undefined : key };
}

function assertGatewayUnchanged(registry, provider, baseUrl) {
  if (baseUrl !== configuredGatewayBase(registry, provider)) {
    throw new Error("The configured 9router gateway changed; run the tool again.");
  }
}

async function readCatalog(catalog, { baseUrl, apiKey, signal }) {
  const timeout = AbortSignal.timeout(5_000);
  let response;
  try {
    response = await fetch(`${baseUrl}/models/${catalog}`, {
      method: "GET", redirect: "error", headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error(`Could not reach the configured 9Router ${catalog} model catalog.`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`9Router returned HTTP ${response.status} for the ${catalog} model catalog.`);
  }
  const payload = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (!Array.isArray(payload?.data)) throw new Error("9Router did not return a model list.");
  const models = new Map();
  for (const row of payload.data) {
    if (typeof row?.id !== "string" || !row.id.trim() || models.has(row.id)) continue;
    models.set(row.id, typeof row.name === "string" && row.name.trim() ? row.name : row.id);
  }
  return models;
}

async function registerRunnerCatalogs(pi, primaryProvider) {
  // omp models loads extension factories but does not emit session_start. Use
  // the public SDK's registry to resolve the primary provider there as well.
  const { ModelRegistry, discoverAuthStorage } = pi.pi ?? {};
  if (!ModelRegistry || !discoverAuthStorage || !pi.registerProvider) return;
  let storage;
  try {
    storage = await discoverAuthStorage();
    const registry = new ModelRegistry(storage);
    if (!registry.getProviderBaseUrl(primaryProvider)) return;
    const auth = await gatewayAuth(registry, primaryProvider, AbortSignal.timeout(5_000));
    assertGatewayUnchanged(registry, primaryProvider, auth.baseUrl);
    // A runtime registration's apiKey is a config value in omp (including
    // !command syntax), not an arbitrary byte string. Only forward bearer tokens.
    if (auth.apiKey && !/^[A-Za-z0-9._~+/-]+=*$/.test(auth.apiKey)) {
      throw new Error("The 9router credential is not a bearer token.");
    }
    await Promise.all(RUNNERS.map(async ({ kind, api, catalog }) => {
      const provider = `${primaryProvider}-${kind}`;
      if (registry.hasProvider(provider) || registry.getProviderBaseUrl(provider)) return;
      if (kind === "video" && !auth.apiKey) return;
      try {
        const rows = await readCatalog(catalog, auth);
        assertGatewayUnchanged(registry, primaryProvider, auth.baseUrl);
        if (!rows.size) return;
        pi.registerProvider(provider, {
          baseUrl: `${auth.baseUrl}/omp-runners`,
          apiKey: auth.apiKey ?? NO_AUTH,
          models: Array.from(rows, ([id, name]) => ({ id, name, kind, api, input: ["text"] })),
        });
      } catch {
        pi.logger?.warn(`Could not load the 9Router ${kind} model catalog.`);
      }
    }));
  } catch {
    pi.logger?.warn("Could not initialize 9Router native model discovery.");
  } finally {
    storage?.close();
  }
}

function toOmpContent(block) {
  if (block.type === "text") return { type: "text", text: block.text };
  return { type: block.type, data: block.data, mimeType: block.mimeType };
}

export default function processingExtension(pi, provider = "9router") {
  let filesPromise;
  for (const tool of gatewayTools) {
    if (NATIVE_OMP_TOOLS.has(tool.name)) continue;
    const modelKind = TOOL_MODEL_KINDS.get(tool.name);
    const parameters = structuredClone(tool.inputSchema);
    if (modelKind) {
      parameters.required = parameters.required.filter(key => key !== "model");
      parameters.properties.model.description += " May be omitted only when exactly one model is available.";
    }
    pi.registerTool({
      name: tool.name,
      label: `9Router: ${tool.name}`,
      description: tool.description,
      // omp validates raw JSON Schema parameters as well as its native schema types.
      parameters,
      async execute(_toolCallId, args, signal, _onUpdate, ctx) {
        try {
          signal?.throwIfAborted();
          const auth = await gatewayAuth(ctx.modelRegistry, provider, signal);
          assertGatewayUnchanged(ctx.modelRegistry, provider, auth.baseUrl);
          if (modelKind && args.model === undefined) {
            const rows = await readCatalog(modelKind, auth);
            if (rows.size !== 1) {
              throw new Error(`Specify a ${modelKind} model from nine_router_list_models; found ${rows.size} available.`);
            }
            args = { ...args, model: rows.keys().next().value };
          }
          const files = await (filesPromise ??= createFiles());
          signal?.throwIfAborted();
          assertGatewayUnchanged(ctx.modelRegistry, provider, auth.baseUrl);
          const blocks = await tool.run(args, { ...auth, signal, files });
          signal?.throwIfAborted();
          return { content: blocks.map(toOmpContent) };
        } catch (error) {
          const text = signal?.aborted ? "9Router processing cancelled." :
            error instanceof Error ? error.message : "9Router processing failed.";
          return { isError: true, content: [{ type: "text", text }] };
        }
      },
    });
  }
  return registerRunnerCatalogs(pi, provider);
}
