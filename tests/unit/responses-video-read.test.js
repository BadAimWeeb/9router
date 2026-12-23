import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const fetchUpstream = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", async (original) => ({ ...await original(), proxyAwareFetch: fetchUpstream }));

const home = fs.mkdtempSync(path.join(os.tmpdir(), "9router-video-read-"));
const model = "openai/gpt-6.3-astra";
const tool = { type: "video_read", execution: "client" };
const reference = { type: "input_video_reference", execution: "client", video_id: "clip" };
const input = [{ role: "user", content: [reference, { type: "input_text", text: "What happens at 0:01?" }] }];
const metadata = { type: "video_metadata_call", id: "vmc_1", call_id: "call_meta", execution: "client", video_id: "clip" };
const read = { type: "video_read_call", id: "vrc_1", call_id: "call_read", execution: "client", video_id: "clip",
  status: "completed", start_seconds: 1, end_seconds: 2, modalities: ["frames", "audio"], frames: { fps: 1 }, compression: 0.05 };
const readResult = { type: "video_read_call_output", call_id: "call_read", execution: "client", status: "completed", output: {
  frames: [{ timestamp_seconds: 1, image_url: "data:image/jpeg;base64,/9j/" }],
  audio: { start_seconds: 1, audio_url: "data:audio/wav;base64,UklGRg==" },
} };
const reasoning = { type: "reasoning", id: "rs_1", encrypted_content: "opaque", summary: [] };
const message = { type: "message", role: "assistant", content: [{ type: "output_text", text: "A blue frame." }] };
const usage = { input_tokens: 10, output_tokens: 3, total_tokens: 13 };
const envelope = (output) => ({ id: "resp_upstream", object: "response", status: "completed", output, usage });
const sse = (item) => new Response([
  { type: "response.output_item.added", output_index: 0, item },
  { type: "response.output_item.done", output_index: 0, item },
  { type: "response.completed", response: envelope([item]) },
].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
  headers: { "content-type": "text/event-stream" },
});
let post, catalog, chat, key;
const request = (body, endpoint = "responses") => new Request(`http://localhost/v1/${endpoint}`, {
  method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body),
});
const send = (patch = {}) => post(request({ model, input, tools: [tool], ...patch }));
const outbound = (index) => JSON.parse(fetchUpstream.mock.calls[index][1].body);

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", home);
  vi.spyOn(os, "homedir").mockReturnValue(home);
  ({ POST: post } = await import("@/app/api/v1/responses/route.js"));
  ({ buildModelsList: catalog } = await import("@/app/api/v1/models/route.js"));
  ({ handleChat: chat } = await import("@/sse/handlers/chat.js"));
  const db = await import("@/lib/db/index.js");
  key = (await db.createApiKey("Video fixture", "test")).key;
  await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "openai", apiKey: "upstream-fixture" });
  await db.createProviderConnection({ provider: "codex", authType: "oauth", name: "codex", accessToken: "codex-fixture" });
  await db.createCombo({ name: "video-mix", models: [model, "cx/gpt-6.3-astra"] });
  vi.stubEnv("NINEROUTER_HOSTED_VIDEO", "0");
});
beforeEach(() => fetchUpstream.mockReset());
afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("passes video metadata, segment reads and stateless replay through native OpenAI Responses", async () => {
  fetchUpstream.mockResolvedValueOnce(sse(metadata)).mockResolvedValueOnce(sse(read))
    .mockResolvedValueOnce(Response.json(envelope([message])));
  const first = await send({ stream: true });
  expect(first.status, first.ok ? undefined : await first.clone().text()).toBe(200);
  expect(first.headers.get("content-type")).toContain("text/event-stream");
  expect(await first.text()).toContain(JSON.stringify(metadata));
  expect(fetchUpstream.mock.calls[0][0]).toBe("https://api.openai.com/v1/responses");
  expect(outbound(0)).toMatchObject({ model: "gpt-6.3-astra", input, tools: [tool], stream: true, store: false,
    include: ["reasoning.encrypted_content"] });

  const history = [...input, reasoning, metadata, { type: "video_metadata_call_output", call_id: "call_meta", execution: "client",
    output: { duration_seconds: 3, width: 640, height: 480, source_fps: 30, has_audio: true } }];
  const second = await send({ input: history, stream: true });
  expect(await second.text()).toContain(JSON.stringify(read));
  expect(outbound(1).input).toEqual(history);

  const replay = [...history, read, readResult];
  const third = await send({ input: replay });
  expect((await third.json()).output).toEqual([message]);
  expect(outbound(2)).toMatchObject({ input: replay, stream: false, store: false });
});

