import { randomBytes } from "node:crypto";
import { createProviderConnection, deleteProviderConnection } from "@/lib/db/index.js";
import { testAlibabaKey } from "./alibabaKeyTest.js";
import { connectAlibabaQuota } from "./alibabaQuota.js";
import { ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_PROVIDER } from "open-sse/config/alibabaStudio.js";

export async function provisionAlibabaStudio(apiKey, token, isCurrent) {
  if (typeof apiKey === "string" && apiKey.startsWith("sk-sp-")) {
    throw Object.assign(new Error("Alibaba returned a subscription key. Keep it in Token Plan and add a separate Singapore Model Studio pay-as-you-go key with Add API Key."), { code: "ALIBABA_SUBSCRIPTION_KEY" });
  }
  if (typeof apiKey !== "string" || !/^sk-[A-Za-z0-9_-]{8,256}$/.test(apiKey)) {
    throw new Error("Expected a standard Model Studio API key.");
  }
  const providerSpecificData = { region: ALIBABA_STUDIO_DEFAULT_REGION };
  if (!(await testAlibabaKey(ALIBABA_STUDIO_PROVIDER, apiKey, fetch, providerSpecificData)).valid || !isCurrent()) {
    throw new Error("Could not validate the Model Studio key.");
  }
  const connection = await createProviderConnection({
    provider: ALIBABA_STUDIO_PROVIDER, authType: "apikey", name: `Alibaba Studio account ${randomBytes(4).toString("hex")}`,
    apiKey, testStatus: "active", providerSpecificData,
  });
  let connected = false;
  if (isCurrent()) {
    try {
      await connectAlibabaQuota(connection, token, isCurrent);
      connected = true;
    } catch { /* Inference is already validated; quota can be connected separately. */ }
  }
  if (!isCurrent()) {
    await deleteProviderConnection(connection.id);
    throw new Error("Model Studio sign-in was canceled.");
  }
  return connected;
}
