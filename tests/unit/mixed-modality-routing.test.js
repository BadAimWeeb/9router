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

  it.each([undefined, "auto", "required", { type: "function", function: { name: "lookup" } }])(
    "detects an earlier image with enabled tool choice %j", (toolChoice) => {
      const body = mixedBody(toolChoice);
      expect(conversationHasImages(body)).toBe(true);
      expect(requiresVisionWithTools(body)).toBe(true);
      expect(detectRequiredCapabilities(body).has("visionWithTools")).toBe(true);
    }
  );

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