it("exposes the same standard tool loop over the Codex route", async () => {
  const target = "cx/gpt-6.3-astra";
  const requestCall = (name, args, id, call_id) => ({
    type: "function_call", id, call_id, name, arguments: JSON.stringify(args), status: "completed",
  });
  const bridgeTools = body => (body.tools || body.input.find(item => item.type === "additional_tools").tools);
  fetchUpstream.mockImplementationOnce(async (_url, { body }) => {
    const metadataTool = bridgeTools(JSON.parse(body)).find(item => item.name?.includes("video_metadata"));
    return sse(requestCall(metadataTool.name, { video_id: "clip" }, "fc_meta", "call_meta"));
  }).mockImplementationOnce(async (_url, { body }) => {
    const readTool = bridgeTools(JSON.parse(body)).find(item => item.name?.includes("video_read"));
    const args = Object.fromEntries(["video_id", "start_seconds", "end_seconds", "modalities", "frames", "compression"].map(key => [key, read[key]]));
    return sse(requestCall(readTool.name, args, "fc_read", read.call_id));
  }).mockResolvedValueOnce(sse(message));

  const first = await send({ model: target });
  expect(first.status).toBe(200);
  const { output: [firstCall] } = await first.json();
  expect(firstCall).toMatchObject({ type: metadata.type, call_id: metadata.call_id, execution: "client", video_id: "clip" });
  expect(fetchUpstream.mock.calls[0][0]).toBe("https://chatgpt.com/backend-api/codex/responses");

  const history = [...input, firstCall, { type: "video_metadata_call_output", call_id: "call_meta", execution: "client",
    output: { duration_seconds: 3, width: 640, height: 480, source_fps: 30, has_audio: true } }];
  const second = await send({ model: target, input: history, stream: true });
  const frames = (await second.text()).split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
  const segment = frames.find(frame => frame.type === "response.output_item.done").item;
  expect(segment).toMatchObject({ type: read.type, call_id: read.call_id, status: "completed", video_id: "clip",
    modalities: ["frames", "audio"], frames: { fps: 1 }, compression: 0.05 });
  const third = await send({ model: target, input: [...history, segment, readResult] });
  expect((await third.json()).output).toEqual([message]);
  const wire = JSON.stringify(outbound(2));
  expect(wire).toContain(readResult.output.frames[0].image_url);
  expect(wire).toContain(readResult.output.audio.audio_url);
  expect(wire).not.toContain("video_read_call_output");
});

it("advertises client execution for supported direct routes only", async () => {
  const rows = await catalog(["llm"], { skipDynamicFetch: true });
  for (const id of [model, "cx/gpt-6.3-astra", "cx/gpt-6.3-astra-1m"]) {
    expect(rows.find(row => row.id === id)?.capabilities.videoRead).toEqual({
      protocol: "openai-responses", endpoint: "/v1/responses", execution: ["client"],
    });
  }
  for (const id of ["video-mix", "openai/gpt-6.2-astra", "cx/gpt-6.2-astra"]) {
    const row = rows.find(row => row.id === id);
    expect(row.capabilities.videoRead).toBeUndefined();
  }
});

