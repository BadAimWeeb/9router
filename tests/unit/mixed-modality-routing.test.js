import { describe, expect, it, vi } from "vitest";
import { conversationHasImages, hasEnabledTools, requiresVisionWithTools } from "../../open-sse/services/mixedModality.js";
import { detectRequiredCapabilities, handleComboChat } from "../../open-sse/services/combo.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";

const image = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
const tools = [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }];

function mixedBody(toolChoice = "auto") {
  return {
    messages: [
      { role: "user", content: [image] },
      { role: "assistant", content: "Earlier image" },
      { role: "user", content: "What else can you do?" },
    ],
    tools,
    tool_choice: toolChoice,
    stream: true,
  };
}

describe("mixed image and tool detection", () => {
  it("does not require the combined route for image-only or text-plus-tools", () => {
    expect(detectRequiredCapabilities({ messages: [{ role: "user", content: [image] }] }).has("visionWithTools")).toBe(false);
    expect(detectRequiredCapabilities({ messages: [{ role: "user", content: "text" }], tools }).has("visionWithTools")).toBe(false);
  });

  it("does not treat tool_choice none or historical tool turns as enabled tools", () => {
    expect(hasEnabledTools({ ...mixedBody(), tool_choice: "none" })).toBe(false);
    expect(hasEnabledTools(mixedBody())).toBe(true);
    expect(hasEnabledTools({ messages: [
      { role: "assistant", tool_calls: [{ function: { name: "lookup" } }] },
      { role: "tool", content: "result" },
    ] })).toBe(false);
    expect(requiresVisionWithTools({ ...mixedBody(), tools: undefined })).toBe(false);
  });

  it("honors native Anthropic and Gemini tool-disable settings", () => {
    expect(hasEnabledTools({ ...mixedBody(), tool_choice: { type: "none" } })).toBe(false);
    expect(hasEnabledTools({ ...mixedBody(), toolConfig: { functionCallingConfig: { mode: "NONE" } } })).toBe(false);
    expect(hasEnabledTools({ ...mixedBody(), tool_config: { function_calling_config: { mode: "NONE" } } })).toBe(false);
  });

  it("counts Responses additional_tools and ignores malformed attachment metadata", () => {
    expect(hasEnabledTools({ input: [{ type: "additional_tools", tools }] })).toBe(true);
    expect(requiresVisionWithTools({ input: [
      { type: "additional_tools", tools },
      { role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,x" }] },
    ] })).toBe(true);
    expect(() => requiresVisionWithTools({
      messages: [{ role: "user", content: "text", attachments: [{ contentType: 42, mediaType: null }] }],
      tools,
    })).not.toThrow();
  });

  it.each([undefined, "auto", "required", { type: "function", function: { name: "lookup" } }])(
    "detects an earlier image with enabled tool choice %j", (toolChoice) => {
      const body = mixedBody(toolChoice);
      expect(conversationHasImages(body)).toBe(true);
      expect(requiresVisionWithTools(body)).toBe(true);
      expect(detectRequiredCapabilities(body).has("visionWithTools")).toBe(true);
    }
  );

  it.each([
    { input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,x" }] }] },
    { contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "x" } }] }] },
    { messages: [{ role: "user", images: ["aW1hZ2U="] }] },
    { messages: [{ role: "user", experimental_attachments: [{ contentType: "image/png", url: "https://example.invalid/image" }] }] },
  ])("detects image replay in alternate request formats", (request) => {
    expect(requiresVisionWithTools({ ...request, tools })).toBe(true);
  });

  it("keeps the override generic and scoped to the configured model", () => {
    const incompatible = getCapabilitiesForModel("custom-provider", "custom-model", {
      capabilities: { visionWithTools: false },
    });
    expect(incompatible.visionWithTools).toBe(false);
    expect(getCapabilitiesForModel("custom-provider", "custom-model").visionWithTools).toBe(true);
    expect(getCapabilitiesForModel("another-provider", "custom-model").visionWithTools).toBe(true);
  });
});

describe("mixed modality routing", () => {
  it("selects a compatible combo member without removing images or tools", async () => {
    const body = mixedBody();
    const handleSingleModel = vi.fn(async () => Response.json({ choices: [{ message: { content: "ok" } }] }));
    const response = await handleComboChat({
      body,
      models: ["custom/incompatible", "custom/compatible"],
      routeCapabilities: new Map([
        ["custom/incompatible", { ...getCapabilitiesForModel("custom", "incompatible"), visionWithTools: false }],
        ["custom/compatible", getCapabilitiesForModel("custom", "compatible")],
      ]),
      handleSingleModel,
      log: { info: vi.fn(), warn: vi.fn() },
      comboName: "mixed-route-test",
      comboStrategy: "fallback",
    });
    expect(response.status).toBe(200);
    expect(handleSingleModel).toHaveBeenCalledTimes(1);
    expect(handleSingleModel).toHaveBeenCalledWith(body, "custom/compatible");
    expect(handleSingleModel.mock.calls[0][0].messages[0].content[0]).toEqual(image);
    expect(handleSingleModel.mock.calls[0][0].tools).toBe(tools);
  });

  it("does not let an incompatible member mask an eligible member's upstream failure", async () => {
    const handleSingleModel = vi.fn(async () => Response.json({ error: { message: "temporarily unavailable" } }, { status: 503 }));
    const response = await handleComboChat({
      body: mixedBody(),
      models: ["custom/incompatible", "custom/compatible"],
      routeCapabilities: new Map([
        ["custom/incompatible", { visionWithTools: false }],
        ["custom/compatible", { visionWithTools: true }],
      ]),
      handleSingleModel,
      log: { info: vi.fn(), warn: vi.fn() },
      comboName: "mixed-failure-test",
      comboStrategy: "fallback",
    });
    expect(response.status).toBe(503);
    expect(handleSingleModel).toHaveBeenCalledOnce();
    expect(handleSingleModel).toHaveBeenCalledWith(expect.anything(), "custom/compatible");
  });

  it("returns a local 400 before dispatch when every combo member is incompatible", async () => {
    const handleSingleModel = vi.fn();
    const response = await handleComboChat({
      body: mixedBody(),
      models: ["custom/incompatible-a", "custom/incompatible-b"],
      routeCapabilities: new Map([
        ["custom/incompatible-a", { visionWithTools: false }],
        ["custom/incompatible-b", { visionWithTools: false }],
      ]),
      handleSingleModel,
      log: { info: vi.fn(), warn: vi.fn() },
      comboName: "all-incompatible-test",
      comboStrategy: "fallback",
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain("No configured member");
    expect(handleSingleModel).not.toHaveBeenCalled();
  });

  it("returns an actionable pre-stream 400 for an explicitly pinned incompatible route", async () => {
    const result = await handleChatCore({
      body: { ...mixedBody(), model: "custom/incompatible" },
      modelInfo: { provider: "custom", model: "incompatible" },
      routeCapabilities: { visionWithTools: false },
      credentials: { apiKey: "not-used" },
      clientRawRequest: { headers: {}, body: {} },
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(result.response.status).toBe(400);
    expect(result.response.headers.get("content-type")).toContain("application/json");
    const error = (await result.response.json()).error;
    expect(error.message).toContain("Disable tools");
    expect(error.message).toContain("switch to a route");
  });
});
