import { deepRelayUpstreamId } from "../../config/connectionModelCatalog.js";
import createOpenAIAdapter from "./openai.js";

export default {
  ...createOpenAIAdapter("deeprelay"),
  buildBody(model, { prompt, n, size, response_format }) {
    return { model: deepRelayUpstreamId(model), prompt, n, size, response_format };
  },
};
