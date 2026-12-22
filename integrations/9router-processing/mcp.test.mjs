import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const prefix = "/gateway/v1";
const fixtureKey = "fixture-mcp-key";
const respond = (res, data, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));

async function fixture(t, handler) {
  const dir = await mkdtemp(join(tmpdir(), "9router-processing-"));
  const calls = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const call = { url: req.url, method: req.method, headers: req.headers, bytes: Buffer.concat(chunks) };
      if (req.headers["content-type"] === "application/json") call.body = JSON.parse(call.bytes);
      calls.push(call);
      await handler(call, res);
    } catch {
      respond(res, { error: "fixture failed" }, 500);
    }
  });
  const client = new Client({ name: "processing-test", version: "1" });
  t.after(async () => {
    await client.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const manifest = join(dir, "files.json");
  await Promise.all([
    writeFile(manifest, JSON.stringify({ source_audio: "sample.wav", source_image: "sample.png", source_doc: "sample.pdf" })),
    writeFile(join(dir, "sample.wav"), "test-audio"), writeFile(join(dir, "sample.png"), "test-image"),
    writeFile(join(dir, "sample.pdf"), "test-document"),
  ]);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("./mcp.mjs", import.meta.url))],
    env: { NINEROUTER_BASE_URL: `http://127.0.0.1:${server.address().port}/gateway/`, NINEROUTER_API_KEY: fixtureKey,
      NINEROUTER_PROCESSING_FILES: manifest, NINEROUTER_PROCESSING_OUTPUT_DIR: join(dir, "outputs") } }));
  const invoke = (name, args = {}) => client.callTool({ name: `nine_router_${name}`, arguments: args });
  const call = async (name, args) => {
    const response = await invoke(name, args);
    assert.equal(response.isError, undefined, JSON.stringify(response));
    return response.content;
  };
  return { client, invoke, call, calls };
}

const json = blocks => JSON.parse(blocks[0].text);
const checkArtifact = async (blocks, content, mimeType) => {
  const { path, file_id, mimeType: type } = json(blocks);
  assert.match(file_id, /^output-/);
  assert.equal(type, mimeType);
  assert.equal(await readFile(path, "utf8"), content);
  return file_id;
};

test("discovers processing models and submits structured requests only to the configured gateway", async t => {
  const { client, call, invoke, calls } = await fixture(t, ({ url }, res) => {
    if (url === `${prefix}/models/web`) return respond(res, { data: [{ id: "local/search", kind: "webSearch", name: "Search" }] });
    if (url === `${prefix}/audio/voices?provider=edge-tts&lang=en-US`) return respond(res, { data: [{ id: "voice" }] });
    respond(res, { ok: true });
  });
  const { tools } = await client.listTools();
  const names = tools.map(tool => tool.name);
  assert.ok(names.some(name => name.endsWith("video_metadata")));
  assert.ok(names.some(name => name.endsWith("video_read_segment")));
  assert.deepEqual(json(await call("list_models", { kind: "web" })), [{ id: "local/search", kind: "webSearch", name: "Search" }]);
  assert.deepEqual(json(await call("list_voices", { provider: "edge-tts", language: "en-US" })), { data: [{ id: "voice" }] });
  const state = { description: "mail" };
  const questions = { spam: { type: "noul", criteria: { true: "Spam", false: "Not spam" } } };
  const scenarios = [
    ["search", "/search", { model: "local/search", query: "a question", max_results: 3 }],
    ["fetch", "/web/fetch", { model: "local/fetch", url: "https://example.net/article" }],
    ["decision", "/systemone", { model: "provider/decision", state, questions }],
    ["embed", "/embeddings", { model: "provider/embed", input: ["abc"] }],
    ["rerank", "/rerank", { model: "provider/rerank", query: "q", documents: ["a", "b"], top_n: 1 }],
  ];
  for (const [name, path, body] of scenarios) {
    assert.deepEqual(json(await call(name, body)), { ok: true });
    const request = calls.at(-1);
    assert.equal(request.url, prefix + path);
    assert.equal(request.method, "POST");
    assert.deepEqual(request.body, body);
    assert.equal(request.headers.authorization, `Bearer ${fixtureKey}`);
  }
  const invalid = await invoke("list_models", { kind: "../../key" });
  assert.equal(invalid.isError, true);
  assert.equal(calls.length, scenarios.length + 2);
});