it.each([
  ["unsupported model", { model: "openai/gpt-6.2-astra" }, /supported model/],
  ["combo", { model: "video-mix" }, /single model/],
  ["hosted file", { input: [{ role: "user", content: [{ ...reference, file_id: "file-private" }] }] }, /not a hosted file/],
  ["stored", { store: true }, /stateless/],
  ["background", { background: true }, /stateless/],
  ["response ID", { previous_response_id: "resp_9r_other" }, /stateless/],
  ["invalid include", { include: "anything" }, /include fields/],
  ["remote video read result", { input: [...input, read, { ...readResult, output: { frames: [
    { timestamp_seconds: 1, image_url: "https://elsewhere.invalid/frame.png" },
  ] } }] }, /inline video/],
])("rejects %s without dispatching", async (_name, patch, reason) => {
  const response = await send(patch);
  expect(response.status).toBe(400);
  expect((await response.json()).error.message).toMatch(reason);
  expect(fetchUpstream).not.toHaveBeenCalled();
});

it("rejects native video on the Chat Completions endpoint", async () => {
  const response = await chat(request({ model, input, tools: [tool] }, "chat/completions"));
  expect(response.status).toBe(400);
  expect(fetchUpstream).not.toHaveBeenCalled();
});

const hostedTool = { type: "video_read", execution: "server" };
const hostedInput = file_id => [{ role: "user", content: [
  { type: "input_video_reference", execution: "server", file_id }, input[0].content[1],
] }];

it("does not expose hosted processing without operator opt-in", async () => {
  const response = await send({ tools: [hostedTool], input: hostedInput("file-missing") });
  expect(response.status).toBe(404);
  expect(fetchUpstream).not.toHaveBeenCalled();
});

