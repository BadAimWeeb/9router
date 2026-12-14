import { DefaultExecutor } from "./default.js";
import { FORMATS } from "../translator/formats.js";

function deploymentName(model, data) {
  return (data?.deploymentMode === "pool" && model) || data?.deployment || model || process.env.AZURE_DEPLOYMENT || "gpt-4";
}

export class AzureExecutor extends DefaultExecutor {
  constructor() {
    super("azure");
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    if (credentials?.runtimeTransport?.format === FORMATS.OPENAI_RESPONSES) return credentials.runtimeTransport.baseUrl;
    const azureEndpoint = credentials?.providerSpecificData?.azureEndpoint
      || process.env.AZURE_ENDPOINT
      || "https://api.openai.com";

    const apiVersion = credentials?.providerSpecificData?.apiVersion
      || process.env.AZURE_API_VERSION
      || "2024-10-01-preview";

    const deployment = deploymentName(model, credentials?.providerSpecificData);

    const endpoint = azureEndpoint.replace(/\/$/, "");
    return `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${apiVersion}`;
  }

  buildHeaders(credentials, stream = true) {
    const headers = {
      "Content-Type": "application/json",
      ...this.config.headers
    };

    const apiKey = credentials?.apiKey
      || credentials?.accessToken
      || process.env.OPENAI_API_KEY;

    if (apiKey) {
      headers["api-key"] = apiKey;
    }

    const organization = credentials?.providerSpecificData?.organization
      || process.env.AZURE_ORGANIZATION;

    if (organization) {
      headers["OpenAI-Organization"] = organization;
    }

    if (stream) {
      headers["Accept"] = "text/event-stream";
    }

    return headers;
  }

  transformRequest(model, body, stream, credentials) {
    if (credentials?.runtimeTransport?.format === FORMATS.OPENAI_RESPONSES) {
      return { ...body, model: deploymentName(model, credentials.providerSpecificData) };
    }
    return body;
  }
}
