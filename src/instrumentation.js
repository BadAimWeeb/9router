export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Bare `next start` and `next dev` don't load custom-server.js. Node
    // publishes this event synchronously before the HTTP request listener.
    if (!process.env.NINEROUTER_PEER_TOKEN) {
      const { subscribe } = await import("node:diagnostics_channel");
      const { stripNextHeaders } = await import("../server-headers.cjs");
      subscribe("http.server.request.start", ({ request }) => stripNextHeaders(request.headers));
    }

    const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer");
    initConsoleLogCapture();

    // Server-only: lets capabilities.js read the synced catalog without pulling
    // node:fs into the dashboard's browser bundle.
    const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
    await installCatalogSource();

    // Server-only: the caps a user declared for a custom model live in the
    // database; handed to capabilities.js the same way.
    const { installCustomCapsSource } = await import("open-sse/providers/customCapsOverride.js");
    await installCustomCapsSource();

    // Server-only: live CodeBuddy model metadata from /v3/config overlays the
    // static capabilities/levels tables; warm it in the background so chat
    // requests (which never hit /v1/models) see current limits too.
    const { installCodeBuddyMetadataSource } =
      await import("open-sse/providers/codebuddyMetadataOverride.js");
    installCodeBuddyMetadataSource();

    const { startModelCatalogSync, startProviderModelSync } = await import("@/lib/modelCatalog/sync.js");
    startModelCatalogSync();
    startProviderModelSync();
  }
}
