import { getModelsByProviderId } from "open-sse/config/providerModels.js";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { ALIBABA_STUDIO_PROVIDER, supportsAlibabaStudioConsole } from "open-sse/config/alibabaStudio.js";
import { resolveAlibabaModels } from "./alibabaModels.js";
import { decryptAlibabaQuotaToken, getAlibabaQuotaSession, removeAlibabaQuotaSession, saveAlibabaQuotaSession } from "./db/repos/alibabaQuotaSessionsRepo.js";

const sessions = globalThis._alibabaQuotaSessions ||= new Map();

export function supportsAlibabaQuota(connection) {
  return ALIBABA_CATALOG_PROVIDERS.includes(connection?.provider)
    && (connection.provider !== ALIBABA_STUDIO_PROVIDER || supportsAlibabaStudioConsole(connection.providerSpecificData));
}

export function getAlibabaConsoleOrigin(provider) {
  return provider === "alicode" ? "https://bailian.console.aliyun.com" : "https://modelstudio.console.alibabacloud.com";
}

function number(value) {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function quota(used, total, time, unit) {
  const timestamp = number(time);
  const date = timestamp > 0 ? new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp) : null;
  return { used, total, unit, resetAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null };
}

function quotaVerificationError(message) {
  return Object.assign(new Error(message), { quotaLoginMessage: message });
}

async function fetchQuota(connection, token) {
  const { provider } = connection;
  const domestic = provider === "alicode";
  const coding = domestic || provider === "alicode-intl";
  const studio = provider === "alims-intl";
  const region = domestic ? "cn-beijing" : "ap-southeast-1";
  const host = domestic ? "bailian-cs.console.aliyun.com" : "bailian-singapore-cs.alibabacloud.com";
  const action = domestic ? "BroadScopeAspnGateway" : "IntlBroadScopeAspnGateway";
  const api = coding ? "zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanInstanceInfoV2"
    : studio ? "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuota"
      : "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage";
  const data = { cornerstoneParam: { protocol: "V2", console: "ONE_CONSOLE", productCode: "p_efm", switchUserType: 3, consoleSite: "BAILIAN_ALIYUN" } };
  if (coding) data.queryCodingPlanInstanceInfoRequest = { commodityCode: domestic ? "sfm_codingplan_public_cn" : "sfm_codingplan_public_intl", onlyLatestOne: true };
  if (studio) {
    const { models } = await resolveAlibabaModels(connection).catch(() => ({ models: getModelsByProviderId(provider) }));
    data.queryFreeTierQuotaRequest = { models: models.map(({ id }) => id) };
  }
  const url = `https://${host}/cli/api.json?${new URLSearchParams({ action, product: "sfm_bailian", api })}`;
  let response;
  try {
    response = await fetch(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      body: new URLSearchParams({ region, params: JSON.stringify({ Api: api, V: "1.0", Data: data }) }),
    });
  } catch (error) {
    throw quotaVerificationError(error.name === "TimeoutError" ? "Alibaba quota verification timed out. Try again."
      : "The 9Router server could not reach the Alibaba quota endpoint. Check server connectivity and try again.");
  }
  if (response.status === 401) return { expired: true };
  if (!response.ok) throw quotaVerificationError(`Alibaba rejected the quota request (HTTP ${response.status}). Check that the signed-in account can view this plan's quota in Alibaba Console.`);
  let outer;
  try {
    outer = (await response.json())?.data;
  } catch {
    throw quotaVerificationError("Alibaba returned a non-JSON quota response. Check whether quota loads in Alibaba Console.");
  }
  const envelope = outer?.DataV2?.data ?? outer;
  if (/NotLogined|ConsoleNeedLogin/i.test(String(outer?.errorCode ?? envelope?.errorCode ?? ""))) return { expired: true };
  const payload = envelope?.data;
  if (outer?.success === false || envelope?.success === false || !payload || typeof payload !== "object") {
    throw quotaVerificationError("Alibaba did not return an authorized quota response. Check whether quota loads for the signed-in account in Alibaba Console.");
  }
  const rows = new Map();
  if (coding) {
    const instances = payload.codingPlanInstanceInfos;
    const info = Array.isArray(instances) ? instances.find((item) => item?.status === "VALID")?.codingPlanQuotaInfo : null;
    for (const [prefix, label] of [["per5Hour", "5-hour quota"], ["perWeek", "Weekly quota"], ["perBillMonth", "Monthly quota"]]) {
      const used = number(info?.[`${prefix}UsedQuota`]);
      const total = number(info?.[`${prefix}TotalQuota`]);
      if (used !== null && total > 0) rows.set(label, quota(used, total, info[`${prefix}QuotaNextRefreshTime`], "requests"));
    }
  } else if (studio) {
    for (const item of Array.isArray(payload.freeTierQuotas) ? payload.freeTierQuotas : []) {
      const total = number(item?.quotaInitTotal);
      const remaining = number(item?.quotaTotal);
      if (item?.quotaStatus === "VALID" && typeof item.model === "string" && total > 0 && remaining !== null && remaining <= total) {
        rows.set(item.model, quota(total - remaining, total, item.quotaValidityPeriod, "tokens"));
      }
    }
  } else {
    for (const [field, value] of Object.entries(payload)) {
      const match = /^per([1-9]\d*)(Hour|Day|Week|Month)Percentage$/.exec(field);
      const used = number(value);
      if (!match || used === null || used > 1) continue;
      const [, count, unit] = match;
      rows.set(`${count}-${unit.toLowerCase()} quota`, quota(used * 100, 100, payload[`per${count}${unit}ResetTime`], "%"));
    }
  }
  const plan = coding ? "Coding Plan" : studio ? "Model Studio free tier" : "Token Plan Personal";
  return rows.size ? { plan, quotas: Object.fromEntries(rows) }
    : { message: studio || coding ? "Alibaba did not report quota for this account." : "Alibaba did not report Personal Token Plan quota for this account. Team seat balances are not supported by this login." };
}

