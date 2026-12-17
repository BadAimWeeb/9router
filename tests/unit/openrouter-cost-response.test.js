import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  saveRequestUsage: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  appendRequestLog: vi.fn(async () => {}),
  resolveRequestCost: vi.fn(async () => ({ cost: 0.00123456, costSource: "estimate" })),
}));

vi.mock("@/lib/usageDb.js", () => ({
  saveRequestUsage: mocks.saveRequestUsage,
  saveRequestDetail: mocks.saveRequestDetail,
  appendRequestLog: mocks.appendRequestLog,
  trackPendingRequest: vi.fn(),
  resolveRequestCost: mocks.resolveRequestCost,
}));

const { handleNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
const { resolveUsageCost } = await import("../../open-sse/handlers/chatCore/requestDetail.js");
const { buildOnStreamComplete, handleStreamingResponse } = await import("../../open-sse/handlers/chatCore/streamingHandler.js");
const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
const { createStreamController } = await import("../../open-sse/utils/streamHandler.js");
const { createPassthroughStreamWithLogger, createSSETransformStreamWithLogger } = await import("../../open-sse/utils/stream.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { formatEffectiveCost, getCostSource, getCostSourceLabel, getEffectiveCost } = await import("../../src/app/(dashboard)/dashboard/usage/components/costDisplay.js");

function callNonStreaming(usage, sourceFormat = FORMATS.OPENAI, provider = "openrouter") {
  return handleNonStreamingResponse({
    providerResponse: new Response(JSON.stringify({
      id: "chatcmpl-cost",
      choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
      usage,
    }), { status: 200, headers: { "Content-Type": "application/json" } }),
    provider,
    model: "gpt-4o",
    sourceFormat,
    targetFormat: FORMATS.OPENAI,
    body: { stream: false },
    stream: false,
    requestStartTime: Date.now(),
    connectionId: "connection-cost",
    trackDone: () => {},
    appendLog: () => {},
  });
}

function streamComplete(provider = "openrouter") {
  return buildOnStreamComplete({
    provider,
    model: "gpt-4o",
    connectionId: "connection-cost",
    requestStartTime: Date.now(),
    body: { messages: [] },
    stream: true,
  }).onStreamComplete;
}

async function collect(stream) {
  const text = await new Response(stream).text();
  return text.split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)));
}

async function runChatStream(usage, provider = "openrouter") {
  const encoder = new TextEncoder();
  const chunks = [
    { id: "chatcmpl-cost", choices: [{ index: 0, delta: { content: "OK" } }] },
    { id: "chatcmpl-cost", choices: [], usage },
  ];
  const input = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  const output = input.pipeThrough(createPassthroughStreamWithLogger(
    provider, null, "gpt-4o", "connection-cost", { messages: [] }, streamComplete(provider)
  ));
  return collect(output);
}

describe("OpenRouter non-streaming response cost", () => {
  beforeEach(() => vi.clearAllMocks());

  it("labels raw reported usage as upstream before format extraction", async () => {
    await expect(resolveUsageCost("openrouter", "gpt-4o", {
      input_tokens: 5, output_tokens: 1, cost: 0.00001,
    })).resolves.toMatchObject({ cost: 0.00001, cost_source: "upstream" });
    expect(mocks.resolveRequestCost).not.toHaveBeenCalled();
  });

  it.each([0, 0.00000123])("preserves upstream cost %s in response and saved usage", async (cost) => {
    const result = await callNonStreaming({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost });
    const body = await result.response.json();

    expect(body.usage).toMatchObject({ cost, cost_source: "upstream" });
    expect(mocks.resolveRequestCost).not.toHaveBeenCalled();
    expect(mocks.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      tokens: expect.objectContaining({ cost, cost_source: "upstream" }),
    }));
    expect(mocks.saveRequestDetail).toHaveBeenCalledWith(expect.objectContaining({
      tokens: expect.objectContaining({ cost, cost_source: "upstream" }),
    }));
  });

  it.each([
    { name: "missing", cost: undefined },
    { name: "numeric string", cost: "0.9" },
    { name: "negative", cost: -1 },
    { name: "infinite", cost: Infinity },
  ])("falls back to one estimate for $name cost", async ({ cost }) => {
    const result = await callNonStreaming({ prompt_tokens: 100, completion_tokens: 20, cost });
    const body = await result.response.json();

    expect(body.usage).toMatchObject({ cost: 0.00123456, cost_source: "estimate" });
    expect(mocks.resolveRequestCost).toHaveBeenCalledTimes(1);
    expect(mocks.saveRequestUsage.mock.calls[0][0].tokens).toMatchObject({
      cost: body.usage.cost,
      cost_source: body.usage.cost_source,
    });
  });

  it("keeps cost through Chat Completions to Responses conversion", async () => {
    const result = await callNonStreaming(
      { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0000042 },
      FORMATS.OPENAI_RESPONSES
    );
    const body = await result.response.json();
    expect(body.object).toBe("response");
    expect(body.usage).toMatchObject({ input_tokens: 2010, cost: 0.0000042, cost_source: "upstream" });
  });
});

