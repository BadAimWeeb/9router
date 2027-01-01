import { beforeEach, describe, expect, it, vi } from "vitest";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("../../open-sse/executors/index.js", () => ({ getExecutor: () => ({ noAuth: true, execute }) }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
}));

const { recoverDsmlToolCalls } = await import("../../open-sse/utils/dsmlToolCalls.js");
const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { default: REGISTRY } = await import("../../open-sse/providers/registry/index.js");

const parameters = { type: "object", properties: { i: { type: "string" }, command: { type: "string" }, timeout: { type: "integer" } } };
const request = { tools: ["bash", "list"].map(name => ({ type: "function", function: { name, parameters } })) };
const dsml = (envelope = "tool_calls", bar = "｜", gap = "") => {
  const mark = `${bar}DSML${bar}${gap}`;
  return `<${mark}${envelope}>\n<${mark}invoke name="bash">\n<${mark}parameter name="command" string="true">echo "a < b" && ls\n</${mark}parameter>\n` +
    `<${mark}parameter name="timeout" string="false">12345678901234567890</${mark}parameter>\n</${mark}invoke>\n</${mark}${envelope}>`;
};
const ARGS = '{"command":"echo \\"a < b\\" && ls\\n","timeout":12345678901234567890}';
const repeatedParameterDsml = `<｜DSML｜ calls>
<｜DSML｜ invoke name="bash">
<｜DSML｜ parameter name="i" string="true">Locating search anchor returns</｜DSML｜ parameter>
<｜DSML｜ parameter name="command" string="true">sed -n '486,610p' tetrio_hint/planner.py</｜DSML｜ parameter>
<｜DSML｜ parameter name="i" string="true">Reading search anchor body</｜DSML｜ parameter>
</｜DSML｜ invoke>
</｜DSML｜ calls>`;
const event = (delta, finish_reason = null) => ({ id: "c1", object: "chat.completion.chunk", created: 1, model: "deepseek", choices: [{ index: 0, delta, finish_reason }] });
const split = (text, size) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [];
const stream = (events, { done = true, bytes = 0 } = {}) => {
  const encoded = new TextEncoder().encode(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : ""));
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < encoded.length; i += bytes || encoded.length) controller.enqueue(encoded.slice(i, i + (bytes || encoded.length)));
    controller.close();
  } }), { headers: { "content-type": "text/event-stream" } });
};
const textStream = (text, { size = 5, finish = "stop", ...options } = {}) =>
  stream([event({ role: "assistant", content: "" }), ...split(text, size).map(content => event({ content })), ...(finish ? [event({}, finish)] : [])], options);
const recover = (response, extra = {}) => recoverDsmlToolCalls(response, { provider: "custom", model: "deepseek-v4", request, stream: true, ...extra });
const collect = async response => {
  const events = (await response.text()).split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
  const choices = events.flatMap(e => e.choices);
  return { text: choices.map(c => c.delta.content ?? "").join(""), calls: choices.flatMap(c => c.delta.tool_calls ?? []),
    finish: choices.map(c => c.finish_reason).filter(Boolean) };
};