const ffmpegAvailable = ["ffmpeg", "ffprobe"].every(binary => spawnSync(binary, ["-version"], { stdio: "ignore" }).status === 0);
it.skipIf(!ffmpegAvailable).each([[model, false], ["cx/gpt-6.3-astra", true]])(
  "handles the official hosted upload and read loop for %s (stream=%s)", async (target, stream) => {
    vi.stubEnv("NINEROUTER_HOSTED_VIDEO", "1");
    const picked = await catalog(["llm"], { skipDynamicFetch: true });
    expect(picked.find(row => row.id === target).capabilities.videoRead.execution).toEqual(["client", "server"]);
    const clip = path.join(home, "recording.mp4");
    const generation = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=64x48:r=10",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000", "-t", "2", "-c:v", "mpeg4", "-c:a", "aac", clip]);
    expect(generation.status, generation.stderr.toString()).toBe(0);
    const { POST: upload } = await import("@/app/api/v1/files/route.js");
    const { DELETE: remove } = await import("@/app/api/v1/files/[id]/route.js");
    const db = await import("@/lib/db/index.js");
    const foreignKey = (await db.createApiKey("Foreign video upload", "test")).key;
    const fileBody = new FormData();
    fileBody.set("purpose", "user_data");
    fileBody.set("file", new File([fs.readFileSync(clip)], "recording.mp4", { type: "video/mp4" }));
    let file;
    try {
      const uploaded = await upload(new Request("http://localhost/v1/files", {
        method: "POST", headers: { authorization: `Bearer ${key}` }, body: fileBody,
      }));
      expect(uploaded.ok, uploaded.ok ? undefined : await uploaded.clone().text()).toBe(true);
      file = await uploaded.json();
      expect(file).toMatchObject({ object: "file", purpose: "user_data", filename: "recording.mp4" });
      expect(file.expires_at - file.created_at).toBe(86400);
      const hosted = { model: target, input: hostedInput(file.id), tools: [hostedTool], stream };
      const foreign = await post(new Request("http://localhost/v1/responses", { method: "POST",
        headers: { authorization: `Bearer ${foreignKey}` }, body: JSON.stringify(hosted) }));
      expect(foreign.status).toBe(404);
      expect(fetchUpstream).not.toHaveBeenCalled();
      const requestCall = (args, bridge, wire) => {
        if (!stream) return Response.json(envelope([{ ...bridge, ...args }]));
        const tools = wire.tools || wire.input.find(item => item.type === "additional_tools").tools;
        const name = tools.find(item => item.name?.includes(bridge.type === metadata.type ? "video_metadata" : "video_read")).name;
        return sse({ type: "function_call", id: bridge.id, call_id: bridge.call_id, name, arguments: JSON.stringify(args), status: "completed" });
      };
      fetchUpstream.mockImplementationOnce(async (_url, options) => requestCall({ video_id: "video-1" }, metadata, JSON.parse(options.body)))
        .mockImplementationOnce(async (_url, options) => requestCall({ video_id: "video-1", start_seconds: 0, end_seconds: 1,
          modalities: ["frames", "audio"], frames: { fps: 1 }, compression: 0.05 }, read, JSON.parse(options.body)))
        .mockImplementationOnce(async () => stream ? sse({ ...message, id: "msg_answer" }) : Response.json(envelope([message])));
      const response = await send(hosted);
      expect(response.status, response.ok ? undefined : await response.clone().text()).toBe(200);
      let output;
      if (stream) {
        const events = (await response.text()).split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
        expect(events.map(event => event.sequence_number)).toEqual(events.map((_, i) => i));
        expect(events.at(-1)?.type, JSON.stringify(events.at(-1)).slice(0, 300)).toBe("response.completed");
        expect(events.find(event => event.type === "response.output_text.delta").delta).toBe("A blue frame.");
        output = events.at(-1).response;
      } else output = await response.json();
      expect(output.output.map(item => item.type)).toEqual([metadata.type, "video_metadata_call_output", read.type, "video_read_call_output", "message"]);
      expect(output.output[0]).toMatchObject({ file_id: file.id, execution: "server" });
      expect(output.output[1].output).toMatchObject({ width: 64, height: 48, has_audio: true });
      expect(output.output[3]).toMatchObject({ execution: "server", status: "completed", id: expect.any(String),
        output: { frames: [{ timestamp_seconds: 0, image_url: expect.stringMatching(/^data:image\/(jpeg|png);base64,/) }],
          audio: { start_seconds: 0, audio_url: expect.stringMatching(/^data:audio\/wav;base64,/) } } });
      expect(output.usage).toMatchObject({ input_tokens: 30, output_tokens: 9, total_tokens: 39 });
      expect(JSON.stringify(fetchUpstream.mock.calls)).not.toContain(file.id);
      expect(JSON.stringify(outbound(2))).toContain(output.output[3].output.frames[0].image_url);
    } finally {
      if (file?.id) await remove(new Request(`http://localhost/v1/files/${file.id}`, {
        method: "DELETE", headers: { authorization: `Bearer ${key}` },
      }), { params: { id: file.id } });
      vi.stubEnv("NINEROUTER_HOSTED_VIDEO", "0");
    }
  }, 12000,
);

