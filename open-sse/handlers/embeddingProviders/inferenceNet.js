import createOpenAIEmbeddingAdapter from "./openai.js";
import { getModelType } from "../../config/providerModels.js";

const token = value => Number.isSafeInteger(value) && value >= 0;
const tokens = value => Array.isArray(value) && value.length > 0 && value.every(token);

function imageMessage(message) {
  if (message?.role !== "user" || !Array.isArray(message.content) || message.content.length !== 1) return false;
  const part = message.content[0];
  const url = part?.image_url?.url;
  if (part?.type !== "image_url" || typeof url !== "string") return false;
  // Only the provider fetches remote images and checks DNS, redirects and size.
  return (/^https:\/\//i.test(url) && URL.canParse(url)) ||
    /^data:image\/(png|jpeg|gif|webp);base64,[a-z\d+/]+={0,2}$/i.test(url);
}

function validInput(input) {
  if (typeof input === "string") return input.length > 0;
  if (!Array.isArray(input) || !input.length) return false;
  return input.every(value => typeof value === "string") || tokens(input) || input.every(tokens) ||
    (input.length <= 50 && input.every(imageMessage));
}

export default {
  ...createOpenAIEmbeddingAdapter("inference-net"),
  validate(model, { input, encoding_format, dimensions, user, stream }) {
    const fields = {};
    if (typeof model !== "string" || !model.trim() || getModelType("inference-net", model) === "llm") {
      fields.model = "Use an Inference.net embedding model";
    }
    if (!validInput(input)) fields.input = "Expected text, token IDs, batches of either, or up to 50 image messages";
    if (encoding_format !== undefined && !["float", "base64"].includes(encoding_format)) fields.encoding_format = "Use float or base64";
    if (dimensions !== undefined && (!Number.isSafeInteger(dimensions) || dimensions <= 0)) fields.dimensions = "Expected a positive integer";
    if (user !== undefined && typeof user !== "string") fields.user = "Expected a string";
    if (stream) fields.stream = "Embeddings do not stream";
    return Object.keys(fields).length ? fields : null;
  },
  buildBody(model, { input, encoding_format, dimensions, user }) {
    return { model, input, encoding_format, dimensions, user };
  },
};
