// Per-API-key access control for the /v1/* inference keys.
//
// Restricted keys may call listed combos, models, or all models of a listed
// provider (`provider/*`). Matching uses resolved identities, case-insensitively:
//
//   * a request that routes as a combo (getComboModels — the lookup routing
//     itself uses) is allowed iff that combo's name is listed;
//   * a request that routes to a model is allowed iff its resolved
//     `providerId/model` equals the resolved `providerId/model` of a listed
//     model entry. So `cx/gpt-5`, `codex/gpt-5` and an alias that points there
//     are one target; a raw string that merely looks like a listed entry but
//     routes elsewhere (e.g. `MAIN` when the combo is `Main`, which routes to
//     `openai/MAIN`) is not;
//   * search/fetch (provider IS the model) are allowed iff the resolved
//     provider id is listed, or the request is a listed combo.
//
// An allowed combo grants its members when they are reached THROUGH that combo
// (the check runs once, on the requested target, before combo expansion). It
// does not grant calling a member directly by name — that needs its own entry.
// The check runs before any credential lookup, so a denied request never
// touches a provider account.
//
// The same context enforces per-key limits on ANY key (restricted or not): an
// expired key gets 401, a key over its USD/token limit gets 429. Both carry
// x-should-retry:false so SDK clients do not hammer a hard limit.
import { getApiKeyByKey, getApiKeyPeriodUsage } from "@/lib/db/repos/apiKeysRepo.js";
import { checkModelBudget } from "@/lib/db/repos/quotaUsageRepo.js";
import { hasQuotaRules, isKeyExpired, keyLimitStatus, formatLimitAmount } from "@/shared/utils/keyLimits.js";
import { getKeyModelGroups } from "@/lib/db/repos/keyModelGroupsRepo.js";
import { getCombos } from "@/lib/db/repos/combosRepo.js";
import { getModelInfo, getComboModels } from "./model.js";
import { resolveProviderId } from "@/shared/constants/providers.js";
import {
  KEY_ACCESS_COMBO_OWNER,
  KEY_ACCESS_PROVIDER_AS_MODEL_KINDS,
  keyAccessDeniedMessage,
} from "@/shared/constants/keyAccess.js";
import { errorResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_PROVIDER, formatAlibabaStudioModel } from "open-sse/config/alibabaStudio.js";
import * as log from "../utils/logger.js";

const lower = (s) => String(s).toLowerCase();
const canonicalModel = (provider, model, region) => lower(`${provider}/${provider === ALIBABA_STUDIO_PROVIDER
  ? formatAlibabaStudioModel(region || ALIBABA_STUDIO_DEFAULT_REGION, model) : model}`);

/**
 * Keep credential precedence identical for admission and usage attribution.
 */
export function extractClientApiKey(request) {
  const headers = request?.headers;
  if (!headers?.get) return null;
  const auth = headers.get("Authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  const xApiKey = headers.get("x-api-key");
  if (xApiKey) return xApiKey;
  const googKey = headers.get("x-goog-api-key");
  if (googKey) return googKey;
  try {
    return new URL(request.url).searchParams.get("key") || null;
  } catch {
    return null;
  }
}

// OpenAI-compatible error body that Anthropic SDKs also parse (`type: "error"`).
function keyLimitResponse(status, type, code, message, retryAfterSec) {
  const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "x-should-retry": "false" };
  if (retryAfterSec) headers["retry-after"] = String(retryAfterSec);
  return new Response(JSON.stringify({ type: "error", error: { type, code, message } }), { status, headers });
}

/** 401 when the key is expired, 429 when it is over its limit, else null. */
export async function checkKeyLimits(record, now = new Date()) {
  const name = record.name || record.id;
  if (isKeyExpired(record, now)) {
    log.warn("AUTH", `key-limits: key "${name}" expired at ${record.expiresAt}`);
    return keyLimitResponse(HTTP_STATUS.UNAUTHORIZED, "authentication_error", "key_expired",
      `API key "${name}" expired at ${record.expiresAt}.`);
  }
  // Linked keys select a model-specific tier before checking the base budget.
  if (hasQuotaRules(record) || !record.limit) return null;
  const status = keyLimitStatus(record, await getApiKeyPeriodUsage(record.key, record.limit.reset, now, record.limit.mode), now);
  if (!status.blocked) return null;
  return exhausted(name, status, now);
}

