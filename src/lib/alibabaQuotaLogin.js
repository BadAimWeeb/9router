import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { connectAlibabaQuota, getAlibabaConsoleOrigin, supportsAlibabaQuota } from "./alibabaQuota.js";
import { closeBrowserLoginSession, getBrowserLoginSession, startBrowserLoginSession } from "open-sse/services/webLogin.js";

const pending = globalThis._alibabaQuotaLogins ||= new Map();
const TTL_MS = 5 * 60_000;
const MAX_BODY = 64 * 1024;

export function getAlibabaQuotaLoginStatus(id) {
  return pending.get(id)?.status ?? "idle";
}

export async function startManagedAlibabaQuotaLogin(connection, profile, provision) {
  const current = pending.get(connection.id);
  if (current?.status === "pending" || current?.status === "verifying") {
    throw Object.assign(new Error("A sign-in is already in progress. Cancel it before trying again."), { status: 409 });
  }
  const url = await beginAlibabaQuotaLogin(connection, provision);
  const attempt = pending.get(connection.id);
  if (!attempt) return { status: "idle", viewer: null };
  try {
    const browser = await startBrowserLoginSession(profile, url, (status, error) => {
      if (pending.get(connection.id) !== attempt || attempt.status !== "pending") return;
      attempt.status = "failed";
      attempt.error = error?.startsWith("No Chrome/Chromium executable found") ? error
        : status === "error" ? "Could not open the embedded browser. Check the server’s browser setup and try again."
          : "The sign-in browser closed before authorization finished.";
      attempt.closeCallback();
    });
    if (pending.get(connection.id) !== attempt) {
      closeBrowserLoginSession(browser.id);
      return { status: "idle", viewer: null };
    }
    attempt.browserId = browser.id;
    return getManagedAlibabaQuotaLogin(connection.id);
  } catch (error) {
    if (pending.get(connection.id) === attempt) cancelAlibabaQuotaLogin(connection.id);
    throw error;
  }
}

export function getManagedAlibabaQuotaLogin(id) {
  const attempt = pending.get(id);
  if (!attempt) return { status: "idle", viewer: null };
  if (attempt.browserId && (attempt.status === "pending" || attempt.status === "verifying")) {
    const browser = getBrowserLoginSession(attempt.browserId);
    if (browser?.status !== "running" && attempt.status === "pending") {
      cancelAlibabaQuotaLogin(id);
      return { status: "failed", viewer: null, error: browser?.error || "The sign-in browser closed before authorization finished." };
    }
    return { status: attempt.status, viewer: browser?.viewer || null };
  }
  return { status: attempt.status, viewer: null, ...(attempt.error ? { error: attempt.error } : {}), ...(attempt.added ? { added: true, connected: attempt.connected } : {}) };
}

export function cancelAlibabaQuotaLogin(id) {
  const attempt = pending.get(id);
  if (!attempt) return;
  pending.delete(id);
  attempt.stop();
  if (attempt.browserId) closeBrowserLoginSession(attempt.browserId);
}

async function readCredentials(request, url, includeKey) {
  const token = url.searchParams.get("access_token") ?? url.searchParams.get("accessToken");
  const apiKey = includeKey ? url.searchParams.get("api_key") ?? url.searchParams.get("apiKey") : null;
  if ((token && (!includeKey || apiKey)) || request.method === "GET") return { token, apiKey };
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Callback payload too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  const type = request.headers["content-type"] || "";
  let read;
  if (type.includes("application/x-www-form-urlencoded")) {
    const fields = new URLSearchParams(text);
    read = (key) => fields.get(key);
  } else if (type.includes("multipart/form-data")) {
    const form = await new Response(text, { headers: { "Content-Type": type } }).formData();
    read = (key) => form.get(key);
  } else {
    const body = JSON.parse(text);
    read = (key) => body?.[key] ?? body?.data?.[key];
  }
  return {
    token: token ?? read("access_token") ?? read("accessToken"),
    apiKey: includeKey ? apiKey ?? read("api_key") ?? read("apiKey") : null,
  };
}

