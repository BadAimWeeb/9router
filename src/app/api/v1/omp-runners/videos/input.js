import { asyncError } from "@/sse/services/asyncProvider.js";
import { assertPublicUrl } from "@/shared/utils/ssrfGuard.js";
import { PROVIDER_MEDIA } from "open-sse/providers/index.js";
import { listUcVideoModels } from "open-sse/executors/uc-web.js";

const ZEN = "opencode-zen";
const VIDEO_OPTIONS = ["duration", "aspect_ratio", "resolution"];
const OPENROUTER_OPTIONS = [...VIDEO_OPTIONS, "size", "quality", "seed", "generate_audio", "creativity", "upscale_factor"];
const OPTIONS = {
  openrouter: OPENROUTER_OPTIONS,
  "zen-openrouter": OPENROUTER_OPTIONS,
  xai: [...VIDEO_OPTIONS, "generate_audio"],
  "zen-xai": [...VIDEO_OPTIONS, "generate_audio"],
  "zen-google": VIDEO_OPTIONS,
  deeprelay: ["duration", "size"],
  "nanogpt-payg": [...VIDEO_OPTIONS, "size", "seed", "generate_audio", "negative_prompt"],
  pollinations: [...VIDEO_OPTIONS, "size", "seed", "generate_audio", "width", "height"],
  vertex: [...VIDEO_OPTIONS, "seed", "generate_audio", "negative_prompt", "n"],
  "grok-web": ["duration", "aspect_ratio", "size"],
  "muse-web": ["duration", "aspect_ratio", "size"],
  "uc-web": ["duration", "resolution"],
  "veoaifree-web": ["aspect_ratio", "size"],
};
const REFERENCE_TYPES = new Set(["image_url", "video_url", "audio_url"]);
const MEDIA_DATA = /^data:(image\/(?!svg\+xml;)[\w.+-]+|video\/[\w.+-]+|audio\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/;
const INLINE_IMAGE = "data:image/";
const INVALID_REFERENCES = "The selected video model does not support these input references.";
const UC_RESOLUTIONS = new Map(listUcVideoModels().map(({ id, resolutions }) => [id, resolutions]));

export function supportsOmpVideoModel(provider, model) {
  const config = PROVIDER_MEDIA[provider]?.videoConfig;
  return typeof model === "string" && !!model.trim() && !!config &&
    (provider !== ZEN || Object.hasOwn(config.families, model));
}

const invalid = (message) => asyncError(400, message);

function positiveInteger(value) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function referenceUrl(ref, frame = false) {
  const type = ref?.type;
  if (!REFERENCE_TYPES.has(type) || (frame && type !== "image_url")) return null;
  const location = ref[type];
  const url = location?.url;
  if (typeof url !== "string" || /[\s\\\x00-\x1f\x7f]/.test(url) || Object.keys(location).length !== 1 ||
    Object.keys(ref).some((field) => field !== "type" && field !== type && !(frame && field === "frame_type"))) return null;
  if (url.startsWith("data:")) {
    const match = MEDIA_DATA.exec(url);
    if (!match || !match[1].startsWith(type.slice(0, -4) + "/")) return null;
    const data = match[2];
    return data.endsWith("=") ? (data.length % 4 === 0 ? url : null) : (data.length % 4 !== 1 ? url : null);
  }
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || !/[.:]/.test(parsed.hostname.replace(/\.$/, ""))) return null;
    assertPublicUrl(url);
    return url;
  } catch {
    return null;
  }
}

function mapOptions(body, profile, model, payload) {
  const options = Object.hasOwn(OPTIONS, profile) ? OPTIONS[profile] : [];
  for (const [field, value] of Object.entries(body)) {
    if (value == null || ["model", "prompt", "frame_images", "input_references"].includes(field)) continue;
    const option = field === "seconds" ? "duration" : field;
    if (!options.includes(option)) return invalid(`${field} is not supported by the selected video model.`);
    let mapped = value;
    if (option === "duration" || ["n", "width", "height"].includes(option)) {
      mapped = positiveInteger(value);
      if (mapped === null) return invalid(`Invalid ${field}.`);
    } else if (option === "generate_audio") {
      if (typeof value !== "boolean") return invalid(`Invalid ${field}.`);
    } else if (option === "seed") {
      if (!Number.isSafeInteger(value)) return invalid(`Invalid ${field}.`);
    } else if (option === "creativity" || option === "upscale_factor") {
      if (!Number.isFinite(value)) return invalid(`Invalid ${field}.`);
    } else if (typeof value !== "string" || !value.trim()) {
      return invalid(`Invalid ${field}.`);
    }
    if (option === "duration" && payload.duration !== undefined && mapped !== payload.duration) {
      return invalid("duration and seconds must match when both are supplied.");
    }
    payload[profile === "nanogpt-payg" && option === "generate_audio" ? "generateAudio" : option] = mapped;
  }

  if (["grok-web", "muse-web", "veoaifree-web"].includes(profile)) {
    const aspect = payload.aspect_ratio;
    let size = payload.size;
    if (profile === "veoaifree-web" && size) {
      const named = { portrait: "9:16", square: "1:1", landscape: "16:9" };
      size = Object.hasOwn(named, size) ? named[size] : size;
    }
    if (aspect && size && aspect !== size) return invalid("aspect_ratio and size specify different values.");
    const ratio = aspect ?? size;
    if (ratio && (!/^[1-9]\d?:[1-9]\d?$/.test(ratio) ||
      (profile === "veoaifree-web" && !["16:9", "9:16", "1:1"].includes(ratio)))) {
      return invalid("The selected video model requires a supported aspect ratio for size.");
    }
    if (ratio) payload.size = ratio;
    delete payload.aspect_ratio;
  } else if (profile === "pollinations" && payload.size) {
    const size = /^(\d+)x(\d+)$/i.exec(payload.size);
    const width = size && positiveInteger(size[1]);
    const height = size && positiveInteger(size[2]);
    if (!width || !height || (payload.width !== undefined && payload.width !== width) ||
      (payload.height !== undefined && payload.height !== height)) return invalid("Invalid or conflicting video size.");
    payload.width = width;
    payload.height = height;
    delete payload.size;
  }
  if (profile === "uc-web" && payload.resolution && !UC_RESOLUTIONS.get(model)?.includes(payload.resolution)) {
    return invalid("The selected UC video model does not support this resolution.");
  }
  return null;
}

