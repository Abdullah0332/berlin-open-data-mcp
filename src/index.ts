#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

// stdout carries the JSON-RPC stream, so every log line has to go to stderr.
try {
  const server = createServer({ config: loadConfig() });
  await server.connect(new StdioServerTransport());
  console.error("berlin-open-data-mcp is running on stdio");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