test("routes registered media, reuses generated artifacts, and polls without resubmitting jobs", async t => {
  const { call, invoke, calls } = await fixture(t, ({ url }, res) => {
    const binary = (mime, bytes) => res.writeHead(200, { "content-type": mime }).end(bytes);
    if (url === `${prefix}/audio/speech`) return binary("audio/wav", "generated-audio");
    if (url === `${prefix}/audio/transcriptions`) return respond(res, { request_id: "stt_123" }, 202);
    if (url === `${prefix}/audio/transcriptions/stt_123`) return respond(res, { text: "Read aloud" });
    if (url.startsWith(`${prefix}/images/`)) return binary("image/png", "generated-image");
    if (url === `${prefix}/parse`) return respond(res, { text: "Parsed document" });
    if (url === `${prefix}/videos/video_9r_fixture/content?index=1`) return binary("video/mp4", "generated-video");
    if (url === `${prefix}/videos/generations`) {
      res.setHeader("x-9router-connection-id", "account-1");
      return respond(res, { request_id: "video_9r_fixture", status: "pending" }, 202);
    }
    if (url === `${prefix}/videos/video_9r_fixture`) return respond(res, { status: "completed", video: { url: "https://external.invalid/video.mp4" } });
    respond(res, {}, 404);
  });
  const listed = json(await call("list_files"));
  assert.deepEqual(listed.map(file => file.id), ["source_audio", "source_image", "source_doc"]);
  assert.ok(listed.every(file => !file.path));
  const speech = await call("speak", { model: "test/speech", input: "Read aloud" });
  await checkArtifact(speech, "generated-audio", "audio/wav");
  assert.deepEqual(speech[1], { type: "audio", mimeType: "audio/wav", data: Buffer.from("generated-audio").toString("base64") });
  await call("transcribe", { model: "test/stt", file_id: "source_audio" });
  assert.match(calls.at(-1).bytes.toString(), /name="file"; filename="sample\.wav"[\s\S]*test-audio/);
  assert.deepEqual(json(await call("transcription_status", { request_id: "stt_123" })), { text: "Read aloud" });
  const image = await call("generate_image", { model: "test/image", prompt: "a sailboat" });
  const generated = await checkArtifact(image, "generated-image", "image/png");
  assert.equal(Buffer.from(image[1].data, "base64").toString(), "generated-image");
  await call("edit_image", { model: "test/image", prompt: "make it blue", file_ids: [generated] });
  assert.match(calls.at(-1).bytes.toString(), /name="image"; filename="output-\d+\.png"[\s\S]*generated-image/);
  assert.deepEqual(json(await call("parse_document", { model: "test/parse", file_id: "source_doc" })), { text: "Parsed document" });
  assert.match(calls.at(-1).bytes.toString(), /name="file"; filename="sample\.pdf"[\s\S]*test-document/);
  const job = json(await call("generate_video", { model: "test/video", prompt: "boat sails", image_file_id: "source_image" }));
  assert.deepEqual(calls.at(-1).body, { model: "test/video", prompt: "boat sails", image: `data:image/png;base64,${Buffer.from("test-image").toString("base64")}` });
  const { request_id, connection_id } = job;
  assert.equal(connection_id, "account-1");
  const status = json(await call("video_status", { request_id, connection_id }));
  assert.equal(status.video.url, "https://external.invalid/video.mp4");
  assert.equal(calls.at(-1).headers["x-connection-id"], "account-1");
  await checkArtifact(await call("download_video", { request_id, connection_id, index: 1 }), "generated-video", "video/mp4");
  assert.equal(calls.filter(request => request.url === `${prefix}/videos/generations`).length, 1);
  const count = calls.length;
  assert.equal((await invoke("transcribe", { model: "test/stt", file_id: "/etc/passwd" })).isError, true);
  assert.equal((await invoke("download_video", { request_id: "../key" })).isError, true);
  assert.equal(calls.length, count);
});

test("does not follow redirects, leak upstream error payloads, or retry billed submissions", async t => {
  const { invoke, calls } = await fixture(t, ({ url }, res) => {
    if (url === `${prefix}/videos/generations`) return res.writeHead(307, { location: `${prefix}/redirect-target` }).end();
    return respond(res, { error: `secret ${fixtureKey}` }, 403);
  });
  const redirect = await invoke("generate_video", { model: "test/video", prompt: "boat" });
  assert.equal(redirect.isError, true);
  const forbidden = await invoke("search", { model: "test/search", query: "example" });
  assert.equal(forbidden.isError, true);
  assert.match(forbidden.content[0].text, /HTTP 403/);
  assert.doesNotMatch(forbidden.content[0].text, /secret|fixture-mcp-key/);
  assert.deepEqual(calls.map(call => call.url), [`${prefix}/videos/generations`, `${prefix}/search`]);
});
