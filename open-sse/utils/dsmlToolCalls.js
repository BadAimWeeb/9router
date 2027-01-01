// DeepSeek's native tool syntax (DSML) reaches `content` when an upstream's tool parser misses it:
//   <｜DSML｜tool_calls><｜DSML｜invoke name="bash">
//   <｜DSML｜parameter name="command" string="true">ls</｜DSML｜parameter>
//   </｜DSML｜invoke></｜DSML｜tool_calls>
// The turn then ends as plain text and the client never runs the call. This rebuilds structured
// tool_calls on the upstream Chat response, before any client-format translation.
//
// Only complete calls to tools declared in the request are recovered. Quoted examples, undeclared
// names, and malformed or truncated blocks stay as text: a wrong guess here would execute something.
import { randomUUID } from "node:crypto";
import { PROVIDERS } from "../config/providers.js";
import { OPENAI_FINISH } from "../translator/schema/finishReasons.js";

const BARS = "[｜|]{1,2}"; // full-width as trained, ASCII as some gateways normalise it
const ENVELOPE = "tool_calls?|function_calls?|calls"; // V4, V3.2, V4.1
const OPENER = new RegExp(`<${BARS}DSML${BARS}\\s{0,4}(?:${ENVELOPE}|invoke)\\b`, "g");
const TAG = new RegExp(`<(/?)${BARS}DSML${BARS}\\s{0,4}(/?)\\s{0,4}(${ENVELOPE}|invoke|parameter)\\b([^<>]*)>`, "g");
// A chunk may end anywhere inside an opener.
const PARTIAL_OPENER = /^<(?:[｜|]{1,2}(?:D(?:S(?:M(?:L(?:[｜|]{1,2}\s{0,4}[a-z_]{0,14})?)?)?)?)?)?$/;
const TRUNCATED = new Set([OPENAI_FINISH.LENGTH, OPENAI_FINISH.CONTENT_FILTER]);

const attribute = (attrs, name) => new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`).exec(attrs)?.[2];

function nextTag(text, from) {
  TAG.lastIndex = from;
  const match = TAG.exec(text);
  if (!match) return null;
  const [, before, after, kind, attrs] = match;
  const name = attribute(attrs, "name");
  // Closers sometimes lose their slash, so a nameless invoke/parameter tag also closes.
  return { start: match.index, end: TAG.lastIndex, kind, attrs, name, closes: !!(before || after) || !name };
}

const isBlank = text => text.trim() === "";
const isJson = text => { try { JSON.parse(text); return true; } catch { return false; } };

// Returns JSON source text, so large integers are not rounded through a JS number.
function encodeValue(raw, attrs, schema) {
  const declared = attribute(attrs, "string");
  const isString = declared ? declared === "true" : schema?.type === "string";
  const trimmed = raw.trim();
  return !isString && isJson(trimmed) ? trimmed : JSON.stringify(raw);
}

function parseInvoke(text, open, tools) {
  if (!tools.has(open.name)) return null;
  const properties = tools.get(open.name);
  const args = new Map();
  let position = open.end;
  for (;;) {
    const tag = nextTag(text, position);
    if (!tag) return null;
    const between = text.slice(position, tag.start);
    if (tag.kind === "invoke" && tag.closes) {
      if (isBlank(between)) {
        const source = [...args].map(([key, value]) => `${JSON.stringify(key)}:${value}`).join(",");
        return { end: tag.end, name: open.name, arguments: `{${source}}` };
      }
      // Some models put one JSON object in the invoke body instead of parameters.
      const body = between.trim();
      return !args.size && body.startsWith("{") && isJson(body) ? { end: tag.end, name: open.name, arguments: body } : null;
    }
    if (!isBlank(between) || tag.kind !== "parameter" || tag.closes) return null;
    // Any other tag before the closer means this value's boundary is unknown.
    const close = nextTag(text, tag.end);
    if (!close || close.kind !== "parameter" || !close.closes) return null;
    // Like JSON object bodies, repeated keys use the last value.
    args.set(tag.name, encodeValue(text.slice(tag.end, close.start), tag.attrs, properties?.[tag.name]));
    position = close.end;
  }
}

function parseBlock(text, start, tools, truncated) {
  const first = nextTag(text, start);
  if (!first || first.start !== start) return null;
  const enveloped = first.kind !== "invoke";
  const calls = [];
  let position = enveloped ? first.end : start;
  for (;;) {
    const tag = nextTag(text, position);
    const adjacent = tag && isBlank(text.slice(position, tag.start));
    if (adjacent && tag.kind === "invoke" && !tag.closes) {
      const call = parseInvoke(text, tag, tools);
      if (!call) return null;
      calls.push(call);
      position = call.end;
      continue;
    }
    if (!calls.length) return null;
    if (adjacent && tag.kind !== "invoke" && tag.kind !== "parameter") return { end: tag.end, calls };
    if (!enveloped) return { end: position, calls };
    // Providers that stop on the envelope closer never send it.
    return !truncated && isBlank(text.slice(position)) ? { end: text.length, calls } : null;
  }
}

function isQuoted(before) {
  const lines = before.split("\n");
  const line = lines.pop();
  let fence = null;
  for (const candidate of lines) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(candidate)?.[1];
    if (!mark) continue;
    if (!fence) fence = mark;
    else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
  }
  return !!fence || (line.match(/`/g)?.length ?? 0) % 2 === 1;
}