function exhausted(name, status, now) {
  const { type, value, reset } = status.limit;
  const period = reset === "never" ? "total" : reset;
  const used = formatLimitAmount(type, status.used);
  log.warn("AUTH", `key-limits: key "${name}" used ${used} of its ${period} limit ${formatLimitAmount(type, value)}`);
  const tail = status.resetsAt ? ` Resets at ${status.resetsAt}.` : " Raise the limit in the dashboard to continue.";
  const retryAfterSec = status.resetsAt ? Math.max(1, Math.ceil((new Date(status.resetsAt) - now) / 1000)) : null;
  return keyLimitResponse(HTTP_STATUS.RATE_LIMITED, "rate_limit_error", "quota_exceeded",
    `API key "${name}" reached its ${period} limit of ${formatLimitAmount(type, value)} (${used} used).${tail}`, retryAfterSec);
}

export async function enforceModelBudget(record, provider, model, { capsOnly = false } = {}) {
  const now = new Date();
  const choice = await checkModelBudget(record, provider, model, now, capsOnly);
  if (choice.blocked) return exhausted(record.name || record.id, choice.blocked, now);
  return null;
}

/**
 * Access context for the request's key, or null when the request is
 * unrestricted and within limits (no key, unknown key, or an unrestricted key
 * that is neither expired nor over its limit). `denied` is the limit Response
 * every enforce* gate returns first. Keys are only authenticated elsewhere
 * (middleware / requireApiKey); this decides what an identified key may call.
 */
export async function getKeyAccessContext(request) {
  const apiKey = extractClientApiKey(request);
  if (!apiKey) return null;
  const record = await getApiKeyByKey(apiKey);
  if (!record) return null;
  return buildKeyAccessContext(record);
}

export async function buildKeyAccessContext(record) {
  const denied = await checkKeyLimits(record);
  const restricted = !!record.access?.restricted;
  const budget = hasQuotaRules(record) ? record : null;
  if (!restricted && !denied && !budget && !record.limit && record.announce1mVariants !== true) return null;
  return {
    keyId: record.id,
    keyName: record.name || record.id,
    budget,
    meteredKey: budget || record.limit ? record.key : null,
    restricted,
    denied,
    allow: record.access?.allow || [],
    announce1mVariants: record.announce1mVariants === true,
    _sets: null,
  };
}

const groupPrefix = /^@group\//i;
const groupReference = /^@group\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Resolve linked groups once for this access check; group members are never expanded recursively. */
async function expandKeyAccessAllow(allow) {
  const entries = Array.isArray(allow) ? allow : [];
  let groups;
  const expanded = [];
  for (const entry of entries) {
    if (typeof entry !== "string" || !entry) continue;
    if (!groupPrefix.test(entry)) {
      expanded.push(entry);
      continue;
    }
    const match = groupReference.exec(entry);
    if (!match) continue;
    if (!groups) {
      groups = new Map((await getKeyModelGroups())
        .filter((group) => typeof group?.id === "string")
        .map((group) => [lower(group.id), group]));
    }
    const members = groups.get(lower(match[1]))?.allow;
    if (Array.isArray(members)) {
      for (const member of members) {
        if (typeof member === "string" && member && !groupPrefix.test(member)) expanded.push(member);
      }
    }
  }
  return expanded;
}

// Resolve the allow list once per request: combo names, resolved model ids,
// and resolved provider ids (for provider-as-model kinds).
async function getAllowSets(ctx, availableCombos) {
  if (ctx._sets) return ctx._sets;
  const comboNames = new Set((availableCombos ?? await getCombos()).map((c) => lower(c.name)));
  const combos = new Set();
  const models = new Set();
  const providers = new Set();
  const modelProviders = new Set();
  for (const entry of await expandKeyAccessAllow(ctx.allow)) {
    const key = lower(entry);
    if (comboNames.has(key)) {
      combos.add(key);
      continue;
    }
    if (entry.endsWith("/*")) {
      const info = await getModelInfo(entry);
      if (info?.provider && info.model === "*") modelProviders.add(lower(info.provider));
      continue;
    }
    const info = await getModelInfo(entry);
    if (info?.provider && info.model) models.add(canonicalModel(info.provider, info.model, info.region));
    if (!entry.includes("/")) providers.add(lower(resolveProviderId(entry)));
  }
  ctx._sets = { combos, models, providers, modelProviders };
  return ctx._sets;
}