function mapReferences(body, profile, payload) {
  const frames = body.frame_images ?? [];
  const references = body.input_references ?? [];
  if (!Array.isArray(frames) || !Array.isArray(references)) return invalid("Invalid video references.");
  if (!frames.length && !references.length) return null;

  const frameUrls = new Map();
  for (const frame of frames) {
    const url = referenceUrl(frame, true);
    const type = frame?.frame_type;
    if (!url || !["first_frame", "last_frame"].includes(type) || frameUrls.has(type)) {
      return invalid("Invalid or duplicate video frame.");
    }
    frameUrls.set(type, url);
  }
  const passthrough = profile === "openrouter" || profile === "zen-openrouter";
  const media = { image_url: [], video_url: [], audio_url: [] };
  for (const ref of references) {
    const url = referenceUrl(ref);
    if (!url) return invalid("Invalid video input reference.");
    if (!passthrough) media[ref.type].push(url);
  }
  const { image_url: images, video_url: videos, audio_url: audio } = media;
  const first = frameUrls.get("first_frame");
  const last = frameUrls.get("last_frame");
  const image = first ?? images[0];
  const imageOnly = !videos.length && !audio.length;
  const oneImage = imageOnly && Number(Boolean(first)) + images.length <= 1;

  if (passthrough) {
    if (frames.length) payload.frame_images = frames;
    if (references.length) payload.input_references = references;
  } else if (profile === "nanogpt-payg" && !last && audio.length <= 1) {
    if (first) payload[first.startsWith("data:") ? "imageDataUrl" : "imageUrl"] = first;
    if (images.length) payload.referenceImages = images;
    if (videos.length) payload.referenceVideos = videos;
    if (audio.length) payload[audio[0].startsWith("data:") ? "audioDataUrl" : "audioUrl"] = audio[0];
  } else if (profile === "deeprelay" && oneImage && image) {
    payload.input_reference = image;
    if (last) payload.last_frame = last;
  } else if ((profile === "zen-xai" || profile === "zen-google") && oneImage && !last) {
    payload.image = image;
  } else if (profile === "xai" && imageOnly && !last && !(first && images.length)) {
    if (/^http:/i.test(first ?? "") || images.some((url) => /^http:/i.test(url))) {
      return invalid("xAI video requires HTTPS or inline image references.");
    }
    if (first) payload.image = { url: first };
    if (images.length) payload.reference_images = images.map((url) => ({ url }));
  } else if (profile === "pollinations" && !last) {
    if ([first, ...images, ...videos, ...audio].some((url) => url && (url.startsWith("data:") || url.includes("|")))) {
      return invalid("Pollinations video requires public HTTP(S) references without a | separator.");
    }
    if (first) payload.image = first;
    if (images.length) payload.reference_images = images;
    if (videos.length) payload.reference_videos = videos;
    if (audio.length) payload.reference_audios = audio;
  } else if ((profile === "vertex" || profile === "uc-web") && oneImage && !last && image?.startsWith(INLINE_IMAGE)) {
    // Do not read caller-chosen GCS objects or send URLs to the browser executor's local fetch.
    payload.image = image;
  } else if (profile === "muse-web" && imageOnly && !last) {
    const refs = first ? [first, ...images] : images;
    if (refs.length > 8 || refs.some((url) => !url.startsWith(INLINE_IMAGE))) {
      return invalid("Muse video requires at most eight inline image references.");
    }
    payload.images = refs;
  } else {
    return invalid(INVALID_REFERENCES);
  }
  return null;
}

export function toGeneration(body, provider, model) {
  if (typeof body.prompt !== "string" || !body.prompt.trim()) return invalid("A video prompt is required.");
  const profile = provider === ZEN ? `zen-${PROVIDER_MEDIA[provider].videoConfig.families[model]}` : provider;
  const payload = { model: `${provider}/${model}`, prompt: body.prompt };
  return mapOptions(body, profile, model, payload) ?? mapReferences(body, profile, payload) ?? payload;
}
