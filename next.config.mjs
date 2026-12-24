import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const projectRoot = dirname(fileURLToPath(import.meta.url));
// CLI bundling needs workspace root so tracing includes hoisted node_modules (slim ~50MB).
// Docker / default uses projectRoot so server.js lands at /app/server.js (not nested).
const tracingRoot = process.env.NEXT_TRACING_ROOT_MODE === "workspace"
  ? join(projectRoot, "..")
  : projectRoot;
const proxyClientMaxBodySize = process.env.NINEROUTER_PROXY_CLIENT_MAX_BODY_SIZE || "128mb";

/** @type {import('next').NextConfig} */
const nextConfig = {
  agentRules: false,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  output: "standalone",
  // `open` must stay external. It derives its own directory from `import.meta.url`, and
  // webpack replaces that with the absolute path of the BUILD machine as a string literal.
  // A release built on macOS therefore ships `file:///Users/.../open/index.js`, which
  // `fileURLToPath` rejects on Windows ("File URL path must be absolute" — no drive
  // letter). That throw happens at module scope, so every consumer of `open` dies on
  // import — including xAI/Grok token refresh, which loads the OAuth service that imports
  // it. Keeping it external preserves the real `import.meta.url` at runtime.
  // @aws-sdk/credential-providers must stay external for the same class of reason: it reads
  // ~/.aws/config and the SSO token cache from disk at runtime and resolves its credential
  // plugins by dynamic require, neither of which survives bundling.
  // wreq-js resolves its rust native binding by relative require paths from its own
  // package dir — bundling breaks those paths ("Failed to load native module").
  // undici must stay external too: webpack's vendored copy drops the per-request
  // `dispatcher` connect options (ecdhCurve) — the built server then RSTs on
  // DPI-shaped networks while the dev server (real undici) passes.
  serverExternalPackages: ["better-sqlite3", "sql.js", "node:sqlite", "bun:sqlite", "open", "@aws-sdk/credential-providers", "wreq-js", "undici"],
  turbopack: {
    root: tracingRoot
  },
  outputFileTracingRoot: tracingRoot,
  outputFileTracingIncludes: {
    // serverExternalPackages keeps undici external; dynamic import("undici")
    // alone doesn't pull it into the trace, so force-ship the real package.
    "*": ["./node_modules/undici/**/*"],
    "/api/integrations/9router-usage/*": ["./integrations/omp.js", "./integrations/9router-usage/*.js", "./integrations/9router-processing/*.mjs"]
  },
  outputFileTracingExcludes: {
    "*": ["./gitbook/**/*"]
  },
  images: {
    unoptimized: true
  },
  env: {},
  experimental: {
    agentUpgrade: false,
    // #1529/#1572: LLM clients can send long context or base64 image payloads through /v1 rewrites.
    proxyClientMaxBodySize,
    // Cache fetch responses across HMR refreshes for faster dev reloads.
    serverComponentsHmrCache: true,
    // Tree-shake heavy barrel imports to cut compile + bundle size
    optimizePackageImports: ["@xyflow/react", "@dnd-kit/core", "@dnd-kit/sortable", "marked"],
  },
  webpack: (config, { isServer }) => {
    // Ignore fs/path modules in browser bundle
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
      };
    }
    // Exclude non-source dirs from watcher to reduce inotify load
    config.watchOptions = {
      ...config.watchOptions,
      aggregateTimeout: 300,
      ignored: /[\\/](node_modules|\.git|logs|\.next|\.next-cli-build|gitbook|cli|open-sse\.old|tests|docs)[\\/]/,
    };
    return config;
  },
  async rewrites() {
    return [
      {
        source: "/key/info",
        destination: "/api/key/info"
      },
      {
        source: "/v1/v1/:path*",
        destination: "/api/v1/:path*"
      },
      {
        source: "/v1/v1",
        destination: "/api/v1"
      },
      ...["/v1/compact", "/responses/compact", "/codex/responses/compact", "/codex/compact"].map(source => ({
        source, destination: "/api/v1/responses/compact"
      })),
      {
        source: "/codex/:path*",
        destination: "/api/v1/responses"
      },
      {
        source: "/responses",
        destination: "/api/v1/responses"
      },
      { source: "/realtime/sd", destination: "/api/v1/skydive" },
      {
        source: "/systemone",
        destination: "/api/v1/systemone"
      },
      {
        source: "/v1beta/:path*",
        destination: "/api/v1beta/:path*"
      },
      {
        source: "/v1beta",
        destination: "/api/v1beta"
      },
      {
        source: "/gemini-astra/:provider/:model/v1beta/models/:clientModel",
        destination: "/api/v1beta/astra/:provider/:model/models/:clientModel",
      },
      // omp's native discovery probes /models under the same base as its runners.
      { source: "/v1/omp-media/v1/models", destination: "/api/v1/models/omp-media" },
      ...["audio/speech", "audio/transcriptions", "images/generations", "images/edits", "embeddings"].map(endpoint => ({
        source: `/v1/omp-media/v1/${endpoint}`, destination: `/api/v1/${endpoint}`
      })),
      // Judges need their own provider: omp takes the decision API from the provider, not the row.
      { source: "/v1/omp-judge/v1/models", destination: "/api/v1/models/omp-judge" },
      { source: "/v1/omp-judge/v1/decisions", destination: "/api/v1/decisions" },
      { source: "/v1/omp-runners/rerank", destination: "/api/v1/rerank" },
      {
        source: "/v1/:path*",
        destination: "/api/v1/:path*"
      },
      {
        source: "/v1",
        destination: "/api/v1"
      }
    ];
  }
};

export default nextConfig;
