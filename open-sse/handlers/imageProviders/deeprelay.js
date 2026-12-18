import { deepRelayUpstreamId } from "../../config/connectionModelCatalog.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import createOpenAIAdapter from "./openai.js";

const config = PROVIDER_MEDIA.deeprelay.imageConfig;
const hasSources = (body) => body.image != null || body.images != null;

function imageUrl(ref) {
  const url = typeof ref === "string" ? ref : ref?.image_url?.url ?? ref?.image_url;
  if (typeof url === "string") {
    if (/^data:image\/(?:jpeg|png|webp);base64,/i.test(url)) return url;
    if (/^https:\/\//i.test(url)) {
      const parsed = URL.parse(url);
      if (parsed && !parsed.username && !parsed.password) return url;
    }
  }
  throw new Error("DeepRelay edits require an HTTPS image URL or a JPEG, PNG, or WebP data URL");
}

export default {
  ...createOpenAIAdapter("deeprelay"),
  buildUrl: (_model, _credentials, body) => hasSources(body) ? config.editsUrl : config.baseUrl,
  buildBody(model, body) {
    const { prompt, n, size, response_format } = body;
    const request = { model: deepRelayUpstreamId(model), prompt, n, size, response_format };
    if (body.mask != null || body.mask_image != null) throw new Error("DeepRelay does not support image masks");
    if (hasSources(body)) {
      const refs = [body.images, body.image].flat().filter(ref => ref != null);
      if (!refs.length) throw new Error("DeepRelay edits require at least one source image");
      request.image = refs.map(imageUrl);
    }
    return request;
  },
};