function findOpener(text, before, from = 0) {
  OPENER.lastIndex = from;
  for (let match = OPENER.exec(text); match; match = OPENER.exec(text)) {
    const resume = OPENER.lastIndex;
    if (!isQuoted(before + text.slice(0, match.index))) return match.index;
    OPENER.lastIndex = resume;
  }
  return -1;
}

function extractCalls(text, before, tools, truncated) {
  const calls = [];
  let rest = "";
  let position = 0;
  for (;;) {
    const start = findOpener(text, before, position);
    const block = start < 0 ? null : parseBlock(text, start, tools, truncated);
    if (!block) break;
    rest += text.slice(position, start);
    calls.push(...block.calls);
    position = block.end;
  }
  rest += text.slice(position);
  return { text: calls.length && isBlank(rest) ? "" : rest, calls };
}

function callKey(name, args) {
  try { return JSON.stringify([name, Object.entries(JSON.parse(args || "{}")).sort(([a], [b]) => a < b ? -1 : 1)]); }
  catch { return null; }
}

/** Content filter for one choice. Text is released as soon as it cannot be part of a DSML block. */
class ChoiceFilter {
  constructor(tools) {
    this.tools = tools;
    this.visible = "";
    this.held = "";
    this.capturing = false;
    this.native = new Map();
    this.done = false;
    this.recovered = false;
  }

  feed(chunk) {
    if (this.capturing) { this.held += chunk; return ""; }
    const text = this.held + chunk;
    let cut = findOpener(text, this.visible);
    this.capturing = cut >= 0;
    if (cut < 0) {
      const last = text.lastIndexOf("<");
      cut = last >= 0 && PARTIAL_OPENER.test(text.slice(last)) ? last : text.length;
    }
    // Leading whitespace belongs to the tool block, not to an otherwise empty text block.
    if (isBlank(this.visible) && isBlank(text.slice(0, cut))) cut = 0;
    this.held = text.slice(cut);
    this.visible += text.slice(0, cut);
    return text.slice(0, cut);
  }

  addNative(toolCalls) {
    for (const [position, call] of toolCalls.entries()) {
      const index = call?.index ?? position;
      const known = this.native.get(index) ?? { name: "", arguments: "" };
      known.name += call?.function?.name ?? "";
      known.arguments += call?.function?.arguments ?? "";
      this.native.set(index, known);
    }
  }

  finish(truncated) {
    this.done = true;
    const held = this.held;
    this.held = "";
    if (!this.capturing) return { text: held, calls: [] };
    const { text, calls } = extractCalls(held, this.visible, this.tools, truncated);
    this.recovered = calls.length > 0;
    // Some upstreams send both the markup and the structured call; never run it twice.
    const native = new Set([...this.native.values()].map(call => callKey(call.name, call.arguments)));
    const base = Math.max(-1, ...this.native.keys()) + 1;
    return { text, calls: calls.filter(call => !native.has(callKey(call.name, call.arguments))).map((call, i) => ({
      index: base + i, id: `call_${randomUUID().replaceAll("-", "")}`, type: "function",
      function: { name: call.name, arguments: call.arguments },
    })) };
  }
}

function recoverCompletion(body, tools) {
  const choices = body?.choices ?? body?.data?.choices; // Cline wraps the completion in `data`
  if (!Array.isArray(choices)) return false;
  let changed = false;
  for (const choice of choices) {
    const message = choice?.message;
    if (typeof message?.content !== "string") continue;
    const filter = new ChoiceFilter(tools);
    const native = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    filter.addNative(native);
    const shown = filter.feed(message.content);
    const { text, calls } = filter.finish(TRUNCATED.has(choice.finish_reason));
    if (!filter.recovered) continue;
    changed = true;
    message.content = (shown + text).trimEnd() || null;
    message.tool_calls = [...native, ...calls.map(({ index, ...call }) => call)];
    choice.finish_reason = OPENAI_FINISH.TOOL_CALLS;
  }
  return changed;
}