describe("OpenRouter streaming response cost", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([0, 0.00000789])("preserves final upstream cost %s and passes it to persistence", async (cost) => {
    const chunks = await runChatStream({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost });
    const final = chunks.find((chunk) => chunk.usage);

    expect(final.usage).toMatchObject({ cost, cost_source: "upstream" });
    expect(mocks.resolveRequestCost).not.toHaveBeenCalled();
    expect(mocks.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      tokens: expect.objectContaining({ cost, cost_source: "upstream" }),
    }));
  });

  it.each([
    { name: "missing", cost: undefined },
    { name: "malformed", cost: "not-a-number" },
    { name: "negative", cost: -0.1 },
  ])("uses the same estimate for $name final cost and saved usage", async ({ cost }) => {
    const chunks = await runChatStream({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost });
    const final = chunks.find((chunk) => chunk.usage);

    expect(final.usage).toMatchObject({ cost: 0.00123456, cost_source: "estimate" });
    expect(mocks.resolveRequestCost).toHaveBeenCalledTimes(1);
    expect(mocks.saveRequestUsage.mock.calls[0][0].tokens).toMatchObject({
      cost: final.usage.cost,
      cost_source: final.usage.cost_source,
    });
  });

  it("adds estimated cost to a converted Responses completion", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      { id: "chatcmpl-cost", choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }] },
      { id: "chatcmpl-cost", choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } },
    ];
    const input = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    const output = input.pipeThrough(createSSETransformStreamWithLogger(
      FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, "openrouter", null, null, "gpt-4o",
      null, { messages: [] }, streamComplete()
    ));
    const chunksOut = await collect(output);
    const terminal = chunksOut.find((chunk) => chunk.type === "response.completed");
    expect(terminal.response.usage).toMatchObject({ cost: 0.00123456, cost_source: "estimate" });
    expect(mocks.saveRequestUsage.mock.calls[0][0].tokens).toMatchObject({ cost: 0.00123456, cost_source: "estimate" });
  });

  it.each([
    ["openrouter", undefined, 0.00009, "upstream"],
    ["nanogpt", "USD", 0.00123456, "estimate"],
    ["nanogpt-payg", "USD", 0.00009, "upstream"],
    ["nanogpt-payg", "XNO", 0.00123456, "estimate"],
  ])("settles %s Responses terminal usage with currency %s", async (provider, currency, cost, source) => {
    const encoder = new TextEncoder();
    const event = {
      type: "response.completed",
      response: {
        id: "resp-cost",
        status: "completed",
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, cost: 0.00009, currency },
      },
    };
    const input = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`event: response.completed\ndata: ${JSON.stringify(event)}\n\n`));
        controller.close();
      },
    });
    const output = input.pipeThrough(createSSETransformStreamWithLogger(
      FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI_RESPONSES, provider, null, null, "gpt-4o",
      null, { messages: [] }, streamComplete(provider)
    ));
    const chunks = await collect(output);
    const terminal = chunks.find((chunk) => chunk.type === "response.completed");
    expect(terminal.response.usage).toMatchObject({ cost, cost_source: source });
    expect(terminal.response.usage.currency).not.toBe("XNO");
    expect(mocks.saveRequestUsage.mock.calls[0][0].tokens).toMatchObject({ cost, cost_source: source });
  });
});

describe("NanoGPT Chat Completions billing", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["nanogpt", "USD", 0, 0.00123456, "estimate"],
    ["nanogpt", "USD", 0.075, 0.00123456, "estimate"],
    ["nanogpt-payg", "USD", 0.075, 0.075, "upstream"],
    ["nanogpt-payg", "XNO", 0.075, 0.00123456, "estimate"],
    ["nanogpt-payg", undefined, undefined, 0.00123456, "estimate"],
  ])("uses USD accounting for %s %s charge %s on JSON and SSE", async (provider, currency, cost, expected, source) => {
    const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost, currency };
    const json = await (await callNonStreaming(usage, FORMATS.OPENAI, provider)).response.json();
    const chunks = await runChatStream(usage, provider);
    const billed = { cost: expected, cost_source: source };
    expect(json.usage).toMatchObject(billed);
    expect(json.usage.currency).not.toBe("XNO");
    const streamed = chunks.find(chunk => chunk.usage).usage;
    expect(streamed).toMatchObject(billed);
    expect(streamed.currency).not.toBe("XNO");
    expect(mocks.resolveRequestCost).toHaveBeenCalledTimes(source === "estimate" ? 2 : 0);
    for (const mock of [mocks.saveRequestUsage, mocks.saveRequestDetail]) {
      expect(mock).toHaveBeenCalledTimes(2);
      for (const [entry] of mock.mock.calls) expect(entry.tokens).toMatchObject(billed);
    }
  });

  it("displays the selected estimate even with a valid USD charge in the breakdown", () => {
    const detail = { costSource: "estimate", costBreakdown: { billedCost: 0, billedCurrency: "USD", estimatedCost: 0.003 } };
    expect(getEffectiveCost(detail)).toBe(0.003);
    expect(getCostSourceLabel(getCostSource(detail))).toBe("Estimated");
  });
});

