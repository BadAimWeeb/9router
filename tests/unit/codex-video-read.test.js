import { afterEach, expect, it, vi } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { convertResponsesStreamToJson } from "../../open-sse/transformer/streamToJsonConverter.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import * as transport from "../../open-sse/utils/proxyFetch.js";

const model = "gpt-6.3-astra-1m";
const executor = new CodexExecutor();
const video = { type: "video_read", execution: "client" };
const question = { role: "user", content: [
  { type: "input_video_reference", execution: "client", video_id: "clip" },
  { type: "input_text", text: "What happened here?" },
] };
const lookup = { type: "function", name: "lookup", parameters: { type: "object", properties: {} } };
// A structurally valid but unauthenticated envelope for the mocked upstream.
const envelope = Buffer.alloc(73);
envelope[0] = 0x80;
const reasoning = { type: "reasoning", id: "rs_01", summary: [], encrypted_content: envelope.toString("base64url") };
const usage = { input_tokens: 12, output_tokens: 7, total_tokens: 19, output_tokens_details: { reasoning_tokens: 3 } };
const message = { type: "message", id: "msg_01", role: "assistant", content: [{ type: "output_text", text: "An event occurred.", annotations: [] }] };
const frame = "data:image/png;base64,AAAA";
const audio = "data:audio/wav;base64,AAAA";

function request(body, clientRequestedStreaming = false) {
  return executor.execute({ model, sourceFormat: FORMATS.OPENAI_RESPONSES, stream: true, clientRequestedStreaming,
    credentials: { accessToken: "fixture-token", connectionId: "fixture" }, body: { model, store: false, ...body } });
}

function reply(events, crlf = false) {
  const eol = crlf ? "\r\n" : "\n";
  const wire = events.map(([type, fields], sequence_number) => `event: ${type}${eol}data: ${JSON.stringify({ type, sequence_number, ...fields })}${eol}${eol}`).join("");
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < wire.length; i += 127) controller.enqueue(encoder.encode(wire.slice(i, i + 127)));
    controller.close();
  } }), { headers: { "content-type": "text/event-stream", "x-test-usage": "preserved" } });
}

const added = (output_index, item) => ["response.output_item.added", { output_index, item }];
const done = (output_index, item) => ["response.output_item.done", { output_index, item }];
const delta = (output_index, item_id, delta) => ["response.function_call_arguments.delta", { output_index, item_id, delta }];
const completed = output => ["response.completed", { response: { id: "resp_01", object: "response", status: "completed", output, usage } }];
const fn = (name, id, call_id, args) => ({ type: "function_call", name, id, call_id, status: "completed", arguments: JSON.stringify(args) });

function collectEvents(text) {
  return text.split("\n\n").flatMap(frame => {
    const data = /^data: (\{.*\})$/m.exec(frame);
    return data ? [JSON.parse(data[1])] : [];
  });
}

function getBridgeTools(wire) {
  const tools = wire.tools ?? wire.input.find(item => item.type === "additional_tools")?.tools;
  const metadata = tools.find(tool => tool.parameters?.properties?.video_id && !tool.parameters.properties.start_seconds);
  const read = tools.find(tool => tool.parameters?.properties?.start_seconds);
  return { tools, metadata, read };
}

afterEach(() => vi.restoreAllMocks());

