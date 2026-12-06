import { getDefaultModel } from "open-sse/config/providerModels.js";
import { PROVIDERS } from "open-sse/config/providers.js";

export async function testAlibabaKey(provider, apiKey, fetcher) {
  const chatUrl = PROVIDERS[provider].baseUrl;
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
  const signal = AbortSignal.timeout(10_000);
  let response;
  // Coding Plan's public catalogs accept invalid keys. Studio and Token Plan
  // authenticate the catalog request, so their normal test consumes no tokens.
  if (provider === "alims-intl" || provider === "alitp-intl") {
    response = await fetcher(chatUrl.replace(/\/chat\/completions$/, "/models"), { headers, signal, redirect: "error" });
    if (response.ok) {
      const body = await response.json().catch(() => null);
      if (Array.isArray(body?.data ?? body?.output?.models)) return { valid: true, error: null };
      return { valid: false, error: "Alibaba returned an invalid model catalog." };
    }
    if (![404, 405, 501].includes(response.status)) return classifyFailure(response);
    await response.body?.cancel();
  }
  response = await fetcher(chatUrl, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: getDefaultModel(provider), max_tokens: 1, messages: [{ role: "user", content: "ping" }] }),
    signal,
    redirect: "error",
  });
  if (!response.ok) return classifyFailure(response);
  const body = await response.json().catch(() => null);
  return Array.isArray(body?.choices) && body.choices.length > 0
    ? { valid: true, error: null }
    : { valid: false, error: "Alibaba returned an invalid inference response." };
}

async function classifyFailure(response) {
  const { status } = response;
  if (status === 401 || status === 403) {
    await response.body?.cancel();
    return { valid: false, error: `Alibaba rejected the key or its permissions (${status}). Check that the key matches the selected plan and region.` };
  }
  if (status === 429 || status === 402) {
    const data = await response.json().catch(() => null);
    const code = data?.error?.code ?? data?.code;
    if (/^(?:insufficient_quota|quota_exceeded|Throttling\.Quota)$/i.test(code || "")) {
      return { valid: true, warning: "Alibaba accepted the key but reports that its quota is exhausted." };
    }
  } else {
    await response.body?.cancel();
  }
  return { valid: false, error: `Alibaba key check could not confirm access (HTTP ${status}).` };
}
