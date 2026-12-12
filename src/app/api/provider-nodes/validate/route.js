import { NextResponse } from "next/server";
import { assertPublicUrl } from "@/shared/utils/ssrfGuard.js";
import { isLocalRequest } from "@/dashboardGuard";
import { mergeCustomBody } from "open-sse/utils/customBody.js";

// Fetch with timeout wrapper
const fetchWithTimeout = (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(10000) });

// Validate URL format
const isValidUrl = (url) => {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
};

// Parse error details for user-friendly messages
const getErrorMessage = (error) => {
  if (error.cause?.code === "ECONNREFUSED") return "Connection refused - provider node offline or unreachable";
  if (error.cause?.code === "ENOTFOUND") return "DNS lookup failed - invalid domain or network issue";
  if (error.cause?.code === "ETIMEDOUT") return "Connection timeout - provider node too slow";
  if (error.name === "TimeoutError") return "Request timeout (>10s) - provider node not responding";
  if (error.cause?.code === "CERT_HAS_EXPIRED") return "SSL certificate expired";
  if (error.cause?.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE") return "SSL certificate verification failed";
  if (error.cause?.code) return `Network error: ${error.cause.code}`;
  return "Network connection failed - check URL and network connectivity";
};

// Get status-specific error message for /models endpoint
const getModelsErrorMessage = (status) => {
  if (status === 401 || status === 403) return "API key unauthorized";
  if (status === 404) return "/models endpoint not found - enter a model ID to test inference";
  if (status >= 500) return "Server error - try again later";
  return `Unexpected response (${status})`;
};

const getInferenceErrorMessage = (status) => {
  if (status === 401 || status === 403) return "API key unauthorized";
  if (status === 400) return "Invalid model or bad request";
  if (status === 404) return "Inference endpoint not found";
  if (status >= 500) return "Server error - try again later";
  return `Inference request failed (${status})`;
};

// POST /api/provider-nodes/validate - Validate API key against base URL
export async function POST(request) {
  try {
    const body = await request.json();
    const { baseUrl, apiKey, type, apiType, modelId, customBody } = body;

    if (customBody !== undefined && (customBody === null || typeof customBody !== "object" || Array.isArray(customBody))) {
      return NextResponse.json({ error: "Custom body must be a JSON object" }, { status: 400 });
    }

    if (!baseUrl || !apiKey) {
      return NextResponse.json({ error: "Base URL and API key required" }, { status: 400 });
    }

    // Validate URL format
    if (!isValidUrl(baseUrl)) {
      return NextResponse.json({ error: "Invalid URL format" }, { status: 400 });
    }

    // SSRF guard for remote callers; local host keeps self-hosted nodes (e.g. ollama-local)
    if (!isLocalRequest(request)) {
      try {
        assertPublicUrl(baseUrl);
      } catch {
        return NextResponse.json({ error: "URL not allowed" }, { status: 400 });
      }
    }

    // Custom Embedding Validation - test POST /embeddings directly
    if (type === "custom-embedding") {
      const normalizedBase = baseUrl.trim().replace(/\/$/, "");
      if (!modelId?.trim()) {
        return NextResponse.json({ valid: false, error: "Model ID required for embedding validation" });
      }
      const embedRes = await fetchWithTimeout(`${normalizedBase}/embeddings`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: modelId.trim(), input: "ping" })
      });
      if (embedRes.ok) {
        const data = await embedRes.json().catch(() => null);
        const dims = Array.isArray(data?.data?.[0]?.embedding) ? data.data[0].embedding.length : null;
        return NextResponse.json({ valid: true, method: "embeddings", dimensions: dims });
      }
      if (embedRes.status === 401 || embedRes.status === 403) {
        return NextResponse.json({ valid: false, error: "API key unauthorized" });
      }
      const errBody = await embedRes.text().catch(() => "");
      return NextResponse.json({
        valid: false,
        error: `Embeddings request failed (${embedRes.status})${errBody ? `: ${errBody.slice(0, 200)}` : ""}`,
        method: "embeddings"
      });
    }

    const isAnthropic = type === "anthropic-compatible";
    const isResponses = !isAnthropic && apiType === "responses";
    let normalizedBase = baseUrl.trim().replace(/\/$/, "");
    if (isAnthropic && normalizedBase.endsWith("/messages")) {
      normalizedBase = normalizedBase.slice(0, -"/messages".length);
    }
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      ...(isAnthropic ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } : {}),
    };
    const model = modelId?.trim();
    if (!model) {
      const response = await fetchWithTimeout(`${normalizedBase}/models`, { headers });
      return NextResponse.json(response.ok
        ? { valid: true }
        : { valid: false, error: getModelsErrorMessage(response.status) });
    }

    // An explicit model checks the selected inference protocol and the custom body,
    // even if the upstream also offers a working /models endpoint.
    const method = isAnthropic ? "messages" : isResponses ? "responses" : "chat";
    const path = method === "chat" ? "chat/completions" : method;
    const input = isResponses
      ? { model, input: "ping" }
      : { model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 };
    const response = await fetchWithTimeout(`${normalizedBase}/${path}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(mergeCustomBody(input, customBody)),
    });
    return NextResponse.json(response.ok
      ? { valid: true, method }
      : { valid: false, method, error: getInferenceErrorMessage(response.status) });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    console.error("Error validating provider node:", {
      message: error.message,
      cause: error.cause,
      code: error.cause?.code,
      userMessage: errorMessage
    });
    return NextResponse.json({ 
      valid: false,
      error: errorMessage 
    }, { status: 500 });
  }
}
