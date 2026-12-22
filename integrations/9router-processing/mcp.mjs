#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createFiles, text } from "./files.mjs";
import { gatewayBase, gatewayTools, validateInput } from "./gateway.mjs";
import { videoTools } from "./video.mjs";

try {
  const files = await createFiles();
  const baseUrl = gatewayBase(process.env.NINEROUTER_BASE_URL || "http://127.0.0.1:20128");
  const apiKey = process.env.NINEROUTER_API_KEY;
  const tools = new Map([...gatewayTools, ...videoTools].map(tool => [tool.name, tool]));
  const server = new Server({ name: "9router-processing", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...tools.values()].map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  }));
  let active = 0;
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const tool = tools.get(params.name);
    if (!tool) return { isError: true, content: [text("Unknown 9Router processing tool.")] };
    if (active >= 2) return { isError: true, content: [text("Two processing calls are already running; wait for one to finish.")] };
    active++;
    try {
      const args = params.arguments ?? {};
      if (videoTools.includes(tool)) validateInput(tool.inputSchema, args);
      return { content: await tool.run(args, { baseUrl, apiKey, files, signal }) };
    } catch (error) {
      let message = error?.message ?? "Processing failed.";
      if (apiKey) message = message.replaceAll(apiKey, "[redacted]");
      return { isError: true, content: [text(message.slice(0, 1024))] };
    } finally { active--; }
  });
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(`9Router processing: ${error?.message ?? "Could not start MCP server."}`);
  process.exitCode = 1;
}