// Quota visibility follows the same groups, aliases, provider wildcards and
// case-insensitive combo names as admission, even when the key is exhausted.
export async function getAllowedQuotaProviders(access) {
  if (!access?.restricted) return null;
  const combos = await getCombos();
  const sets = await getAllowSets({ allow: access.allow }, combos);
  const allowed = sets.providers;
  for (const provider of sets.modelProviders) allowed.add(provider);
  for (const target of sets.models) allowed.add(target.slice(0, target.indexOf("/")));
  for (const combo of combos) {
    if (!sets.combos.has(lower(combo.name))) continue;
    for (const member of combo.models) {
      if (KEY_ACCESS_PROVIDER_AS_MODEL_KINDS.includes(combo.kind)) {
        allowed.add(lower(resolveProviderId(member)));
      } else {
        const info = await getModelInfo(member);
        if (info?.provider) allowed.add(lower(info.provider));
      }
    }
  }
  return allowed;
}

async function isModelStringAllowed(ctx, requested) {
  const sets = await getAllowSets(ctx);
  const info = await getModelInfo(requested);
  // provider null ⇔ an existing combo with no members (routes nowhere).
  if (!info?.provider) return sets.combos.has(lower(requested));
  return sets.modelProviders.has(lower(info.provider)) || sets.models.has(canonicalModel(info.provider, info.model, info.region));
}

export function keyAccessDeniedResponse(ctx, requested) {
  log.warn("AUTH", `key-access: key "${ctx.keyName}" denied "${requested}"`);
  return errorResponse(HTTP_STATUS.FORBIDDEN, keyAccessDeniedMessage(requested));
}

export async function isRestrictedKeyModelAllowed(ctx, requested) {
  if (typeof requested !== "string" || !requested) return false;
  const sets = await getAllowSets(ctx);
  const comboModels = await getComboModels(requested);
  return comboModels ? sets.combos.has(lower(requested)) : isModelStringAllowed(ctx, requested);
}

/**
 * Gate for endpoints whose `model` may be a combo or a model (chat, image, tts).
 * Call with the requested string BEFORE combo expansion.
 * @returns {Promise<Response|null>} a 403 Response, or null when allowed.
 */
export async function enforceKeyAccess(ctx, requested) {
  if (!ctx) return null;
  if (ctx.denied) return ctx.denied;
  if (!ctx.restricted && !ctx.budget) return null;
  if (typeof requested !== "string" || !requested) return keyAccessDeniedResponse(ctx, String(requested ?? ""));
  const combo = await getComboModels(requested);
  if (ctx.restricted) {
    const allowed = combo ? (await getAllowSets(ctx)).combos.has(lower(requested)) : await isModelStringAllowed(ctx, requested);
    if (!allowed) return keyAccessDeniedResponse(ctx, requested);
  }
  // Combo members are metered immediately before each actual dispatch.
  if (!ctx.budget || combo) return null;
  const { provider, model } = await getModelInfo(requested);
  return provider ? enforceModelBudget(ctx.budget, provider, model) : null;
}

/**
 * Gate for endpoints that resolve a single provider/model themselves
 * (embeddings, stt, systemone, video, Gemini-native TTS). A missing model
 * (e.g. a multipart video body we do not parse) is denied for restricted keys:
 * an unverifiable target is not an allowed one.
 */
