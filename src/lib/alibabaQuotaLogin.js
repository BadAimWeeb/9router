import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { connectAlibabaQuota, getAlibabaConsoleOrigin } from "./alibabaQuota.js";
import { closeBrowserLoginSession, getBrowserLoginSession, startBrowserLoginSession } from "open-sse/services/webLogin.js";

const pending = globalThis._alibabaQuotaLogins ||= new Map();
const TTL_MS = 5 * 60_000;
const MAX_BODY = 64 * 1024;

export function getAlibabaQuotaLoginStatus(id) {
  return pending.get(id)?.status ?? "idle";
}

export async function startManagedAlibabaQuotaLogin(connection, profile) {
  const current = pending.get(connection.id);
  if (current?.status === "pending" || current?.status === "verifying") {
    throw Object.assign(new Error("A sign-in is already in progress. Cancel it before trying again."), { status: 409 });
  }
  const url = await beginAlibabaQuotaLogin(connection);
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
  return { status: attempt.status, viewer: null, ...(attempt.error ? { error: attempt.error } : {}) };
}

export function cancelAlibabaQuotaLogin(id) {
  const attempt = pending.get(id);
  if (!attempt) return;
  pending.delete(id);
  attempt.stop();
  if (attempt.browserId) closeBrowserLoginSession(attempt.browserId);
}

async function readToken(request, url) {
  const queryToken = url.searchParams.get("access_token") ?? url.searchParams.get("accessToken");
  if (queryToken) return queryToken;
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Callback payload too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  const type = request.headers["content-type"] || "";
  if (type.includes("application/x-www-form-urlencoded")) {
    const fields = new URLSearchParams(text);
    return fields.get("access_token") ?? fields.get("accessToken");
  }
  if (type.includes("multipart/form-data")) {
    const form = await new Response(text, { headers: { "Content-Type": type } }).formData();
    return form.get("access_token") ?? form.get("accessToken");
  }
  const body = JSON.parse(text);
  return body?.access_token ?? body?.accessToken ?? body?.data?.access_token ?? body?.data?.accessToken;
}

export async function beginAlibabaQuotaLogin(connection) {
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
    try {
      const token = await readToken(request, url);
      if (typeof token !== "string" || !token || token.length > MAX_BODY || /\s/.test(token)) throw new Error("Invalid console token.");
      await connectAlibabaQuota(connection, token, () => pending.get(id) === attempt && attempt.status === "verifying");
      attempt.status = "connected";
      response.end("Alibaba quota connected. Return to 9Router.");
    } catch {
      if (response.writableEnded) return;
      attempt.status = "failed";
      response.writeHead(400).end("Could not connect Alibaba quota. Return to 9Router and try again.");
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
  return `${origin}/console-login?notice=127.0.0.1:${server.address().port}?state=${state}`;
}
