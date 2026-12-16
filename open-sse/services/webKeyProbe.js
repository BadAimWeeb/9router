// A balance of zero is still a valid key. Never issue a search or scrape to test it.
export async function probeWebKey(config, key, request = fetch) {
  const headers = config.authHeader === "x-api-key" ? { "X-API-Key": key } : { Authorization: `Bearer ${key}` };
  const response = await request(config.validateUrl, {
    method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  if (response.ok) return { valid: true, error: null };
  const error = [401, 403].includes(response.status) ? "Invalid API key" : `Key check returned HTTP ${response.status}`;
  return { valid: false, error };
}