describe("Token Harbor exact response cache", () => {
  beforeEach(() => vi.clearAllMocks());
  const originalUsage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.125 };
  const exact = { cost: 0, cost_source: "upstream" };

  async function request({ transport, usage, provider = "tokenharbor", cache = "exact" }) {
    const stream = transport === "stream";
    const sse = transport !== "json";
    const payload = sse
      ? `data: ${JSON.stringify({ id: "chatcmpl-cache", choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`
      : JSON.stringify({ id: "chatcmpl-cache", choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage });
    const options = {
      providerResponse: new Response(payload, { headers: { "Content-Type": sse ? "text/event-stream" : "application/json", "X-TH-Cache-Layer": cache } }),
      provider, model: "gpt-4o", sourceFormat: FORMATS.OPENAI, targetFormat: FORMATS.OPENAI,
      body: { messages: [] }, stream, requestStartTime: Date.now(), trackDone() {}, appendLog() {},
    };
    if (stream) {
      const callbacks = buildOnStreamComplete(options);
      const result = await handleStreamingResponse({ ...options, ...callbacks, streamController: createStreamController() });
      return (await collect(result.response.body)).find(chunk => chunk.usage)?.usage;
    }
    const result = await (sse ? handleForcedSSEToJson(options) : handleNonStreamingResponse(options));
    return (await result.response.json()).usage;
  }

  it.each(["json", "stream", "sse-to-json"])("overrides the original charge in %s output, details and usage history", async (transport) => {
    expect(await request({ transport, usage: originalUsage })).toMatchObject(exact);
    expect(mocks.resolveRequestCost).not.toHaveBeenCalled();
    expect(mocks.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({ tokens: expect.objectContaining(exact) }));
    expect(mocks.saveRequestDetail).toHaveBeenLastCalledWith(expect.objectContaining({ tokens: expect.objectContaining(exact) }));
  });

  it("records authoritative zero even with no usage field or local API key", async () => {
    await request({ transport: "json" });
    expect(mocks.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      onlyIfMetered: false, tokens: expect.objectContaining(exact),
    }));
  });

  it.each([{ provider: "openrouter" }, { cache: "prompt" }])("does not waive costs outside exact Token Harbor hits (%j)", async (options) => {
    expect(await request({ transport: "json", usage: originalUsage, ...options })).toMatchObject({ cost: 0.125, cost_source: "upstream" });
  });
});

describe("request effective cost formatting", () => {
  it("retains small values and labels their source", () => {
    expect(formatEffectiveCost(0.00000123)).toBe("$0.00000123");
    expect(formatEffectiveCost(0)).toBe("$0.00");
    expect(formatEffectiveCost(1.2)).toBe("$1.20");
    expect(getCostSourceLabel("upstream")).toBe("Billed");
    expect(getCostSourceLabel("estimate")).toBe("Estimated");
  });

  it("shows a USD estimate instead of the foreign charge and does not show unavailable cost as zero", () => {
    expect(getEffectiveCost({ tokens: { cost: 0.75 }, costBreakdown: { billedCost: 0.75, billedCurrency: "XNO", estimatedCost: 0.003 } })).toBe(0.003);
    expect(getEffectiveCost({ tokens: { cost: 0 }, costBreakdown: { billedCost: null, estimatedCost: null } })).toBeNull();
    expect(getEffectiveCost({ costBreakdown: { billedCost: 0, billedCurrency: "USD", estimatedCost: 0.012 } })).toBe(0);
  });

  it("reads the persisted detail token metadata without confusing malformed values", () => {
    expect(getEffectiveCost({ tokens: { cost: 0.00000001, cost_source: "upstream" } })).toBe(0.00000001);
    expect(formatEffectiveCost(1e-9)).toBe("$1.00e-9");
    expect(getEffectiveCost({ tokens: { cost: "0.01" } })).toBeNull();
  });
});
