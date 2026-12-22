import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
  ["hosted tool", { tools: [{ ...tool, execution: "server" }] }, /client execution/],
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
