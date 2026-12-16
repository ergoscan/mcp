/**
 * The same server over MCP Streamable HTTP, for clients that only take a URL (chat apps, hosted agents).
 * Stateless: every POST carries one JSON-RPC message (or a batch, for 2025-03-26 clients) and gets plain
 * JSON back; no sessions, no server-to-client stream (GET answers 405 to event-stream clients).
 *
 * Each client address gets its own Api (own pacing, one call a second), so one busy client does not slow
 * the others. Behind a reverse proxy on loopback the client address is the first X-Forwarded-For entry;
 * with `forwardClient` it is passed on to the API, which then applies its per-address limit to the real
 * client, the same as if it called the API itself.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Api, type ApiOptions } from "./api.js";
import { McpServer, PROTOCOL_VERSIONS } from "./server.js";
import { TOOLS } from "./tools/index.js";
import { VERSION } from "./version.js";

export interface HttpOptions extends ApiOptions {
  host?: string;
  port?: number;
  /** Pass the client's address to the API as X-Forwarded-For (only when the API trusts us, e.g. on loopback). */
  forwardClient?: boolean;
  /** Requests in flight per client address (default 4) and in total (default 32). */
  perClientInFlight?: number;
  totalInFlight?: number;
  /** Largest request body, bytes (default 256 KiB). */
  maxBodyBytes?: number;
  timeLimitMs?: number;
  log?: (line: string) => void;
}

const PATHS = new Set(["/", "/mcp"]);
const CORS: Record<string, string> = {
  // A public, read-only server without credentials: any page may call it. DNS rebinding cannot reach it
  // either, because the proxy in front routes by host name.
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id",
  "access-control-max-age": "86400",
};

/** a.b.x.x / first four groups of IPv6: enough to tell clients apart in a log, not to find them. */
export function maskAddress(ip: string): string {
  const v4 = ip.replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split(".").slice(0, 2).join(".") + ".x.x";
  if (ip.includes(":")) return ip.split(":").slice(0, 2).join(":") + ":x";
  return "?";
}

function isLoopback(addr: string | undefined): boolean {
  return !!addr && (addr === "::1" || addr.startsWith("127.") || addr.startsWith("::ffff:127."));
}

/** The client's address: the socket's, or the proxy's X-Forwarded-For when the proxy is on loopback. */
export function clientAddress(req: IncomingMessage): string {
  const socket = req.socket.remoteAddress ?? "unknown";
  if (!isLoopback(socket)) return socket;
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim();
  return forwarded || socket;
}

function helpText(): string {
  return [
    `ErgoScan MCP server ${VERSION}: the Ergo blockchain for AI agents. Read-only, no key.`,
    "",
    "Add this URL as a remote MCP server (custom connector) in your AI app:",
    "  https://mcp.ergoscan.me",
    "",
    `Tools: ${TOOLS.map((t) => t.name).join(", ")}.`,
    "",
    "Local install (stdio): npx -y ergoscan-mcp",
    "Code and docs: https://github.com/ergoscan/mcp",
    "",
  ].join("\n");
}

export function serveHttp(options: HttpOptions = {}): Promise<Server> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const perClient = options.perClientInFlight ?? 4;
  const total = options.totalInFlight ?? 32;
  const maxBody = options.maxBodyBytes ?? 256 * 1024;
  const apis = new Map<string, { api: Api; used: number; inFlight: number }>();
  let inFlight = 0;

  // Forget clients idle for 10 minutes.
  const sweep = setInterval(() => {
    const old = Date.now() - 10 * 60_000;
    for (const [ip, row] of apis) if (row.inFlight === 0 && row.used < old) apis.delete(ip);
  }, 60_000);
  sweep.unref();

  const clientRow = (ip: string) => {
    let row = apis.get(ip);
    if (!row) {
      const headers = options.forwardClient ? { ...(options.headers ?? {}), "x-forwarded-for": ip } : options.headers;
      row = { api: new Api({ ...options, headers }), used: Date.now(), inFlight: 0 };
      apis.set(ip, row);
    }
    row.used = Date.now();
    return row;
  };

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    if (res.writableEnded) return;
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    const type = body === undefined ? {} : { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json" };
    res.writeHead(status, { ...CORS, ...type, ...headers });
    res.end(text);
  };
  const rpcError = (res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}) =>
    send(res, status, { jsonrpc: "2.0", id: null, error: { code, message } }, headers);

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "/").split("?")[0]!;
    if (path === "/healthz") return send(res, 200, "ok\n");
    if (!PATHS.has(path)) return send(res, 404, "not found\n");
    if (req.method === "OPTIONS") return send(res, 204, undefined);
    if (req.method === "GET" || req.method === "HEAD") {
      // No server-to-client stream (MCP: 405 is the answer for that); people opening the URL get a note.
      if (String(req.headers.accept ?? "").includes("text/event-stream")) return send(res, 405, undefined, { allow: "POST, OPTIONS" });
      return send(res, 200, req.method === "HEAD" ? undefined : helpText());
    }
    if (req.method === "DELETE") return send(res, 405, undefined, { allow: "POST, OPTIONS" });
    if (req.method !== "POST") return send(res, 405, undefined, { allow: "GET, POST, OPTIONS" });

    const version = req.headers["mcp-protocol-version"];
    if (typeof version === "string" && version && !(PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
      return rpcError(res, 400, -32600, `Unsupported MCP-Protocol-Version ${version}; this server speaks ${PROTOCOL_VERSIONS.join(", ")}`);
    }

    const ip = clientAddress(req);
    const row = clientRow(ip);
    if (row.inFlight >= perClient) return rpcError(res, 429, -32000, `Too many requests at once from your address (limit ${perClient}); wait for an answer first.`, { "retry-after": "2" });
    if (inFlight >= total) return rpcError(res, 503, -32000, "The server is busy; try again in a few seconds.", { "retry-after": "5" });

    row.inFlight++;
    inFlight++;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > maxBody) return rpcError(res, 413, -32600, `Request larger than ${maxBody} bytes`);
        chunks.push(chunk as Buffer);
      }
      let message: unknown;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return rpcError(res, 400, -32700, "Parse error");
      }

      const server = new McpServer({
        api: row.api,
        timeLimitMs: options.timeLimitMs,
        log,
        onCall: ({ name, ms, error, apiCalls }) => log(`call ${maskAddress(ip)} ${name} ${ms} ms ${apiCalls} api${error ? " error" : ""}`),
      });
      // The client hung up before the answer: stop the work.
      const ids = (Array.isArray(message) ? message : [message])
        .map((m) => (m && typeof m === "object" ? (m as { id?: unknown }).id : undefined))
        .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
      const onClose = () => {
        if (!res.writableEnded) for (const id of ids) server.cancel(id);
      };
      res.on("close", onClose);
      const reply = await server.handle(message);
      res.off("close", onClose);
      if (reply === null) return send(res, 202, undefined);
      send(res, 200, reply);
    } catch (error) {
      log(`ergoscan-mcp http: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      rpcError(res, 500, -32603, "Internal error");
    } finally {
      row.inFlight--;
      inFlight--;
    }
  };

  const http = createServer((req, res) => {
    handler(req, res).catch(() => rpcError(res, 500, -32603, "Internal error"));
  });
  // Long tool calls stay under the 45 s limit; leave room for the proxy.
  http.requestTimeout = 120_000;
  http.headersTimeout = 30_000;
  http.keepAliveTimeout = 65_000;
  return new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port ?? 8080, options.host ?? "127.0.0.1", () => {
      http.off("error", reject);
      http.on("close", () => clearInterval(sweep));
      resolve(http);
    });
  });
}
