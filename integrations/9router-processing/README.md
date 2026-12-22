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

Configure your `9router` provider in omp, then load the extension explicitly. No MCP dependency or FFmpeg install is required for this extension:

```sh
omp -e /absolute/path/to/9router/integrations/9router-processing/omp.mjs
```

For speech, dictation, and image generation/editing, use the native `9router-media` provider from 9Router's omp setup or Manual Config preview. It uses [omp's runtime model discovery](https://github.com/can1357/oh-my-pi/blob/main/docs/models.md) against the same gateway and key. It needs no `models` entries. After restarting omp, choose discovered models for the `speech`, `dictation`, and `image` roles if desired; setup does not assign roles. Enable dictation with `omp config set stt.enabled true` and the native image tool with `omp config set generate_image.enabled true`.

The extension adds the remaining gateway tools, including transcription of registered files (separate from microphone dictation), video jobs, and explicit 9Router search/fetch. It uses the configured `9router` endpoint and credential even when the active chat model is elsewhere. For native video reading, use the [9Router usage extension](../../README.md#local-quota-reporting-in-omp-and-pi). The generic MCP server still offers the full tool set; avoid loading both processing adapters in one session unless you filter duplicate tools.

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