export async function beginAlibabaQuotaLogin(connection, provision) {
  if (!supportsAlibabaQuota(connection)) throw Object.assign(new Error("Alibaba browser sign-in is not available for this region."), { status: 400 });
  const { id, provider } = connection;
  cancelAlibabaQuotaLogin(id);
  if (pending.size >= 16) throw new Error("Too many pending console logins.");
  const origin = getAlibabaConsoleOrigin(provider);
  const state = randomBytes(32).toString("hex");
  const attempt = { status: "pending", closeCallback: () => server.close(), stop: () => { clearTimeout(timer); server.close(); } };
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    let url;
    try { url = new URL(request.url, "http://127.0.0.1"); } catch { return response.writeHead(400).end("Invalid callback URL."); }
    response.setHeader("Vary", "Origin, Access-Control-Request-Private-Network");
    const requestOrigin = request.headers.origin;
    if (requestOrigin && requestOrigin !== origin) return response.writeHead(403).end("Origin not allowed.");
    if (requestOrigin === origin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Access-Control-Allow-Private-Network", "true");
    }
    if (request.method === "OPTIONS") return response.writeHead(204, {
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, OPTIONS", "Access-Control-Allow-Headers": "Content-Type",
    }).end();
    if (!["GET", "POST", "PUT", "PATCH"].includes(request.method)) return response.writeHead(405).end();
    if (url.searchParams.get("state") !== state) return response.writeHead(400).end("Invalid login state.");
    if (pending.get(id) !== attempt || attempt.status !== "pending") return response.writeHead(409).end("Login no longer pending.");
    attempt.status = "verifying";
    const verification = setTimeout(() => {
      attempt.status = "failed";
      attempt.error = "Alibaba quota verification timed out. Try signing in again.";
      response.writeHead(504).end(attempt.error);
      server.close();
      if (attempt.browserId) closeBrowserLoginSession(attempt.browserId);
    }, 20_000);
    let quotaError = "Alibaba did not send a usable console session. Return to 9Router and start the sign-in again.";
    try {
      const { token, apiKey } = await readCredentials(request, url, Boolean(provision));
      if (typeof token !== "string" || !token || token.length > MAX_BODY || /\s/.test(token)) throw new Error("Invalid console token.");
      const isCurrent = () => pending.get(id) === attempt && attempt.status === "verifying";
      if (provision) {
        attempt.connected = await provision(apiKey, token, isCurrent);
        if (!isCurrent()) throw new Error("Model Studio sign-in was canceled.");
        attempt.added = true;
      } else {
        quotaError = "9Router could not save the Alibaba quota session. Check the server data directory and try again.";
        await connectAlibabaQuota(connection, token, isCurrent);
      }
      attempt.status = "connected";
      response.end(provision ? "Model Studio connection added. Return to 9Router." : "Alibaba quota connected. Return to 9Router.");
    } catch (error) {
      if (response.writableEnded) return;
      attempt.status = "failed";
      if (provision) attempt.error = error.code === "ALIBABA_SUBSCRIPTION_KEY" ? error.message
        : "Alibaba did not return a usable Model Studio API key. Retry or add a Studio key manually.";
      else attempt.error = error.quotaLoginMessage || quotaError;
      response.writeHead(400).end(attempt.error);
    } finally {
      clearTimeout(verification);
      server.close();
      if (attempt.browserId) {
        // Let the console receive its callback response before closing the browser.
        if (response.writableFinished) closeBrowserLoginSession(attempt.browserId);
        else response.once("finish", () => closeBrowserLoginSession(attempt.browserId));
      }
    }
  });
  const timer = setTimeout(() => { if (pending.get(id) === attempt) cancelAlibabaQuotaLogin(id); }, TTL_MS);
  timer.unref();
  pending.set(id, attempt);
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    server.unref();
  } catch (error) {
    cancelAlibabaQuotaLogin(id);
    throw error;
  }
  return `${origin}/console-login?notice=127.0.0.1:${server.address().port}?state=${state}${provision ? "&needapikey=true" : ""}`;
}
