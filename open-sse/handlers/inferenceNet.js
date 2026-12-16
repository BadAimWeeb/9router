import { createErrorResult } from "../utils/error.js";

export function inferenceNetHeaders(response) {
  const headers = { "Access-Control-Allow-Origin": "*" };
  const exposed = [];
  for (const name of ["x-inference-id", "x-request-id", "retry-after"]) {
    const value = response.headers.get(name);
    if (!value) continue;
    headers[name] = value;
    exposed.push(name);
  }
  if (exposed.length) headers["Access-Control-Expose-Headers"] = exposed.join(", ");
  return headers;
}

// Keep provider error types, validation fields and request IDs available to clients.
export async function inferenceNetError(response) {
  const { status } = response;
  const headers = inferenceNetHeaders(response);
  const data = await response.json().catch(() => null);
  if (typeof data?.error?.message !== "string") {
    return createErrorResult(status, `Inference.net request failed (${status})`, null, headers);
  }
  return { success: false, status, error: data.error.message, response: Response.json(data, { status, headers }) };
}