it("translates native video events and tool declarations over regular Codex Responses without changing mixed function events", async () => {
  let requestedTools;
  const upstream = vi.spyOn(transport, "proxyAwareFetch").mockImplementation(async (_url, options) => {
    const body = JSON.parse(options.body);
    expect(options.headers["x-openai-internal-codex-responses-lite"]).toBeUndefined();
    expect(body).toMatchObject({ model: "gpt-6.3-astra", store: false, include: ["reasoning.encrypted_content"] });
    const { tools, metadata, read } = getBridgeTools(body);
    expect(tools).toEqual([expect.objectContaining({ type: "function", name: metadata.name }),
      expect.objectContaining({ type: "function", name: read.name }), lookup]);
    expect(body.input.find(item => item.role === "user").content).toEqual([
      { type: "input_text", text: expect.stringContaining('"video_id":"clip"') }, question.content[1],
    ]);
    requestedTools = [metadata.name, read.name];
    const call = fn(metadata.name, "fc_v1", "call_meta", { video_id: "clip" });
    const other = fn(lookup.name, "fc_own", "call_own", {});
    return reply([
      ["response.created", { response: { id: "resp_01", tools } }], done(0, reasoning),
      added(1, { ...call, status: "in_progress", arguments: "" }),
      delta(1, call.id, call.arguments.slice(0, 5)), added(2, { ...other, arguments: "" }),
      delta(2, other.id, other.arguments), delta(1, call.id, call.arguments.slice(5)),
      ["response.function_call_arguments.done", { output_index: 1, item_id: call.id, arguments: call.arguments }],
      done(1, { ...call, arguments: "" }), done(2, other), completed([reasoning, call, other]),
    ], true);
  });

  const { response } = await request({ input: [question], tools: [video, lookup] }, true);
  const text = await response.text();
  for (const name of requestedTools) expect(text).not.toContain(name);
  expect(response.headers.get("x-test-usage")).toBe("preserved");
  const events = collectEvents(text);
  const native = { type: "video_metadata_call", execution: "client", id: "fc_v1", call_id: "call_meta", video_id: "clip" };
  expect(events.map(event => event.sequence_number)).toEqual([0, 1, 2, 4, 5, 8, 9, 10]);
  expect(events[0].response.tools).toEqual([video, lookup]);
  expect(events.filter(event => event.item?.id === native.id).map(event => event.item)).toEqual([native, native]);
  expect(events.filter(event => event.type === "response.function_call_arguments.delta")).toEqual([
    { type: "response.function_call_arguments.delta", sequence_number: 5, output_index: 2, item_id: "fc_own", delta: "{}" },
  ]);
  expect(events.at(-1).response).toMatchObject({ usage, output: [reasoning, native, { type: "function_call", name: lookup.name, call_id: "call_own" }] });
  expect(upstream).toHaveBeenCalledOnce();
});

