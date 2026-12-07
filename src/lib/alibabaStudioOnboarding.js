import { randomBytes } from "node:crypto";
import { createProviderConnection, deleteProviderConnection } from "@/lib/db/index.js";
import { testAlibabaKey } from "./alibabaKeyTest.js";
import { connectAlibabaQuota } from "./alibabaQuota.js";

export async function provisionAlibabaStudio(apiKey, token, isCurrent) {
  // A subscription key must never be saved as a pay-as-you-go connection.
  if (typeof apiKey !== "string" || !/^sk-(?!sp-)[A-Za-z0-9_-]{8,256}$/.test(apiKey)) {
    throw new Error("Expected a standard Model Studio API key.");
  }
  const provider = "alims-intl";
  if (!(await testAlibabaKey(provider, apiKey, fetch)).valid || !isCurrent()) {
    throw new Error("Could not validate the Model Studio key.");
  }
  const connection = await createProviderConnection({
    provider, authType: "apikey", name: `Alibaba Studio account ${randomBytes(4).toString("hex")}`,
    apiKey, testStatus: "active",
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
