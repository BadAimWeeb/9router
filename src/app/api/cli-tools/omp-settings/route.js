"use server";

import { NextResponse } from "next/server";
import { resolveCliApiKey } from "../resolveApiKey.js";
import { parseYAML, stringifyYAML } from "confbox/yaml";
import { cliModelCatalog } from "../modelCatalog.js";
import { configureOmpProviders, removeOmpProviders } from "../../../../../integrations/9router-usage/compaction.js";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

const PROVIDER_ID = "9router";
const getOmpDir = () => path.join(os.homedir(), ".omp", "agent");
const getOmpDbPath = () => path.join(getOmpDir(), "agent.db");
const getOmpModelsYmlPath = () => path.join(getOmpDir(), "models.yml");

const checkOmpInstalled = async () => {
  const isWindows = os.platform() === "win32";
  try {
    const command = isWindows ? "where omp" : "which omp";
    await execAsync(command, { windowsHide: true });
    return true;
  } catch {
    try {
      await fs.access(getOmpDbPath());
      return true;
    } catch {
      try {
        await fs.access(getOmpModelsYmlPath());
        return true;
      } catch {
        return false;
      }
    }
  }
};

const readModelsYml = async () => {
  try {
    return await fs.readFile(getOmpModelsYmlPath(), "utf-8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
};

const has9RouterInYml = (content) => {
  if (!content) return false;
  return !!parseYAML(content)?.providers?.[PROVIDER_ID];
};


export async function GET() {
  try {
    const installed = await checkOmpInstalled();
    if (!installed) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "Oh My Pi is not installed",
      });
    }

    const ymlContent = await readModelsYml();
    const has9Router = has9RouterInYml(ymlContent);

    return NextResponse.json({
      installed: true,
      has9Router,
      configPath: getOmpModelsYmlPath(),
    });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: 500 });
  }
}

export async function POST(request) {
  let rawBody;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: { message: "Invalid JSON body" } }, { status: 400 });
  }

  try {
    const { baseUrl, apiKey } = rawBody || {};
    if (!baseUrl) {
      return NextResponse.json({ error: { message: "baseUrl is required" } }, { status: 400 });
    }

    const resolvedKey = await resolveCliApiKey(apiKey);

    await fs.mkdir(getOmpDir(), { recursive: true });

    const config = parseYAML(await readModelsYml()) || {};
    config.providers ??= {};
    const url = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1";
    configureOmpProviders(config.providers, await cliModelCatalog(resolvedKey), url, resolvedKey);
    await fs.writeFile(getOmpModelsYmlPath(), stringifyYAML(config), { mode: 0o600 });

    // Best-effort update to agent.db if better-sqlite3 or node:sqlite is present
    try {
      let Database;
      try {
        const mod = await import("better-sqlite3");
        Database = mod.default || mod;
      } catch {
        // fallback ignored
      }
      if (Database) {
        const dbPath = getOmpDbPath();
        const db = new Database(dbPath);
        db.prepare("DELETE FROM auth_credentials WHERE provider = ?").run(PROVIDER_ID);
        db.prepare(
          "INSERT INTO auth_credentials (provider, credential_type, data, disabled_cause, identity_key, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)"
        ).run(
          PROVIDER_ID,
          "api_key",
          JSON.stringify({ apiKey: resolvedKey, baseUrl }),
          Math.floor(Date.now() / 1000),
          Math.floor(Date.now() / 1000)
        );
        db.close();
      }
    } catch {
      // Non-critical: models.yml is primary
    }

    return NextResponse.json({
      success: true,
      message: "Oh My Pi settings applied. Restart omp to discover chat, media, embedding, and judge models. Existing model roles were not changed. See Manual Config for optional web search and fetch settings.",
      configPath: getOmpModelsYmlPath(),
    });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    const config = parseYAML(await readModelsYml());
    if (config?.providers?.[PROVIDER_ID]) {
      removeOmpProviders(config.providers);
      if (!Object.keys(config.providers).length) delete config.providers;
      if (Object.keys(config).length) await fs.writeFile(getOmpModelsYmlPath(), stringifyYAML(config), "utf-8");
      else await fs.rm(getOmpModelsYmlPath());
    }

    return NextResponse.json({
      success: true,
      message: "9Router removed from Oh My Pi",
    });
  } catch (err) {
    return NextResponse.json({ error: { message: err.message } }, { status: 500 });
  }
}