export function getAlibabaQuotaPeerProvider(provider) {
  if (provider === "alitp-intl") return "alims-intl";
  if (provider === "alims-intl") return "alitp-intl";
  return null;
}

export async function reuseAlibabaQuotaSession(connection, source) {
  if (!supportsAlibabaQuota(connection) || !supportsAlibabaQuota(source) || getAlibabaQuotaPeerProvider(connection.provider) !== source.provider) {
    throw Object.assign(new Error("Select a connection from the other Alibaba provider."), { status: 400 });
  }
  const sealed = await getAlibabaQuotaSession(source);
  if (!sealed) throw Object.assign(new Error("That connection does not have a saved Alibaba sign-in."), { status: 409 });
  const token = await decryptAlibabaQuotaToken(source, sealed);
  const result = await fetchQuota(connection, token);
  if (result.expired) {
    throw Object.assign(new Error("Alibaba rejected the saved sign-in. Reconnect the account or sign in directly."), { status: 422 });
  }
  const saved = await saveAlibabaQuotaSession(connection, token, undefined, { id: source.id, provider: source.provider, sealed });
  cacheAlibabaQuota(connection.id, { sealed: saved, result, expiresAt: Date.now() + 60_000 });
}

export async function hasAlibabaQuotaSession(connection) {
  return supportsAlibabaQuota(connection) && Boolean(await getAlibabaQuotaSession(connection));
}

export async function disconnectAlibabaQuota(connectionId) {
  sessions.delete(connectionId);
  await removeAlibabaQuotaSession(connectionId);
}

export async function connectAlibabaQuota(connection, token, isCurrent) {
  if (!supportsAlibabaQuota(connection)) throw Object.assign(new Error("Alibaba quota tracking is not available for this region."), { status: 400 });
  const result = await fetchQuota(connection, token);
  if (result.expired) throw quotaVerificationError("Alibaba rejected the console session during quota verification. Sign in again with the account that owns the plan.");
  const sealed = await saveAlibabaQuotaSession(connection, token, isCurrent);
  cacheAlibabaQuota(connection.id, { sealed, result, expiresAt: Date.now() + 60_000 });
}

function cacheAlibabaQuota(id, entry) {
  if (!sessions.has(id) && sessions.size >= 128) sessions.delete(sessions.keys().next().value);
  sessions.set(id, entry);
}

export async function getAlibabaQuota(connection, { force = false } = {}) {
  if (!supportsAlibabaQuota(connection)) return { message: "Alibaba quota tracking is not available for this region." };
  const sealed = await getAlibabaQuotaSession(connection);
  if (!sealed) return { message: "Connect an Alibaba account from Edit Connection to enable quota tracking." };
  let entry = sessions.get(connection.id);
  if (entry?.sealed !== sealed) {
    entry = { sealed };
    cacheAlibabaQuota(connection.id, entry);
  }
  if (entry.pending) return entry.pending;
  if (!force && entry.expiresAt > Date.now()) return entry.result;
  entry.pending = (async () => {
    try {
      let token;
      try {
        token = await decryptAlibabaQuotaToken(connection, sealed);
      } catch {
        await removeAlibabaQuotaSession(connection.id, sealed);
        if (sessions.get(connection.id) === entry) sessions.delete(connection.id);
        return { message: "The saved Alibaba console session could not be opened. Reconnect the account." };
      }
      const result = await fetchQuota(connection, token);
      if (result.expired) {
        await removeAlibabaQuotaSession(connection.id, sealed);
        if (sessions.get(connection.id) === entry) sessions.delete(connection.id);
        return { message: "The Alibaba console session expired. Reconnect the account to read quota." };
      }
      entry.result = result;
    } catch {
      entry.result = { message: "Alibaba quota is unavailable. Check the console or reconnect the account." };
    } finally {
      entry.expiresAt = Date.now() + 60_000;
      entry.pending = null;
    }
    return entry.result;
  })();
  return entry.pending;
}
