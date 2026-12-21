import { getSettings, updateSettings } from "@/lib/db/index.js";
import { NANO_GPT_PROVIDER_DISCOVERY_URL, isNanoGptUpstreamProvider } from "open-sse/config/nanogpt.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";

const MODEL_ID = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*(?::[a-z0-9][a-z0-9._-]*)*$/i;
const DISCOVERY_ERROR = "Could not load upstream providers from NanoGPT.";

function getModel(request) {
  const model = new URL(request.url).searchParams.get("model");
  return model && model.length <= 256 && MODEL_ID.test(model) ? model : null;
}

function invalidModel() {
  return Response.json({ error: "Enter a valid NanoGPT model ID." }, { status: 400 });
}

async function discoverProviders(model) {
  const response = await proxyAwareFetch(`${NANO_GPT_PROVIDER_DISCOVERY_URL}/${encodeURIComponent(model)}/providers`, {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`NanoGPT returned ${response.status}`);
  const data = await response.json();
  if (data?.supportsProviderSelection === false) return [];
  if (data?.supportsProviderSelection !== true || !Array.isArray(data.providers)) {
    throw new Error("Invalid NanoGPT provider list.");
  }
  const providers = new Map();
  for (const row of data.providers) {
    if (row?.available === true && isNanoGptUpstreamProvider(row.provider)) {
      providers.set(row.provider, typeof row.displayName === "string" && row.displayName || row.provider);
    }
  }
  return [...providers].map(([slug, name]) => ({ slug, name }));
}

export async function GET(request) {
  const model = getModel(request);
  if (!model) return invalidModel();

  const defaults = (await getSettings()).nanoGptPaygProviderDefaults || {};
  const slug = Object.hasOwn(defaults, model) ? defaults[model] : null;
  try {
    return Response.json({ slug, providers: await discoverProviders(model) });
  } catch {
    return Response.json({ slug, providers: [], warning: `${DISCOVERY_ERROR} You can still select Automatic.` });
  }
}

export async function PUT(request) {
  const model = getModel(request);
  if (!model) return invalidModel();
  const slug = (await request.json().catch(() => null))?.slug;
  if (slug !== null) {
    try {
      if (!isNanoGptUpstreamProvider(slug) || !(await discoverProviders(model)).some((provider) => provider.slug === slug)) {
        return Response.json({ error: "Select an available NanoGPT upstream provider or Automatic." }, { status: 400 });
      }
    } catch {
      return Response.json({ error: DISCOVERY_ERROR }, { status: 503 });
    }
  }

  await updateSettings((settings) => {
    const defaults = { ...settings.nanoGptPaygProviderDefaults };
    if (slug === null) delete defaults[model];
    else defaults[model] = slug;
    return { nanoGptPaygProviderDefaults: defaults };
  });
  return Response.json({ slug });
}
