import { describe, expect, it } from "vitest";
import { buildModelGroups } from "@/shared/utils/selectableModels.js";
import { FILTERS } from "@/app/api/providers/suggested-models/filters.js";

const providerAlias = "ollama-local";
const connection = { provider: providerAlias, isActive: true };
const model = (id, type, name = id) => ({ providerAlias, id, type, name });

function pickModels(kindFilter, options = {}) {
  return buildModelGroups({ connections: [connection], kindFilter, ...options })[providerAlias]?.models ?? [];
}

describe("typed custom model selection", () => {
  it.each(["systemone", "tts", "image", "embedding", "stt", "imageToText"])(
    "keeps the registration matching %s when another kind uses the same ID",
    (kind) => {
      const models = pickModels(kind, {
        customModels: [model("custom", "llm", "Custom Chat"), model("custom", kind, "Custom Typed")],
      });

      expect(models.filter((item) => item.id === "custom")).toEqual([
        { id: "custom", name: "Custom Typed", kind, value: `${providerAlias}/custom`, isCustom: true },
      ]);
    },
  );

  it("keeps typed registrations when an untyped catalog model or alias shares the ID", () => {
    const models = pickModels("systemone", {
      liveModels: { [providerAlias]: [{ id: "shared", name: "Catalog Chat" }] },
      modelAliases: { aliased: `${providerAlias}/aliased` },
      customModels: [model("shared", "systemone"), model("aliased", "systemone"), model("disabled", "systemone")],
      disabledModels: { [providerAlias]: ["disabled"] },
    });

    expect(models.map((item) => item.id)).toEqual(["shared", "aliased"]);
  });

  it("preserves catalog and alias precedence in the chat picker", () => {
    const models = pickModels(null, {
      liveModels: { [providerAlias]: [{ id: "shared", name: "Catalog Chat" }] },
      modelAliases: { aliased: `${providerAlias}/aliased` },
      customModels: [model("shared", "systemone"), model("aliased", "systemone"), model("vision", "imageToText")],
    });

    expect(models.map((item) => item.name)).toEqual(["Catalog Chat", "aliased", "vision"]);
  });
});

describe("OpenCode Go chat and dedicated models", () => {
  const decisions = ["jev-1.14", "gemini-decision-1", "gpt-6-luna-decision"];
  const embeddings = ["text-embedding-3-small", "qwen3-embedding-8b", "gemini-embedding-2"];
  const nonChat = [...decisions, ...embeddings];

  it("filters typed upstream hints and untyped registry matches without hiding new chat models", () => {
    const hints = FILTERS["opencode-go"]([
      ...nonChat.map((id) => ({ id })),
      { id: "new-decision", type: "decision" },
      { id: "new-embedding", type: "embedding" },
      { id: "new-chat", type: "chat" },
      { id: "legacy-chat" },
    ]);
    expect(hints.map((m) => m.id)).toEqual(["new-chat", "legacy-chat"]);
  });

  it("keeps stale chat registrations and aliases from overriding the dedicated pickers", () => {
    const ids = (kindFilter) => buildModelGroups({
      connections: [{ provider: "opencode-go", isActive: true }],
      kindFilter,
      customModels: nonChat.filter((id) => id !== "gemini-decision-1").map((id) => ({ providerAlias: "ocg", id, type: "llm" })),
      modelAliases: { decision: "ocg/gemini-decision-1", embedding: "ocg/text-embedding-3-small", chat: "ocg/custom-chat" },
    })["opencode-go"].models.map((m) => m.id);

    for (const kind of [null, "llm"]) {
      const chat = ids(kind);
      expect(chat).toContain("custom-chat");
      expect(chat.filter((id) => nonChat.includes(id))).toEqual([]);
    }
    expect(ids("systemone")).toEqual(expect.arrayContaining(decisions));
    expect(ids("embedding")).toEqual(expect.arrayContaining(embeddings));
  });
});

describe("OpenCode Zen paid media discoverability", () => {
  const connections = [{ provider: "opencode-zen", isActive: true }, { provider: "opencode-go", isActive: true }];
  it.each([
    ["tts", "sonic-3", "/v1/audio/speech"],
    ["stt", "whisper-large-v3", "/v1/audio/transcriptions"],
    ["video", "grok-imagine-video-1.5", "/v1/videos/generations"],
    ["embedding", "text-embedding-3-large", "/v1/embeddings"],
    ["systemone", "gpt-6-luna-decision", "/v1/systemone"],
  ])("keeps %s in its own picker and publishes its request endpoint", async (kindFilter, id, endpoint) => {
    const { GET } = await import("@/app/api/v1/models/info/route.js");
    const model = `ocz/${id}`;
    const groups = buildModelGroups({ connections, kindFilter });
    expect(groups["opencode-zen"].models.map(m => m.value)).toContain(model);
    if (["tts", "stt", "video"].includes(kindFilter)) expect(groups["opencode-go"]).toBeUndefined();
    const chat = buildModelGroups({ connections, customModels: [{ providerAlias: "ocz", id, type: "llm" }] });
    expect(chat["opencode-zen"].models.map(m => m.value)).not.toContain(model);
    const response = await GET(new Request(`http://localhost/v1/models/info?id=${model}`));
    expect(await response.json()).toMatchObject({ kind: kindFilter, endpoint });
  });
});
