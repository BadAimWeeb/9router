# 9Router processing tools

This is an opt-in integration. It does not start a listener or change the 9Router server. It works with a running gateway and the configured models and providers visible to your API key.

## Generic MCP clients

From the 9Router checkout, install the isolated MCP dependency (Node 20.18.1 or newer):

```sh
npm ci --prefix integrations/9router-processing
```

Configure your harness to launch a **stdio** server. For clients using `mcpServers` JSON, the shape is:

```json
{
  "mcpServers": {
    "9router-processing": {
      "command": "node",
      "args": ["/absolute/path/to/9router/integrations/9router-processing/mcp.mjs"],
      "env": {
        "NINEROUTER_BASE_URL": "http://127.0.0.1:20128",
        "NINEROUTER_PROCESSING_FILES": "/absolute/path/to/files.json"
      }
    }
  }
}
```

Pass `NINEROUTER_API_KEY` using the harness's secret or environment configuration. If the client does not inherit environment variables, explicitly pass the key using its server configuration and keep that file private. Use the actual gateway port; `/v1` is added if absent. Video generation and some async features require a valid key even on a local gateway. Install `ffmpeg` and `ffprobe` on `PATH` only if using the MCP local video tools.

## omp

Configure your `9router` provider and install the unified 9Router omp extension from the dashboard's Manual Config preview, or load it from a checkout. No MCP dependency or FFmpeg install is required:

```sh
omp -e /absolute/path/to/9router/integrations/omp.js
```

For speech, dictation, image generation/editing, and embeddings, use the native `9router-media` provider from 9Router's omp setup or Manual Config preview. It uses [omp's runtime model discovery](https://github.com/can1357/oh-my-pi/blob/main/docs/models.md) against the same gateway and key. It needs no `models` entries. After restarting omp, choose discovered models for the `speech`, `dictation`, and `image` roles if desired; setup does not assign roles. Enable dictation with `omp config set stt.enabled true` and the native image tool with `omp config set generate_image.enabled true`.

Decision models are discovered under `9router-judge`. Set `modelRoles.judge` to one of them to use it for omp's judgments.

For web fetch without extra environment variables, use the extension's `nine_router_fetch` tool. It uses the configured `9router` endpoint and credential; discover fetch provider IDs with `nine_router_list_models` (`kind: web`). The native reader setup below is optional and does not affect this tool.

omp does not accept a custom web-search model provider, so 9Router serves its native SearXNG and Firecrawl clients at `/v1/omp-web`. Merge this into omp's `config.yml`:

```yaml
searxng:
  endpoint: http://127.0.0.1:20128/v1/omp-web
  token: <your 9Router API key>
modelRoles:
  web: web/searxng
providers:
  fetch: firecrawl
```

For omp's optional built-in Firecrawl reader, the endpoint must be set in the shell that starts omp. Set the API key there too if you haven't configured it in omp's credential storage:

```sh
export FIRECRAWL_BASE_URL=http://127.0.0.1:20128/v1/omp-web
export FIRECRAWL_API_KEY='your-9router-api-key'
```

By default 9Router tries up to three services visible to the key: web combos first, then connected providers, then keyless ones. To pin search, set `searxng.engines` to IDs from `GET /v1/models/web`, such as `tavily/search`. To pin fetch, create a web-fetch combo. Searches and fetches may be billable.

The extension discovers video-generation and rerank models available through the configured `9router` endpoint and credential, under `9router-video` and `9router-rerank`. It does not hardcode model IDs. Native video jobs are scoped to the submitting 9Router key and asynchronous jobs stay on the original upstream account. Synchronous web-provider output is kept for up to one hour or until the gateway restarts, with the same 32 MiB per-file limit as hosted uploads. Provider-specific inputs with no equivalent are rejected rather than ignored.

Inspect the discovered models with `omp models --kind video -e /absolute/path/to/9router/integrations/omp.js` or the same command with `--kind rerank`. Use an active 9Router API key for native video. The standalone omp HTTP auth gateway does not load local extensions; use a mode that loads the extension, such as its stdio gateway.

omp has native runners for these model kinds, but no built-in agent tool for video generation or reranking. The extension retains `nine_router_generate_video`, the video job tools, and `nine_router_rerank` for agent use, along with registered-file transcription, embeddings, and document parsing. The same extension enables native video reading on supported routes. The generic MCP server still offers the full tool set; avoid loading both adapters in one session unless you filter duplicate tools.

## Tools and files

| Service | Tools (gateway tools have a `nine_router_` prefix) |
| --- | --- |
| Discovery | `list_models`, `list_voices`, `list_files` |
| Speech and transcription | `speak`, `transcribe`, `transcription_status` |
| Images | `generate_image`, `edit_image` |
| Video generation | `generate_video`, `video_status`, `download_video` |
| Web and structured processing | `search`, `fetch`, `decision`, `embed`, `rerank`, `parse_document` |
| Local video reading (MCP only; no prefix) | `video_metadata`, `video_read_segment` |

Use `nine_router_list_models` to get an exact model or provider ID for a service. For asynchronous jobs, keep the returned request ID and, for video jobs, the connection ID if present. Poll instead of resubmitting: submissions may be billable. `download_video` saves gateway-owned video content; external URLs are returned as text and never fetched by the integration. Generated media is saved in a private per-session directory under `~/.9router/processing` by default. Set `NINEROUTER_PROCESSING_OUTPUT_DIR` to change the parent. Output files persist after the session; remove them when no longer needed.

For local file inputs, create the JSON manifest referenced by `NINEROUTER_PROCESSING_FILES` before starting the server or omp:

```json
{
  "clip": "./demo.mp4",
  "narration": "/absolute/path/to/narration.wav",
  "logo": "./logo.png"
}
```

Relative paths resolve alongside the manifest. The model can choose file IDs, not paths. `list_files` shows registered IDs and artifacts from the current process. Restart the process to reload registrations. Only list files you are willing to let the harness inspect or send to the gateway; do not expose this stdio server as a shared remote service. Use a restricted 9Router key and keep confirmation enabled for uploads and billable calls.

Local video reads return up to six timestamped images and optional WAV audio for a segment of up to 15 seconds. The clip is decoded locally, but the harness may forward returned frames and audio to its model. The harness and model must both support the relevant MCP result media; otherwise use a harness that can forward it, or transcribe separately registered audio with `nine_router_transcribe`. Search and fetch results are untrusted content.