export async function enforceKeyAccessResolved(ctx, requested, provider, model, { quiet = false } = {}) {
  if (!ctx) return null;
  if (ctx.denied) return ctx.denied;
  if (!ctx.restricted && !ctx.budget) return null;
  const label = requested || (provider ? `${provider}/${model ?? ""}` : "");
  const deny = () => quiet ? errorResponse(HTTP_STATUS.FORBIDDEN, "This API key cannot access the requested model.") : keyAccessDeniedResponse(ctx, label);
  if (!provider || !model) return deny();
  if (ctx.restricted) {
    const sets = await getAllowSets(ctx);
    if (!sets.modelProviders.has(lower(provider)) && !sets.models.has(canonicalModel(provider, model))) return deny();
  }
  return ctx.budget ? enforceModelBudget(ctx.budget, provider, model) : null;
}

/**
 * Gate for search/fetch, where the provider IS the model.
 * @param {string[]|null} comboModels - routing's own combo resolution for `requested`
 */
export async function enforceKeyAccessProvider(ctx, requested, comboModels) {
  if (!ctx) return null;
  if (ctx.denied) return ctx.denied;
  if (!ctx.restricted) return null;
  if (typeof requested !== "string" || !requested) return keyAccessDeniedResponse(ctx, String(requested ?? ""));
  const sets = await getAllowSets(ctx);
  const allowed = comboModels
    ? sets.combos.has(lower(requested))
    : sets.providers.has(lower(resolveProviderId(requested))) || sets.modelProviders.has(lower(resolveProviderId(requested)));
  return allowed ? null : keyAccessDeniedResponse(ctx, requested);
}

/**
 * Capacity-adapter models are appended by the gateway, not chosen by the
 * client. For a restricted key keep only the adapter models the key may call
 * directly; the original targets (already gated) are always kept. Dropping a
 * model just shortens the fallback list, so combo failover is unaffected.
 */
export async function filterAdapterModels(ctx, augmented, original) {
  if (!ctx?.restricted || !Array.isArray(augmented)) return augmented;
  const keep = new Set(original || []);
  const out = [];
  for (const m of augmented) {
    if (keep.has(m) || await isModelStringAllowed(ctx, m)) out.push(m);
    else log.info("AUTH", `key-access: key "${ctx.keyName}" skips adapter model "${m}" (not allowed)`);
  }
  return out;
}

/** /v1/models: a restricted key sees only the combos and models it may call. */
export async function filterModelsListForKey(ctx, list) {
  if (!ctx || !Array.isArray(list)) return list;
  // Hand-built contexts (tests, internal callers) omit `restricted` and keep the
  // historical enforcing behavior; only getKeyAccessContext explicitly marks
  // unrestricted+opted-in keys with restricted: false.
  const enforce = ctx.restricted !== false;
  const sets = enforce ? await getAllowSets(ctx) : null;
  // Keys that opted in see Codex extended-context variants under their `[1m]`
  // marker form; the `-1m` ids are hidden so exactly one variant is listed.
  const announce1m = ctx.announce1mVariants === true;
  const out = [];
  for (const entry of list) {
    if (!entry?.id) continue;
    if (entry.owned_by === KEY_ACCESS_COMBO_OWNER) {
      if (!enforce || sets.combos.has(lower(entry.id))) out.push(entry);
      continue;
    }
    const info = await getModelInfo(entry.id);
    if (!info?.provider) continue;
    if (announce1m && info.provider === "codex" && /[a-z0-9]-1m$/i.test(info.model)) {
      const markerEntry = { ...entry, id: `${entry.id.slice(0, -3)}[1m]` };
      if (enforce) {
        if (sets.modelProviders.has(lower(info.provider)) || sets.models.has(canonicalModel(info.provider, info.model))) {
          out.push({ ...markerEntry, owned_by: entry.owned_by });
        }
      } else {
        out.push(markerEntry);
      }
      continue;
    }
    if (enforce) {
      if (KEY_ACCESS_PROVIDER_AS_MODEL_KINDS.includes(entry.kind)) {
        if (sets.providers.has(lower(info.provider)) || sets.modelProviders.has(lower(info.provider))) out.push(entry);
        continue;
      }
      if (sets.modelProviders.has(lower(info.provider)) || sets.models.has(canonicalModel(info.provider, info.model, info.region))) out.push(entry);
      continue;
    }
    out.push(entry);
  }
  return out;
}