describe("DSML stream recovery", () => {
  it.each([["tool_calls"], ["function_calls"], ["calls", "｜", " "], ["calls", "｜｜", " "], ["tool_calls", "|"]])(
    "rebuilds %s blocks with %s bars at every chunk size", async (envelope, bar, gap) => {
      for (const size of [1, 2, 3, 7, 5000]) {
        const result = await collect(recover(textStream(`Checking.\n\n${dsml(envelope, bar, gap)}`, { size, bytes: 11 })));
        expect(result.text).toBe("Checking.\n\n");
        expect(result.calls).toEqual([{ index: 0, id: expect.stringMatching(/^call_/), type: "function", function: { name: "bash", arguments: ARGS } }]);
        expect(result.finish).toEqual(["tool_calls"]);
      }
    });

  it("recovers parallel, empty-argument and JSON-body calls without a whitespace text block", async () => {
    const block = '\n\n<｜DSML｜tool_calls><｜DSML｜invoke name="list"></｜DSML｜invoke>\n<｜DSML｜invoke name="bash">{"command":"ls"}</｜DSML｜invoke></｜DSML｜tool_calls>';
    const result = await collect(recover(textStream(block)));
    expect(result.text).toBe("");
    expect(result.calls.map(c => [c.index, c.function.name, c.function.arguments])).toEqual([[0, "list", "{}"], [1, "bash", '{"command":"ls"}']]);
  });

  it("accepts a stripped envelope closer, and a stream that ends with only [DONE]", async () => {
    const open = dsml().replace("</｜DSML｜tool_calls>", "");
    expect((await collect(recover(textStream(open)))).calls).toHaveLength(1);
    const done = await collect(recover(textStream(dsml(), { finish: null })));
    expect([done.calls.length, done.finish]).toEqual([1, ["tool_calls"]]);
  });

  it.each([
    ["an undeclared tool", dsml().replace('"bash"', '"rm"'), "stop"],
    ["a truncated block", dsml().slice(0, 120), "length"],
    ["a truncated envelope", dsml().replace("</｜DSML｜tool_calls>", '<｜DSML｜invoke name="li'), "length"],
    ["a missing parameter closer", dsml().replace("</｜DSML｜parameter>", ""), "stop"],
    ["a fenced example", `Example:\n\`\`\`xml\n${dsml()}\n\`\`\`\nDone.`, "stop"],
    ["an inline example", "Use `<｜DSML｜tool_calls>` to call tools.", "stop"],
    ["ordinary markup", "a < b, <div>, <｜DS and <", "stop"],
  ])("leaves %s as text", async (_name, text, finish) => {
    const result = await collect(recover(textStream(text, { finish, size: 3 })));
    expect(result).toEqual({ text, calls: [], finish: [finish] });
  });

  it("does not run a call twice when the upstream also sends it structured", async () => {
    const native = { index: 0, id: "native", type: "function", function: { name: "bash", arguments: ARGS } };
    const both = dsml().replace("</｜DSML｜tool_calls>", '<｜DSML｜invoke name="list"></｜DSML｜invoke></｜DSML｜tool_calls>');
    const result = await collect(recover(stream([event({ content: both }), event({ tool_calls: [native] }), event({}, "stop")])));
    expect(result.calls.map(c => [c.index, c.function.name])).toEqual([[0, "bash"], [1, "list"]]);
    expect(result.text).toBe("");
  });

  it("keeps unaffected streams byte-identical", async () => {
    const source = ': ping\n\ndata:{"choices":[{"index":0,"delta":{"content":"hi \\u003cb>"}}]}\n\ndata: {"choices":[],"usage":{"total_tokens":2}}\r\n\r\ndata: [DONE]\n\n';
    expect(await recover(new Response(source, { headers: { "content-type": "text/event-stream" } })).text()).toBe(source);
  });

  it("only applies to model names containing deepseek", async () => {
    const response = textStream(dsml());
    for (const model of ["glm-5", "gpt-6.3-astra", "", undefined]) expect(recover(response, { model })).toBe(response);
    expect(recover(response, { provider: "deepseek", model: "other" })).toBe(response);
    for (const extra of [{ model: "deepseek-ai/DeepSeek-V4.1-Flash" }, { model: "alias", request: { ...request, model: "DeepSeek-V4" } }]) {
      expect((await collect(recover(textStream(dsml()), extra))).calls).toHaveLength(1);
    }
  });

  it("does not touch requests that cannot call tools or cookie executors with their own nonce policy", () => {
    const response = textStream(dsml());
    expect(recover(response, { request: {} })).toBe(response);
    expect(recover(response, { request: { ...request, tool_choice: "none" } })).toBe(response);
    const cookies = REGISTRY.filter(entry => entry.category === "webCookie");
    expect(cookies.length).toBeGreaterThan(0);
    for (const { id } of cookies) expect(recover(response, { provider: id }), id).toBe(response);
  });
});

