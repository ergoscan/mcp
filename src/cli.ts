#!/usr/bin/env node
/** `npx ergoscan-mcp`: the ErgoScan MCP server on stdin/stdout. */

import { McpServer, serveStdio } from "./server.js";
import { TOOLS } from "./tools/index.js";
import { VERSION } from "./version.js";

const arg = process.argv[2];
if (arg === "--version" || arg === "-v") {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
if (arg === "--help" || arg === "-h") {
  process.stdout.write(
    [
      `ergoscan-mcp ${VERSION} — MCP server for the Ergo blockchain (ErgoScan).`,
      "",
      "Speaks the Model Context Protocol on stdin/stdout; start it from an MCP client, e.g.",
      "  claude mcp add ergoscan -- npx -y ergoscan-mcp",
      "",
      "Environment:",
      "  ERGOSCAN_API        API base URL (default https://api.ergoscan.me)",
      "  ERGOSCAN_MCP_DEBUG  log each tool call to stderr",
      "",
      `Tools: ${TOOLS.map((t) => t.name).join(", ")}`,
      "",
    ].join("\n"),
  );
  process.exit(0);
}

const server = new McpServer({ baseUrl: process.env.ERGOSCAN_API || undefined });
serveStdio(server).then(() => process.exit(0));
