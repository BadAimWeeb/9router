import { afterEach, expect, it, vi } from "vitest";
const saved = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: saved }));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({}), getCustomModels: async () => [] }));
vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials: async () => ({ connectionId: "account", apiKey: "secret" }),
  extractApiKey: () => "client", isValidApiKey: async () => true,
  clearAccountError: async () => {}, markAccountUnavailable: async () => ({ shouldFallback: false }),
}));
vi.mock("../../src/sse/services/model.js", () => ({ getModelInfo: async () => ({ provider: "ollama-local", model: "clef" }) }));
vi.mock("../../src/sse/services/keyAccess.js", () => ({ getKeyAccessContext: async () => ({}), enforceKeyAccessResolved: async () => null }));
vi.mock("../../src/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: async (_, credentials) => credentials }));
import { handleSystemone } from "../../src/sse/handlers/systemone.js";
import { resolveSmartChoice } from "../../src/sse/services/systemoneRouter.js";
import { handleComboChat } from "../../open-sse/services/combo.js";
import { resetStickyComboStore } from "../../open-sse/services/systemoneRouter.js";
afterEach(() => { vi.unstubAllGlobals(); saved.mockClear(); });
it.each([undefined, { input_tokens: 3, output_tokens: 2 }, { prompt_tokens: 4, completion_tokens: 1 }])("records direct decision inference with optional reported usage", async (usage) => {
  vi.stubGlobal("fetch", async () => Response.json({ usage, answers: {} }));
  const response = await handleSystemone(new Request("http://localhost/v1/systemone", { method: "POST", body: JSON.stringify({ model: "ollama-local/clef", state: "s", questions: {} }) }));
  expect(response.status).toBe(200);
  expect(saved).toHaveBeenCalledTimes(1);
  expect(saved.mock.calls[0][0]).toMatchObject({ endpoint: "/v1/systemone", apiKey: "client", connectionId: "account", status: "success", tokens: usage ? { prompt_tokens: usage.input_tokens ?? usage.prompt_tokens, completion_tokens: usage.output_tokens ?? usage.completion_tokens } : {} });
});
it("honors explicit zero counts for billing without rewriting the decision reply", async () => {
  const usage = { input_tokens: 9, output_tokens: 4, prompt_tokens: 0, completion_tokens: 0, cost: 0 };
  vi.stubGlobal("fetch", async () => Response.json({ usage, answers: {} }));
  const response = await handleSystemone(new Request("http://localhost/v1/systemone", {
    method: "POST", body: JSON.stringify({ model: "ollama-local/clef", state: "s", questions: {} }),
  }));
  expect((await response.json()).usage).toEqual(usage);
  expect(saved).toHaveBeenCalledTimes(1);
  expect(saved.mock.calls[0][0].tokens).toEqual({ ...usage, input_tokens: 0, output_tokens: 0 });
});
it("records router usage once with native billing metadata and normalized counts", async () => {
  const usage = { input_tokens: 23, output_tokens: 4, opencode: { billing_source: "allowance" }, cost: 0 };
  vi.stubGlobal("fetch", async () => Response.json({ usage, answers: { route: { choice: "b", confidence: 1 } } }));
  const route = await resolveSmartChoice({ body: { messages: [{ role: "user", content: "route me" }] }, models: ["a", "b"], apiKey: "client" });
  expect(route?.choice).toBe("b");
  expect(saved).toHaveBeenCalledTimes(1);
  expect(saved.mock.calls[0][0].tokens).toEqual({ ...usage, prompt_tokens: 23, completion_tokens: 4 });
});
it("records internal router failure with caller attribution", async () => {
  vi.stubGlobal("fetch", async () => new Response("unavailable", { status: 503 }));
  expect(await resolveSmartChoice({ body: { messages: [{ role: "user", content: "route me" }] }, models: ["a", "b"], apiKey: "client", endpoint: "/v1/chat/completions" })).toBeNull();
  expect(saved.mock.calls[0][0]).toMatchObject({ provider: "ollama-local", model: "clef", connectionId: "account", apiKey: "client", endpoint: "/v1/chat/completions", status: "503", tokens: {} });
});
it("records internal router timeout once even if upstream later settles", async () => {
  vi.stubGlobal("fetch", async () => { await new Promise((resolve) => setTimeout(resolve, 20)); return Response.json({}); });
  expect(await resolveSmartChoice({ body: { messages: [{ role: "user", content: "route me" }] }, models: ["a", "b"], timeoutMs: 1 })).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(saved).toHaveBeenCalledTimes(1);
  expect(saved.mock.calls[0][0].status).toBe("504");
});

it.each([["smart", 0.8], ["custom", 0.9]])("uses routing preferences without bypassing the %s threshold", async (smartPolicy, threshold) => {
  resetStickyComboStore();
  const models = ["fast/model", "deep/model"];
  const body = { messages: [{ role: "user", content: "Refactor the parser" }] };
  const routingInstructions = "Prefer fast for routine requests.";
  const modelHints = { "deep/model": "Use for parser refactors.", "removed/model": "Do not send this." };
  const choices = [{ choice: models[0], confidence: 1 }, { choice: models[1], confidence: threshold - 0.01 }, { choice: models[1], confidence: threshold }];
  const upstream = vi.fn(async () => Response.json({ answers: { route: choices.shift() } }));
  vi.stubGlobal("fetch", upstream);
  const handleSingleModel = vi.fn(async () => Response.json({ choices: [{ message: { content: "done" } }] }));
  const log = { info() {}, debug() {}, warn() {}, error() {} };
  for (let i = 0; i < 3; i++) {
    await handleComboChat({
      body, models, handleSingleModel, log, comboName: `steered-${smartPolicy}`, sessionId: "session",
      comboStrategy: "smart", smartPolicy, confidenceThreshold: smartPolicy === "custom" ? threshold : undefined,
      resolveSmartChoice: (body, models) => resolveSmartChoice({ body, models, routingInstructions, modelHints }),
    });
  }
  expect(handleSingleModel.mock.calls.map(([, model]) => model)).toEqual([models[0], models[0], models[1]]);
  for (const [, request] of upstream.mock.calls) {
    const payload = JSON.parse(request.body);
    expect(payload.state).toContain("Refactor the parser");
    expect(payload.questions.route.instructions).toContain(routingInstructions);
    expect(payload.questions.route.criteria).toEqual({ "fast/model": null, "deep/model": modelHints["deep/model"] });
  }
  expect(handleSingleModel.mock.calls[2][0]).toEqual(body);
});
