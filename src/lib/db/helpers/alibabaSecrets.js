import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../../dataDir.js";

// Keep the existing key file so saved console sign-ins remain readable.
const keyPath = path.join(DATA_DIR, "alibaba-quota.key");
let keyPromise;

async function loadKey() {
  try {
    return await readFile(keyPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(DATA_DIR, { recursive: true });
  const staging = await mkdtemp(path.join(DATA_DIR, ".alibaba-quota-"));
  try {
    const file = path.join(staging, "key");
    const key = randomBytes(32);
    await writeFile(file, key, { mode: 0o600 });
    try {
      // Publish the complete key without replacing one created by another worker.
      await link(file, keyPath);
      return key;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return await readFile(keyPath);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function getKey() {
  return keyPromise ??= loadKey().catch((error) => {
    keyPromise = undefined;
    throw error;
  });
}

export async function sealAlibabaSecret(value, associatedData) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await getKey(), iv);
  cipher.setAAD(Buffer.from(associatedData));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

export async function openAlibabaSecret(sealed, associatedData) {
  const encrypted = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", await getKey(), encrypted.subarray(0, 12));
  decipher.setAAD(Buffer.from(associatedData));
  decipher.setAuthTag(encrypted.subarray(12, 28));
  return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString("utf8");
}
