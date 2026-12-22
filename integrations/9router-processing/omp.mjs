import { createFiles } from "./files.mjs";
import { gatewayBase, gatewayTools } from "./gateway.mjs";

const PROVIDER = "9router";
const NATIVE_OMP_TOOLS = new Set(["nine_router_speak", "nine_router_generate_image", "nine_router_edit_image"]);

function configuredGatewayBase(registry) {
  try {
    return gatewayBase(registry.getProviderBaseUrl(PROVIDER));
  } catch {
    throw new Error("Configure the 9router provider's HTTP(S) base URL in omp first.");
  }
}

async function gatewayAuth(registry, signal) {
  const baseUrl = configuredGatewayBase(registry);
  let key;
  try {
    key = await registry.getApiKeyForProvider(PROVIDER, undefined, { baseUrl, signal });
  } catch {
    // Registry errors can include output from credential commands.
    throw new Error("Could not resolve the configured 9router credential in omp.");
  }
  signal?.throwIfAborted();
  if (!key) throw new Error("Configure the 9router provider's API key or auth: none in omp first.");
  // The omp registry returns N/A for providers explicitly configured without auth.
  return { baseUrl, apiKey: key === "N/A" ? undefined : key };
}

function toOmpContent(block) {
  if (block.type === "text") return { type: "text", text: block.text };
  return { type: block.type, data: block.data, mimeType: block.mimeType };
}

export default function processingExtension(pi) {
  let filesPromise;
  for (const tool of gatewayTools) {
    if (NATIVE_OMP_TOOLS.has(tool.name)) continue;
    pi.registerTool({
      name: tool.name,
      label: `9Router: ${tool.name}`,
      description: tool.description,
      // omp validates raw JSON Schema parameters as well as its native schema types.
      parameters: structuredClone(tool.inputSchema),
      async execute(_toolCallId, args, signal, _onUpdate, ctx) {
        try {
          signal?.throwIfAborted();
          const auth = await gatewayAuth(ctx.modelRegistry, signal);
          const files = await (filesPromise ??= createFiles());
          signal?.throwIfAborted();
          if (auth.baseUrl !== configuredGatewayBase(ctx.modelRegistry)) {
            throw new Error("The configured 9router gateway changed; run the tool again.");
          }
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
}