function createEventFilter(tools) {
  const filters = new Map();
  let meta = {};
  const chunk = (index, delta, finish_reason = null) => ({ ...meta, choices: [{ index, delta, finish_reason }] });
  const flushed = (index, text, calls) => [
    ...(text ? [chunk(index, { content: text })] : []),
    ...calls.map(call => chunk(index, { tool_calls: [call] })),
  ];

  return {
    /** Returns the chunks replacing `event`, or null to forward the original bytes. */
    push(event) {
      if (!Array.isArray(event?.choices)) return null;
      const { id, object = "chat.completion.chunk", created, model } = event;
      meta = { id, object, created, model };
      const before = [];
      let changed = false;
      for (const [position, choice] of event.choices.entries()) {
        const index = choice?.index ?? position;
        if (!filters.has(index)) filters.set(index, new ChoiceFilter(tools));
        const filter = filters.get(index);
        const delta = choice?.delta;
        if (!filter.done) {
          if (Array.isArray(delta?.tool_calls)) filter.addNative(delta.tool_calls);
          const content = typeof delta?.content === "string" ? delta.content : "";
          let shown = content && filter.feed(content);
          if (choice?.finish_reason) {
            const { text, calls } = filter.finish(TRUNCATED.has(choice.finish_reason));
            shown += text;
            if (calls.length) {
              before.push(...flushed(index, shown, calls));
              shown = "";
            }
          }
          if (shown !== content) {
            choice.delta = { ...delta, content: shown };
            changed = true;
          }
        }
        if (choice?.finish_reason && filter.recovered && choice.finish_reason !== OPENAI_FINISH.TOOL_CALLS) {
          choice.finish_reason = OPENAI_FINISH.TOOL_CALLS;
          changed = true;
        }
      }
      return changed || before.length ? [...before, event] : null;
    },
    /** Releases anything still held when the stream ends without a finish_reason. */
    end(truncated) {
      const out = [];
      for (const [index, filter] of filters) {
        if (filter.done) continue;
        const { text, calls } = filter.finish(truncated);
        out.push(...flushed(index, text, calls));
        if (filter.recovered) out.push(chunk(index, {}, OPENAI_FINISH.TOOL_CALLS));
      }
      return out;
    },
  };
}

function sseTransform(tools) {
  const events = createEventFilter(tools);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  const frames = chunks => chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("");
  const rewrite = line => {
    if (!line.startsWith("data:")) return line;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") return frames(events.end(false)) + line;
    let event;
    try { event = JSON.parse(payload); } catch { return line; }
    const replaced = events.push(event);
    // The original line's own terminator ends the last frame.
    return replaced ? frames(replaced.slice(0, -1)) + `data: ${JSON.stringify(replaced.at(-1))}` : line;
  };
  return new TransformStream({
    transform(bytes, controller) {
      const lines = (pending + decoder.decode(bytes, { stream: true })).split("\n");
      pending = lines.pop();
      if (lines.length) controller.enqueue(encoder.encode(lines.map(line => `${rewrite(line)}\n`).join("")));
    },
    flush(controller) {
      pending += decoder.decode();
      const last = pending && rewrite(pending);
      const rest = frames(events.end(true));
      const tail = last && rest ? `${last}\n\n${rest}` : last + rest;
      if (tail) controller.enqueue(encoder.encode(tail));
    },
  });
}

function jsonTransform(tools) {
  const chunks = [];
  return new TransformStream({
    transform(bytes) { chunks.push(bytes); },
    flush(controller) {
      const original = Buffer.concat(chunks);
      let output = original;
      try {
        const body = JSON.parse(original.toString("utf8"));
        if (recoverCompletion(body, tools)) output = Buffer.from(JSON.stringify(body));
      } catch { /* The response handler reports invalid JSON. */ }
      controller.enqueue(new Uint8Array(output));
    },
  });
}

/**
 * @param {Response} response - successful upstream response in OpenAI Chat format
 * @param {object} options
 * @param {string} options.provider
 * @param {string} options.model - routed model ID; the upstream ID in `request.model` also counts
 * @param {object} options.request - body sent upstream; its `tools` are the only callable names
 * @param {boolean} options.stream - whether an unlabelled body should be read as SSE
 */
export function recoverDsmlToolCalls(response, { provider, model, request, stream }) {
  // Other model families never emit DSML natively, so for them it can only be quoted text.
  if (![model, request?.model].some(id => /deepseek/i.test(id ?? ""))) return response;
  // Cookie-backed web executors parse DSML themselves and deliberately reject unbound calls.
  if (!response?.body || PROVIDERS[provider]?.authType === "cookie" || request?.tool_choice === "none") return response;
  const tools = new Map();
  for (const tool of Array.isArray(request?.tools) ? request.tools : []) {
    if (tool?.function?.name) tools.set(tool.function.name, tool.function.parameters?.properties);
  }
  if (!tools.size) return response;
  const sse = stream || (response.headers.get("content-type") || "").includes("text/event-stream");
  return new Response(response.body.pipeThrough(sse ? sseTransform(tools) : jsonTransform(tools)), response);
}