describe("DSML recovery through chatCore", () => {
  beforeEach(() => { execute.mockReset(); });
  const run = async (body, sourceFormat, response) => {
    execute.mockImplementationOnce(async ({ body: sent }) => ({ response, url: "https://upstream.test", transformedBody: sent }));
    const result = await handleChatCore({ body: { model: "custom", ...body }, modelInfo: { provider: "openai-compatible-test", model: "deepseek-v4" },
      credentials: { apiKey: "k", providerSpecificData: { baseUrl: "https://upstream.test/v1" } }, sourceFormatOverride: sourceFormat,
      clientRawRequest: { endpoint: "/v1/test", headers: {}, body: {} } });
    expect(result.success, JSON.stringify(result.error)).toBe(true);
    return result.response;
  };
  const events = async response => (await response.text()).split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
  const messages = [{ role: "user", content: "list files" }];
  const completion = (content = `Checking.\n\n${dsml()}`) => Response.json({ id: "c1", object: "chat.completion", created: 1, model: "deepseek",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });

  it("returns OpenAI tool calls for JSON and streaming clients", async () => {
    const json = await (await run({ messages, ...request, stream: false }, "openai", completion())).json();
    expect(json.choices[0]).toMatchObject({ finish_reason: "tool_calls", message: { content: "Checking.",
      tool_calls: [{ type: "function", function: { name: "bash", arguments: ARGS } }] } });
    const chunks = await events(await run({ messages, ...request, stream: true }, "openai", textStream(dsml())));
    expect(chunks.flatMap(c => c.choices[0]?.delta?.tool_calls ?? [])).toHaveLength(1);
    expect(JSON.stringify(chunks)).not.toContain("DSML");
  });

  it("recovers the Windows omp tool call using the final repeated argument", async () => {
    const args = JSON.stringify({ i: "Reading search anchor body", command: "sed -n '486,610p' tetrio_hint/planner.py" });
    const toolCalls = [{ type: "function", function: { name: "bash", arguments: args } }];
    const json = await (await run({ messages, ...request, stream: false }, "openai", completion(repeatedParameterDsml))).json();
    expect(json.choices[0]).toMatchObject({ finish_reason: "tool_calls", message: { content: null, tool_calls: toolCalls } });

    const result = await collect(await run({ messages, ...request, stream: true }, "openai", textStream(repeatedParameterDsml, { size: 1 })));
    expect(result).toMatchObject({ text: "", calls: toolCalls, finish: ["tool_calls"] });
  });

  it("returns Claude tool_use blocks", async () => {
    const tools = [{ name: "bash", input_schema: parameters }];
    const chunks = await events(await run({ messages, tools, max_tokens: 100, stream: true }, "claude", textStream(`Checking.\n\n${dsml()}`)));
    expect(chunks.find(c => c.content_block?.type === "tool_use").content_block.name).toBe("bash");
    expect(JSON.parse(chunks.map(c => c.delta?.partial_json ?? "").join("")).command).toBe(JSON.parse(ARGS).command);
    expect(chunks.find(c => c.type === "message_delta").delta.stop_reason).toBe("tool_use");
    expect(JSON.stringify(chunks)).not.toContain("DSML");
  });

  it("returns Responses function calls", async () => {
    const tools = [{ type: "function", name: "bash", parameters }];
    const chunks = await events(await run({ input: messages, tools, stream: true }, "openai-responses", textStream(dsml())));
    const completed = chunks.find(c => c.type === "response.completed").response;
    expect(completed.output.filter(item => item.type === "function_call")).toMatchObject([{ name: "bash", arguments: ARGS }]);
    expect(JSON.stringify(chunks)).not.toContain("DSML");
  });
});
