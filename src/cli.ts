#!/usr/bin/env node
/** `npx ergoscan-mcp`: the ErgoScan MCP server on stdin/stdout. */

import { serveHttp } from "./http.js";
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
      "  ergoscan-mcp --http [host:]port   serve MCP Streamable HTTP instead (default host 127.0.0.1)",
      "",
      "Environment:",
      "  ERGOSCAN_API                 API base URL (default https://api.ergoscan.me)",
      "  ERGOSCAN_PUBLIC_API          base URL for links in results (default: ERGOSCAN_API)",
      "  ERGOSCAN_MCP_FORWARD_CLIENT  with --http: pass the client address to the API (X-Forwarded-For)",
      "  ERGOSCAN_MCP_API_PER_MIN_SESSION  with --http: API calls a minute per session (chat) (default: no cap)",
      "  ERGOSCAN_MCP_API_PER_MIN     with --http: API calls a minute per client address (default: no cap)",
      "  ERGOSCAN_MCP_API_PER_MIN_TOTAL  with --http: API calls a minute for the whole server",
      "  ERGOSCAN_MCP_API_GAP_MS      with --http: ms between two API calls of one chat (default 500; 1000 without a session)",
      "  ERGOSCAN_MCP_API_CONCURRENCY with --http: API calls at once for the whole server (default: no cap)",
      "  ERGOSCAN_MCP_REPORTS         with --http: 1 = take report_problem reports as 'report' log lines",
      "  ERGOSCAN_MCP_API_CALL_PER_MIN with --http: api_call runs a minute per client address (default 60)",
      "  ERGOSCAN_MCP_ALLOWED_HOSTS   with --http on loopback: public host names a proxy forwards (default mcp.ergoscan.me)",
      "  ERGOSCAN_MCP_OPENAI_CHALLENGE_FILE  with --http: file with ChatGPT's domain-check token (served at /.well-known/openai-apps-challenge)",
      "  ERGOSCAN_MCP_DEBUG           log each tool call to stderr",
      "",
      `Tools: ${TOOLS.map((t) => t.name).join(", ")}`,
      "",
    ].join("\n"),
  );
  process.exit(0);
}

/** ERGOSCAN_MCP_API_GAP_MS: one gap for chats and sessionless calls (0 when the server reads its own API). */
function gapOptions(value: string | undefined): { sessionIntervalMs?: number; minIntervalMs?: number } {
  if (value === undefined || value.trim() === "" || !/^\d+$/.test(value.trim())) return {};
  const ms = Math.min(Number(value), 10_000);
  return { sessionIntervalMs: ms, minIntervalMs: ms };
}

const baseUrl = process.env.ERGOSCAN_API || undefined;
const publicUrl = process.env.ERGOSCAN_PUBLIC_API || undefined;

if (arg === "--http") {
  const spec = process.argv[3] ?? "8080";
  const m = /^(?:(.+):)?(\d{1,5})$/.exec(spec);
  if (!m) {
    process.stderr.write(`ergoscan-mcp: --http needs [host:]port, got ${spec}\n`);
    process.exit(2);
  }
  const host = m[1] ?? "127.0.0.1";
  const port = Number(m[2]);
  serveHttp({
    host,
    port,
    baseUrl,
    publicUrl,
    forwardClient: process.env.ERGOSCAN_MCP_FORWARD_CLIENT === "1",
    apiPerMinutePerSession: Number(process.env.ERGOSCAN_MCP_API_PER_MIN_SESSION) || undefined,
    apiPerMinutePerClient: Number(process.env.ERGOSCAN_MCP_API_PER_MIN) || undefined,
    apiPerMinuteTotal: Number(process.env.ERGOSCAN_MCP_API_PER_MIN_TOTAL) || undefined,
    ...gapOptions(process.env.ERGOSCAN_MCP_API_GAP_MS),
    apiConcurrency: Number(process.env.ERGOSCAN_MCP_API_CONCURRENCY) || undefined,
    acceptReports: process.env.ERGOSCAN_MCP_REPORTS === "1",
    apiCallPerMinute: Number(process.env.ERGOSCAN_MCP_API_CALL_PER_MIN) || undefined,
    allowedHosts: process.env.ERGOSCAN_MCP_ALLOWED_HOSTS ? process.env.ERGOSCAN_MCP_ALLOWED_HOSTS.split(",") : undefined,
    openaiChallengeFile: process.env.ERGOSCAN_MCP_OPENAI_CHALLENGE_FILE || undefined,
    userAgent: `ergoscan-mcp-http/${VERSION} (+https://github.com/ergoscan/mcp)`,
  }).then(
    (http) => {
      process.stderr.write(`ergoscan-mcp ${VERSION}: MCP over HTTP on http://${host}:${port}/ (also /mcp)\n`);
      const stop = () => http.close(() => process.exit(0));
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
    },
    (error: unknown) => {
      process.stderr.write(`ergoscan-mcp: cannot listen on ${host}:${port}: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
} else {
  const server = new McpServer({ baseUrl, publicUrl });
  serveStdio(server).then(() => process.exit(0));
}
