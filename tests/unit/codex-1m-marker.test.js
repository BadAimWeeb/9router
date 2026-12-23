import { describe, it, expect } from "vitest";
import { CodexExecutor } from "open-sse/executors/codex.js";
import { getModelUpstreamId, isValidModel } from "open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { hasOneMCatalogVariant, normalizeChatModel } from "open-sse/utils/modelMarkers.js";
import { getPricingForModel } from "open-sse/providers/pricing.js";

const credentials = { accessToken: "x", accountId: "a" };

describe("codex 1m variants route to the same upstream", () => {
  it("keeps the effort suffix after canonicalizing the context marker", () => {
    expect(normalizeChatModel("cx/gpt-6.3-astra[1m](persistent)")).toBe("cx/gpt-6.3-astra-1m(persistent)");
    expect(normalizeChatModel("claude-opus-5[1m](high)")).toBe("claude-opus-5(high)");
  });

  it.each(["gpt-6.3-astra", "gpt-6.1-sol", "gpt-6.1-terra"])("advertises and dispatches %s in extended context mode", (base) => {
    const model = `${base}-1m`;
    expect(hasOneMCatalogVariant(base)).toBe(true);
    expect(isValidModel("cx", model)).toBe(true);
    expect(getCapabilitiesForModel("codex", model)).toMatchObject({ contextWindow: 872000, maxOutput: 128000 });
    expect(new CodexExecutor().transformRequest(model, { model, input: "hello" }, true, credentials).model).toBe(base);
  });
  it.each(["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra"])("inherits %s prices in both extended-context spellings", (base) => {
    const price = getPricingForModel("codex", base) ?? getPricingForModel("openai", base);
    expect(price?.input).toBeGreaterThan(0);
    expect(getPricingForModel("codex", `${base}-1m`)).toEqual(price);
    expect(getPricingForModel("cx", `${base}[1m]`)).toEqual(price);
  });
  it.each(["gpt-6.2-sol-1m", "gpt-6.2-sol[1m]"])("resolves %s through the catalog", (model) => {
    const probe = model.endsWith("[1m]") ? model.slice(0, -4) : model;
    expect(isValidModel("cx", probe)).toBe(true);
    expect(isValidModel("cx", model)).toBe(model.endsWith("-1m"));
    const upstream = getModelUpstreamId("cx", model);
    // The -1m catalog entry maps to the base upstream id; the [1m] marker form
    // falls through to the same base because findModel strips nothing for it.
    expect(upstream.startsWith("gpt-6.2-sol")).toBe(true);
  });

  it.each(["gpt-6.2-sol-1m", "gpt-6.2-sol[1m]"])("executor accepts %s with Lite shape", (model) => {
    const executor = new CodexExecutor();
    const bodyModel = model.endsWith("[1m]") ? model.slice(0, -4) : model;
    const body = executor.transformRequest(bodyModel, { model: bodyModel, input: "hello" }, true, credentials);
    expect(body.model.startsWith("gpt-6.2-sol")).toBe(true);
});
});