it("replays metadata, encrypted reasoning, and timestamped frames with inline audio across JSON turns", async () => {
  const args = { video_id: "clip", start_seconds: 1, end_seconds: 2, modalities: ["frames", "audio"],
    frames: { fps: 2, crop: { x: 1, y: 2, width: 800, height: 450 }, size: { width: 640, height: 360 } }, compression: 0.05 };
  const meta = { type: "video_metadata_call", id: "fc_v1", call_id: "call_meta", execution: "client", video_id: "clip" };
  const metadata = { duration_seconds: 2, width: 1920, height: 1080, source_fps: 30, has_audio: true };
  const history = [question, reasoning, meta, { type: "video_metadata_call_output", call_id: meta.call_id, execution: "client", output: metadata }];
  const tools = [video, lookup];
  const lookupCall = fn(lookup.name, "fc_lookup", "call_lookup", {});
  const lookupResult = { type: "function_call_output", call_id: lookupCall.call_id, output: "lookup result" };
  const upstream = vi.spyOn(transport, "proxyAwareFetch").mockImplementationOnce(async (_url, options) => {
    const wire = JSON.parse(options.body);
    const { metadata: metaTool, read } = getBridgeTools(wire);
    expect(options.headers["x-openai-internal-codex-responses-lite"]).toBeUndefined();
    expect(wire.input.slice(-3)).toEqual([
      { type: "reasoning", summary: [], encrypted_content: reasoning.encrypted_content },
      { type: "function_call", call_id: meta.call_id, name: metaTool.name, arguments: '{"video_id":"clip"}' },
      { type: "function_call_output", call_id: meta.call_id, output: JSON.stringify(metadata) },
    ]);
    const call = fn(read.name, "fc_v2", "call_read", args);
    return reply([added(0, { ...call, arguments: "" }), done(0, call), done(1, lookupCall), completed([])]);
  }).mockImplementationOnce(async (_url, options) => {
    const wire = JSON.parse(options.body);
    const { read } = getBridgeTools(wire);
    const [replay, siblingReplay, result, siblingResult, media] = wire.input.slice(-5);
    expect(replay).toMatchObject({ type: "function_call", name: read.name, call_id: "call_read", status: "completed" });
    expect(JSON.parse(replay.arguments)).toEqual(args);
    expect(siblingReplay).toMatchObject({ type: "function_call", name: lookup.name, call_id: lookupCall.call_id });
    expect(result).toEqual({ type: "function_call_output", call_id: "call_read", output: expect.stringContaining("following user media") });
    expect(siblingResult).toEqual(lookupResult);
    expect(media).toEqual({ type: "message", role: "user", content: [
      { type: "input_text", text: 'Video samples for call "call_read":' },
      { type: "input_text", text: "Video frame at 1 seconds:" }, { type: "input_image", image_url: frame },
      { type: "input_text", text: "Video frame at 1.5 seconds:" }, { type: "input_image", image_url: frame },
      { type: "input_text", text: "Video audio starting at 1 seconds:" }, { type: "input_audio", audio_url: audio },
    ] });
    return reply([done(0, message), completed([message])]);
  });

  const response = await request({ input: history, tools });
  const json = await convertResponsesStreamToJson(response.response.body);
  expect(json).toMatchObject({ usage, output: [{ ...args, type: "video_read_call", execution: "client", id: "fc_v2", call_id: "call_read", status: "completed" }, lookupCall] });
  const followUp = await request({ tools, input: [...history, ...json.output, {
    type: "video_read_call_output", execution: "client", call_id: "call_read", status: "completed", output: {
      frames: [{ timestamp_seconds: 1, image_url: frame }, { timestamp_seconds: 1.5, image_url: frame }],
      audio: { start_seconds: 1, audio_url: audio },
    },
  }, lookupResult] });
  expect(await convertResponsesStreamToJson(followUp.response.body)).toMatchObject({ output: [message], usage });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("fails malformed reserved calls without emitting fake functions or orphan output positions", async () => {
  const upstream = vi.spyOn(transport, "proxyAwareFetch").mockImplementation(async (_url, options) => {
    const { metadata, read } = getBridgeTools(JSON.parse(options.body));
    const malformed = { ...fn(read.name, "fc_bad", "call_bad", {}), arguments: '{"video_id":' };
    const unreferenced = fn(metadata.name, "fc_hallucination", "call_unknown", { video_id: "not-the-client-video" });
    return reply([added(0, { ...malformed, arguments: "" }), delta(0, malformed.id, malformed.arguments),
      done(0, malformed), added(1, { ...unreferenced, arguments: "" }), done(1, unreferenced),
      added(2, { ...message, content: [] }), done(2, message), completed([])]);
  });
  const { response } = await request({ input: [question], tools: [video] }, true);
  const json = convertResponsesStreamToJson(response.clone().body);
  const text = await response.text();
  expect(text).toContain("event: response.failed");
  const events = collectEvents(text);
  expect(events.filter(event => event.item).map(event => [event.output_index, event.item.id])).toEqual([[0, message.id], [0, message.id]]);
  expect(events.at(-1)).toMatchObject({ type: "response.failed", response: {
    status: "failed", error: { code: "invalid_video_call" }, output: [message], usage,
  } });
  expect(events.some(event => event.type.includes("function_call_arguments"))).toBe(false);
  expect(await json).toMatchObject({ status: "failed", error: { code: "invalid_video_call" }, output: [message], usage });
  expect(upstream).toHaveBeenCalledOnce();
});

it("rejects a client-supplied function using a bridge name before contacting Codex", async () => {
  const upstream = vi.spyOn(transport, "proxyAwareFetch");
  const { response } = await request({ input: [question], tools: [video, { ...lookup, name: " _9router_video_read " }] });
  expect(response.status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});

it("does not forward a malformed media result or fetch a remote frame", async () => {
  const upstream = vi.spyOn(transport, "proxyAwareFetch").mockImplementation(async (_url, options) => {
    const { input } = JSON.parse(options.body);
    expect(input.at(-1)).toEqual({ type: "function_call_output", call_id: "call_read", output: expect.stringContaining("valid video result") });
    expect(options.body).not.toContain("example.com");
    return reply([completed([message])]);
  });
  const { response } = await request({ tools: [video], input: [question, {
    type: "video_read_call", execution: "client", id: "fc_v2", call_id: "call_read", video_id: "clip", status: "completed",
    start_seconds: 1, end_seconds: 2, modalities: ["frames"], frames: { fps: 1 },
  }, {
    type: "video_read_call_output", execution: "client", call_id: "call_read", status: "completed",
    output: { frames: [{ timestamp_seconds: 1, image_url: "https://example.com/frame.png" }] },
  }] });
  expect(await convertResponsesStreamToJson(response.body)).toMatchObject({ output: [message] });
  expect(upstream).toHaveBeenCalledOnce();
});