it.skipIf(!ffmpegAvailable).each([model, "cx/gpt-6.3-astra"])(
  "accepts Gemini inline attachments with Astra upstream %s", async target => {
    vi.stubEnv("NINEROUTER_HOSTED_VIDEO", "1");
    try {
      const clip = path.join(home, "gemini-recording.mp4");
      const generation = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=64x48:r=10",
        "-t", "2", "-c:v", "mpeg4", clip]);
      expect(generation.status, generation.stderr.toString()).toBe(0);
      const bytes = fs.readFileSync(clip).toString("base64");
      const body = { contents: [{ parts: [{ inlineData: { mimeType: "video/mp4", data: bytes } }, { text: "Describe the frame." }] }],
        tools: [{ functionDeclarations: [{ name: "report_scene", parametersJsonSchema: { type: "object", properties: { color: { type: "string" } } } }] }],
        generationConfig: { temperature: 0.2 } };
      const codex = target.startsWith("cx/");
      const action = codex ? ":streamGenerateContent" : ":generateContent";
      const clientModel = `gemini-3.1-pro-preview${action}`;
      const params = codex ? { provider: "cx", model: "gpt-6.3-astra", clientModel } : { path: `${target}${action}`.split("/") };
      const { POST: gemini } = codex ? await import("@/app/api/v1beta/astra/[provider]/[model]/models/[clientModel]/route.js") :
        await import("@/app/api/v1beta/models/[...path]/route.js");
      const endpoint = codex ? `/gemini-astra/${target}/v1beta/models/${clientModel}?alt=sse` : `/v1beta/models/${target}${action}`;
      const geminiRequest = payload => new Request(`http://localhost${endpoint}`, {
        method: "POST", headers: { "x-goog-api-key": key }, body: JSON.stringify(payload),
      });
      const clipped = structuredClone(body);
      clipped.contents[0].parts[0].videoMetadata = { startOffset: "1s" };
      expect((await gemini(geminiRequest(clipped), { params })).status).toBe(400);
      expect(fetchUpstream).not.toHaveBeenCalled();

      fetchUpstream.mockImplementationOnce(async (_url, options) => {
        const wire = JSON.parse(options.body);
        const args = { video_id: "video-1", start_seconds: 0, end_seconds: 1, modalities: ["frames"], frames: { fps: 1 } };
        expect(wire.tools.find(tool => tool.name === "report_scene").parameters.properties.color).toEqual({ type: "string" });
        if (!codex) return Response.json(envelope([{ ...read, ...args }]));
        const name = wire.tools.find(tool => tool.name?.includes("video_read")).name;
        return sse({ type: "function_call", id: "fc_video", call_id: read.call_id, name, arguments: JSON.stringify(args), status: "completed" });
      }).mockImplementationOnce(async () => {
        const call = { type: "function_call", id: "fc_scene", call_id: "call_scene", name: "report_scene", arguments: '{"color":"blue"}', status: "completed" };
        return codex ? sse(call) : Response.json(envelope([call]));
      });
      const response = await gemini(geminiRequest(body), { params });
      expect(response.ok, response.ok ? undefined : await response.clone().text()).toBe(true);
      const result = codex ? JSON.parse((await response.text()).trim().slice(6)) : await response.json();
      expect(result.candidates[0].content).toEqual({ role: "model", parts: [{ functionCall: {
        id: "call_scene", name: "report_scene", args: { color: "blue" },
      } }] });
      expect(result.usageMetadata).toMatchObject({ promptTokenCount: 20, candidatesTokenCount: 6, totalTokenCount: 26 });
      expect(JSON.stringify(outbound(1))).toContain("data:image/png;base64,");
      expect(JSON.stringify(fetchUpstream.mock.calls)).not.toContain(bytes);
      const dirs = fs.readdirSync(path.join(home, "hosted-video"));
      expect(dirs.flatMap(dir => fs.readdirSync(path.join(home, "hosted-video", dir)))).toEqual([]);
    } finally {
      vi.stubEnv("NINEROUTER_HOSTED_VIDEO", "0");
    }
  }, 12000,
);

it("routes Antigravity's built-in auxiliary model to configured Astra without requiring hosted video", async () => {
  const clientModel = "gemini-3.1-flash-lite:streamGenerateContent";
  const url = `http://localhost/gemini-astra/cx/gpt-6.3-astra/v1beta/models/${clientModel}?alt=sse`;
  const { POST: fixed } = await import("@/app/api/v1beta/astra/[provider]/[model]/models/[clientModel]/route.js");
  const makeRequest = () => new Request(url, { method: "POST", headers: { "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ parts: [{ text: "Name this session." }] }] }) });
  const unknown = await fixed(makeRequest(), { params: { provider: "gemini", model: "gemini-3.1-flash-lite", clientModel } });
  expect(unknown.status).toBe(404);
  fetchUpstream.mockResolvedValueOnce(sse(message));
  const response = await fixed(makeRequest(), { params: { provider: "cx", model: "gpt-6.3-astra", clientModel } });
  expect(response.ok, response.ok ? undefined : await response.clone().text()).toBe(true);
  expect(JSON.parse((await response.text()).trim().slice(6)).candidates[0].content.parts).toEqual([{ text: "A blue frame." }]);
  expect(outbound(0).model).toBe("gpt-6.3-astra");
  expect(outbound(0).tools?.some(tool => tool.type === "video_read")).not.toBe(true);
});
