/**
 * The same server over MCP Streamable HTTP, for clients that only take a URL (chat apps, hosted agents).
 * Every POST carries one JSON-RPC message (or a batch, for 2025-03-26 clients) and gets plain JSON back;
 * no server-to-client stream (GET answers 405 to event-stream clients).
 *
 * Fair use: every chat gets a session (Mcp-Session-Id on initialize) with its own queue and its own API
 * budget, so the many users of one AI platform, who all come from a few of its addresses, do not wait
 * for each other. A session the client ended (DELETE) answers 404; an unknown id (after a restart) is
 * taken up again. Clients without a session are queued per address. All of them share one cache of API
 * answers: identical calls at the same time become one call.
 *
 * Protection of the API: behind a reverse proxy on loopback the client address is the first X-Forwarded-For
 * entry. Either pass it on (`forwardClient`) and let the API's per-address limit apply to the real caller,
 * or give the server budgets of its own (`apiPerMinutePerClient`, `apiPerMinuteTotal`): calls over them
 * are refused here and never reach the API. Cached answers cost nothing.
 */

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Api, type ApiOptions, type FetchLike } from "./api.js";
import { ResponseCache } from "./cache.js";
import { landingHtml, llmsText } from "./landing.js";
import { listPrompts } from "./prompts.js";
import { ERR, McpServer, metaVersion, MODERN_VERSIONS, SUPPORTED_VERSIONS } from "./server.js";
import { TOOLS } from "./tools/index.js";
import { VERSION } from "./version.js";

export interface HttpOptions extends Omit<ApiOptions, "cache"> {
  host?: string;
  port?: number;
  /** Pass the client's address to the API as X-Forwarded-For (only when the API trusts us, e.g. on loopback). */
  forwardClient?: boolean;
  /** Requests in flight per session (default 4), per client address (default 16) and in total (default 64). */
  perSessionInFlight?: number;
  perClientInFlight?: number;
  totalInFlight?: number;
  /** Gap between two API calls of one session, ms (default 500). Sessionless clients keep minIntervalMs. */
  sessionIntervalMs?: number;
  /**
   * API calls running at once for the whole server (default: no cap). With small gaps (the server reads
   * its own API) this keeps a burst of chats from taking every connection the API has.
   */
  apiConcurrency?: number;
  /**
   * Take report_problem reports (default false): each becomes one `report` line in the log, for the
   * operator to forward. A few an hour per address, a few dozen for the whole server.
   */
  acceptReports?: boolean;
  /** api_call runs a minute per client address (default 60): it is a general GET, so it has a budget of its own. */
  apiCallPerMinute?: number;
  /** New sessions one address may open per minute (default 60), sessions kept (default 10 000). */
  newSessionsPerMinute?: number;
  maxSessions?: number;
  /** Share answers between clients (default true). */
  shareAnswers?: boolean;
  /**
   * API calls a minute per session, per client address (all its sessions and sessionless calls together)
   * and for the whole server (default: no cap of its own). Use them when the server calls the API without
   * the client address, under one budget of its own. Answers from the cache cost nothing.
   */
  apiPerMinutePerSession?: number;
  apiPerMinutePerClient?: number;
  apiPerMinuteTotal?: number;
  /** Largest request body, bytes (default 256 KiB). */
  maxBodyBytes?: number;
  /**
   * When bound to loopback: the public host names a proxy may forward under (default mcp.ergoscan.me).
   * Any other Host is refused 403 (DNS rebinding), and a browser page on another site may not call a
   * server reached as localhost. Bound to another address, the server takes any Host and Origin.
   */
  allowedHosts?: string[];
  /**
   * A file with the token of ChatGPT's domain check, served as plain text at
   * /.well-known/openai-apps-challenge (read on each request, so it can be put in place without a restart).
   * No file, an empty one or none configured: 404.
   */
  openaiChallengeFile?: string;
  timeLimitMs?: number;
  log?: (line: string) => void;
}

/** Where ChatGPT looks for the domain-check token. */
export const CHALLENGE_PATH = "/.well-known/openai-apps-challenge";

/** The token in the file, trimmed: one line of visible ASCII, at most 512 characters; anything else is null. */
export async function challengeToken(file: string): Promise<string | null> {
  try {
    const text = (await readFile(file, "utf8")).trim();
    return /^[\x21-\x7e]{1,512}$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * At most `size` tasks at once; the rest wait their turn in order. A finished task hands its slot straight
 * to the next one (no gap for a newcomer to slip in), and a waiting task whose signal aborts leaves the line.
 */
export class Gate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly size: number) {}
  async run<T>(task: () => Promise<T>, signal?: AbortSignal | null): Promise<T> {
    if (this.running < this.size) this.running++;
    else {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
        const onAbort = () => {
          const i = this.waiting.indexOf(go);
          if (i >= 0) this.waiting.splice(i, 1);
          reject(signal?.reason ?? new Error("aborted"));
        };
        const go = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiting.push(go);
      });
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
  /** Tasks running and waiting now (for tests and the stats line). */
  get load() {
    return { running: this.running, waiting: this.waiting.length };
  }
}

const PATHS = new Set(["/", "/mcp"]);
const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** The host name of a Host header or an Origin URL, lowercased, without the port. */
function hostName(value: string | undefined, isOrigin = false): string | null {
  if (!value) return null;
  try {
    return new URL(isOrigin ? value : `http://${value}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Why a request may not reach a loopback-bound server, or null when it may: the Host must be a local
 * name or one of the allowed public names, and a page calling a local server must itself be local.
 */
export function refuseHost(host: string | undefined, origin: string | undefined, allowed: ReadonlySet<string>): string | null {
  const name = hostName(host);
  if (!name || !(LOCAL_NAMES.has(name) || allowed.has(name))) return "Host not allowed";
  if (LOCAL_NAMES.has(name) && origin !== undefined && origin !== "null") {
    const from = hostName(origin, true);
    if (!from || !LOCAL_NAMES.has(from)) return "Origin not allowed";
  }
  return null;
}
const CORS: Record<string, string> = {
  // A public, read-only server without credentials: any page may call it. DNS rebinding cannot reach it
  // either, because the proxy in front routes by host name.
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id, mcp-method, mcp-name",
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

/**
 * The address a budget counts by: IPv4 as is, IPv6 by its /64 (one home or server usually holds a whole
 * /64, so new addresses from it do not get new budgets).
 */
export function budgetKey(ip: string): string {
  if (!ip.includes(":") || ip.toLowerCase().startsWith("::ffff:")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

function helpText(): string {
  return [
    `ErgoScan MCP server ${VERSION}: the Ergo blockchain for AI agents. Reads the chain, never sends a transaction; no key.`,
    "",
    "Add this URL as a remote MCP server (custom connector) in your AI app:",
    "  https://mcp.ergoscan.me",
    "",
    `Tools: ${TOOLS.map((t) => t.name).join(", ")}.`,
    "",
    `Prompts: ${listPrompts().prompts.map((p) => p.name).join(", ")}.`,
    "For AI agents: https://mcp.ergoscan.me/llms.txt",
    "",
    "Local install (stdio): npx -y ergoscan-mcp",
    "Code and docs: https://github.com/ergoscan/mcp",
    "",
  ].join("\n");
}

/** A budget of calls a minute that refills evenly. */
class Bucket {
  private tokens: number;
  private last = Date.now();
  constructor(private readonly perMinute: number) {
    this.tokens = perMinute;
  }
  /** Unused long enough to be full again: safe to forget. */
  full(now: number): boolean {
    return this.wait(now) === 0 && this.tokens >= this.perMinute;
  }
  /** Seconds to wait before the next call may go (0 = now). */
  wait(now: number): number {
    const rate = this.perMinute / 60_000;
    this.tokens = Math.min(this.perMinute, this.tokens + (now - this.last) * rate);
    this.last = now;
    return this.tokens >= 1 ? 0 : Math.max(1, Math.ceil((1 - this.tokens) / rate / 1000));
  }
  take() {
    this.tokens -= 1;
  }
}

/** Link-preview robots: they often ask for any type, but should get the page with its card tags. */
const LINK_PREVIEW = /Twitterbot|TelegramBot|Discordbot|Slackbot|facebookexternalhit|LinkedInBot|WhatsApp|redditbot|Applebot|Googlebot|bingbot|DuckDuckBot|YandexBot|Mastodon|Bluesky|Embedly|SkypeUriPreview|vkShare/i;

/** `Mcp-Name` and other mirrored values may come Base64-encoded as `=?base64?…?=`. */
function headerValue(raw: string | string[] | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(raw);
  return m ? Buffer.from(m[1]!, "base64").toString("utf8") : raw;
}

/**
 * For a modern-era request (2026-07-28: version in `_meta` or a modern MCP-Protocol-Version header):
 * the version, and what does not match between headers and body, if anything. Undefined for legacy.
 */
export function modernMismatch(
  req: IncomingMessage,
  msg: { method?: unknown; params?: unknown },
  header: string | undefined,
): { version: string; problem?: string } | undefined {
  const body = metaVersion(msg.params);
  const headerModern = header !== undefined && (MODERN_VERSIONS as readonly string[]).includes(header);
  if (body === undefined && !headerModern) return undefined;
  const version = body ?? header!;
  if (header !== body) return { version, problem: `MCP-Protocol-Version header '${String(header ?? "").slice(0, 40)}' does not match body value '${String(body ?? "").slice(0, 40)}'` };
  const method = headerValue(req.headers["mcp-method"]);
  if (method !== msg.method) return { version, problem: `Mcp-Method header '${String(method ?? "").slice(0, 60)}' does not match body value '${String(msg.method).slice(0, 60)}'` };
  if (msg.method === "tools/call" || msg.method === "prompts/get" || msg.method === "resources/read") {
    const p = (msg.params ?? {}) as { name?: unknown; uri?: unknown };
    const want = msg.method === "resources/read" ? p.uri : p.name;
    const name = headerValue(req.headers["mcp-name"]);
    if (name !== want) return { version, problem: `Mcp-Name header '${String(name ?? "").slice(0, 60)}' does not match body value '${String(want).slice(0, 60)}'` };
  }
  return { version };
}

export function serveHttp(options: HttpOptions = {}): Promise<Server> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const perSession = options.perSessionInFlight ?? 4;
  const perClient = options.perClientInFlight ?? 16;
  const total = options.totalInFlight ?? 64;
  const maxBody = options.maxBodyBytes ?? 256 * 1024;
  const newPerMinute = options.newSessionsPerMinute ?? 60;
  const maxSessions = options.maxSessions ?? 10_000;
  const cache = options.shareAnswers === false ? undefined : new ResponseCache();
  const landingPage = landingHtml();
  const llmsPage = llmsText();
  const bind = (options.host ?? "127.0.0.1").replace(/^\[|\]$/g, "");
  const guardHosts = bind === "localhost" || isLoopback(bind);
  const allowedHosts = new Set((options.allowedHosts ?? ["mcp.ergoscan.me"]).map((h) => h.trim().toLowerCase()).filter(Boolean));

  type Queue = { api: Api; used: number; inFlight: number };
  type Client = Queue & { newSessions: number; windowEnds: number; budget?: Bucket };
  type Session = Queue & { ip: string; running: Map<string | number, McpServer>; clientInfo?: unknown };
  const clients = new Map<string, Client>();
  const sessions = new Map<string, Session>();
  /** Sessions the client ended: their id answers 404 from now on (MCP). Oldest forgotten first. */
  const ended = new Set<string>();
  const endSession = (id: string) => {
    sessions.delete(id);
    ended.add(id);
    if (ended.size > maxSessions) ended.delete(ended.values().next().value as string);
  };
  let inFlight = 0;
  let refused = 0;

  // report_problem and api_call count per chat (session), with a higher cap per address: chats from AI
  // platforms share a few addresses. Without a session the address is the chat.
  const chatKey = (ip: string, sessionId?: string) => (sessionId ? `s:${sessionId}` : `a:${budgetKey(ip)}`);
  // report_problem: 3 an hour per chat, 10 per address, 30 for the whole server.
  const reportRows = new Map<string, { n: number; resetAt: number }>();
  let reportsTotal = { n: 0, resetAt: 0 };
  const reportRow = (key: string, now: number) => {
    let row = reportRows.get(key);
    if (!row || now > row.resetAt) reportRows.set(key, (row = { n: 0, resetAt: now + 3_600_000 }));
    return row;
  };
  const takeReport = (ip: string, sessionId?: string): boolean => {
    const now = Date.now();
    if (now > reportsTotal.resetAt) reportsTotal = { n: 0, resetAt: now + 3_600_000 };
    const chat = reportRow(chatKey(ip, sessionId), now);
    const address = sessionId ? reportRow(`a:${budgetKey(ip)}`, now) : chat;
    if (chat.n >= 3 || address.n >= 10 || reportsTotal.n >= 30) return false;
    chat.n++;
    if (address !== chat) address.n++;
    reportsTotal.n++;
    return true;
  };
  // api_call: a budget of its own per chat (default 60 a minute), five times that per address.
  const apiCallBudgets = new Map<string, Bucket>();
  const apiCallPerMinute = options.apiCallPerMinute ?? 60;
  const bucketOf = (key: string, perMinute: number) => {
    let bucket = apiCallBudgets.get(key);
    if (!bucket) apiCallBudgets.set(key, (bucket = new Bucket(perMinute)));
    return bucket;
  };
  const allowCall = (ip: string, sessionId?: string) => (name: string): string | null => {
    if (name !== "api_call") return null;
    const now = Date.now();
    const chat = bucketOf(chatKey(ip, sessionId), apiCallPerMinute);
    const address = sessionId ? bucketOf(`a:${budgetKey(ip)}`, apiCallPerMinute * 5) : undefined;
    const wait = Math.max(chat.wait(now), address?.wait(now) ?? 0);
    if (wait > 0) return `api_call is limited to ${apiCallPerMinute} calls a minute per chat on this server; try again in ${wait} s.`;
    chat.take();
    address?.take();
    return null;
  };

  // The API calls of one address and of the whole server, each within its budget a minute. Over it the
  // call is answered 429 here, and the Api waits and slows down as it does for the API's own 429.
  const plainFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const gate = options.apiConcurrency ? new Gate(options.apiConcurrency) : undefined;
  const baseFetch: FetchLike = gate ? (input, init) => gate.run(() => plainFetch(input, init), init.signal) : plainFetch;
  const totalBudget = options.apiPerMinuteTotal ? new Bucket(options.apiPerMinuteTotal) : undefined;
  const budgetedFetch = (ip: string, session?: Bucket): FetchLike | undefined => {
    if (!session && !options.apiPerMinutePerClient && !totalBudget) return gate ? baseFetch : options.fetch;
    return async (input, init) => {
      const client = clientRow(ip);
      if (options.apiPerMinutePerClient && !client.budget) client.budget = new Bucket(options.apiPerMinutePerClient);
      const now = Date.now();
      const wait = Math.max(session?.wait(now) ?? 0, client.budget?.wait(now) ?? 0, totalBudget?.wait(now) ?? 0);
      if (wait > 0) {
        refused++;
        const body = JSON.stringify({ error: "rate_limited", retryAfterSec: wait });
        return new Response(body, { status: 429, headers: { "content-type": "application/json", "x-ratelimit-remaining": "0" } });
      }
      session?.take();
      client.budget?.take();
      totalBudget?.take();
      return baseFetch(input, init);
    };
  };

  const makeApi = (ip: string, minIntervalMs?: number, session?: Bucket) => {
    const headers = options.forwardClient ? { ...(options.headers ?? {}), "x-forwarded-for": ip } : options.headers;
    return new Api({ ...options, headers, cache, fetch: budgetedFetch(ip, session), minIntervalMs: minIntervalMs ?? options.minIntervalMs });
  };
  const clientRow = (ip: string): Client => {
    let row = clients.get(ip);
    if (!row) {
      row = { api: makeApi(ip), used: Date.now(), inFlight: 0, newSessions: 0, windowEnds: Date.now() + 60_000 };
      clients.set(ip, row);
    }
    row.used = Date.now();
    return row;
  };
  /** A new session for this address, or null when it opens too many. */
  const openSession = (id: string, ip: string, client: Client) => {
    const now = Date.now();
    if (now > client.windowEnds) {
      client.newSessions = 0;
      client.windowEnds = now + 60_000;
    }
    if (client.newSessions >= newPerMinute) return null;
    client.newSessions++;
    if (sessions.size >= maxSessions) {
      const oldest = sessions.keys().next().value;
      if (oldest !== undefined) sessions.delete(oldest);
    }
    const budget = options.apiPerMinutePerSession ? new Bucket(options.apiPerMinutePerSession) : undefined;
    const row: Session = { api: makeApi(ip, options.sessionIntervalMs ?? 500, budget), used: now, inFlight: 0, ip, running: new Map() };
    sessions.set(id, row);
    return row;
  };

  // Forget idle clients and sessions; say how the cache does.
  const sweep = setInterval(() => {
    const old = Date.now() - 30 * 60_000;
    for (const [ip, row] of clients) if (row.inFlight === 0 && row.used < old) clients.delete(ip);
    for (const [id, row] of sessions) if (row.inFlight === 0 && row.used < old) sessions.delete(id);
    const now = Date.now();
    for (const [key, row] of reportRows) if (now > row.resetAt) reportRows.delete(key);
    for (const [key, bucket] of apiCallBudgets) if (bucket.full(now)) apiCallBudgets.delete(key);
  }, 60_000);
  sweep.unref();
  const report = setInterval(() => {
    const c = cache?.info();
    log(`stats sessions ${sessions.size} clients ${clients.size} over-budget ${refused}` + (c ? ` cache ${c.entries} entries ${Math.round(c.bytes / 1024)} KiB hits ${c.hits} joined ${c.joined} calls ${c.misses}` : ""));
  }, 10 * 60_000);
  report.unref();

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    if (res.writableEnded) return;
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    const type = body === undefined ? {} : { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json" };
    res.writeHead(status, { ...CORS, ...type, ...headers });
    res.end(text);
  };
  const rpcError = (res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}, id: unknown = null, data?: unknown) =>
    send(res, status, { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } }, headers);

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "/").split("?")[0]!;
    if (path === "/healthz") return send(res, 200, "ok\n");
    if (path === "/llms.txt" && (req.method === "GET" || req.method === "HEAD")) {
      if (guardHosts && refuseHost(req.headers.host, undefined, allowedHosts)) return send(res, 403, "forbidden\n");
      res.writeHead(200, { ...CORS, "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" });
      return res.end(req.method === "HEAD" ? undefined : llmsPage);
    }
    if (path === CHALLENGE_PATH && (req.method === "GET" || req.method === "HEAD")) {
      if (guardHosts && refuseHost(req.headers.host, undefined, allowedHosts)) return send(res, 403, "forbidden\n");
      const token = options.openaiChallengeFile ? await challengeToken(options.openaiChallengeFile) : null;
      if (!token) return send(res, 404, "not found\n");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      return res.end(req.method === "HEAD" ? undefined : token);
    }
    if (!PATHS.has(path)) return send(res, 404, "not found\n");
    if (guardHosts) {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      const refused = refuseHost(req.headers.host, origin, allowedHosts);
      if (refused) return rpcError(res, 403, -32000, `${refused}: this server answers only on its own host names.`);
    }
    if (req.method === "OPTIONS") return send(res, 204, undefined);
    if (req.method === "GET" || req.method === "HEAD") {
      // No server-to-client stream (MCP: 405 is the answer for that); people opening the URL get a note.
      const accept = String(req.headers.accept ?? "");
      if (accept.includes("text/event-stream")) return send(res, 405, undefined, { allow: "POST, OPTIONS" });
      if (accept.includes("text/html") || LINK_PREVIEW.test(String(req.headers["user-agent"] ?? ""))) {
        if (res.writableEnded) return;
        res.writeHead(200, { ...CORS, "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" });
        return res.end(req.method === "HEAD" ? undefined : landingPage);
      }
      return send(res, 200, req.method === "HEAD" ? undefined : helpText());
    }
    if (req.method === "DELETE") {
      const id = req.headers["mcp-session-id"];
      if (typeof id === "string" && sessions.has(id)) {
        endSession(id);
        return send(res, 204, undefined);
      }
      return send(res, 404, undefined);
    }
    if (req.method !== "POST") return send(res, 405, undefined, { allow: "GET, POST, OPTIONS" });

    const version = req.headers["mcp-protocol-version"];
    if (typeof version === "string" && version && !SUPPORTED_VERSIONS.includes(version)) {
      return rpcError(res, 400, ERR.unsupportedVersion, "Unsupported protocol version", {}, null, { supported: SUPPORTED_VERSIONS, requested: version.slice(0, 40) });
    }

    const ip = clientAddress(req);
    const client = clientRow(ip);
    if (client.inFlight >= perClient) return rpcError(res, 429, -32000, `Too many requests at once from your address (limit ${perClient}); wait for an answer first.`, { "retry-after": "2" });
    if (inFlight >= total) return rpcError(res, 503, -32000, "The server is busy; try again in a few seconds.", { "retry-after": "5" });

    client.inFlight++;
    inFlight++;
    let queue: Queue = client;
    let held = false;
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

      // Batches were dropped from MCP in 2025-06-18: only older clients may send them.
      if (Array.isArray(message) && typeof version === "string" && version >= "2025-06-18") {
        return rpcError(res, 400, -32600, `JSON-RPC batches are not part of MCP ${version}; send one message per request.`);
      }

      const first = !Array.isArray(message) && message && typeof message === "object" ? (message as { id?: unknown; method?: unknown; params?: unknown }) : null;
      // MCP 2026-07-28 and later: no sessions; headers mirror the body and must match it.
      const modern = first ? modernMismatch(req, first, typeof version === "string" ? version : undefined) : undefined;
      if (modern?.problem) return rpcError(res, 400, ERR.headerMismatch, `Header mismatch: ${modern.problem}`, {}, first?.id);
      // No sessions in the modern era: one client app at one address stands in for a chat in the log.
      let modernTag: string | undefined;
      if (modern) {
        const info = (first?.params as { _meta?: Record<string, { name?: unknown; version?: unknown }> } | undefined)?._meta?.["io.modelcontextprotocol/clientInfo"];
        const name = String(info?.name ?? "?").slice(0, 40);
        modernTag = `m:${createHash("sha256").update(`${ip} ${name}`).digest("hex").slice(0, 8)}`;
        if (first?.method === "server/discover" || first?.method === "tools/list") {
          const who = `${name}/${String(info?.version ?? "?").slice(0, 20)}`;
          log(`init ${maskAddress(ip)} ${modernTag} ${who.replace(/\s+/g, "_")} ${modern.version} ${String(first.method)}`);
        }
      }

      // Which queue: a session (opened on initialize, or picked up again after a restart) or the address.
      const header = req.headers["mcp-session-id"];
      let sessionId = !modern && typeof header === "string" && /^[A-Za-z0-9._~-]{8,128}$/.test(header) ? header : undefined;
      const replyHeaders: Record<string, string> = {};
      if (!modern && first?.method === "initialize") sessionId = randomUUID();
      else if (sessionId && ended.has(sessionId)) {
        return rpcError(res, 404, -32001, "This session was ended; start a new one with initialize.");
      }
      let session: Session | undefined;
      if (sessionId) {
        const known = sessions.get(sessionId);
        const row = known ?? openSession(sessionId, ip, client);
        if (!row) return rpcError(res, 429, -32000, `Too many new sessions from your address (limit ${newPerMinute} a minute).`, { "retry-after": "10" });
        row.used = Date.now();
        queue = row;
        session = row;
        replyHeaders["mcp-session-id"] = sessionId;
        if (first?.method === "initialize") {
          const p = (first.params ?? {}) as { protocolVersion?: unknown; clientInfo?: { name?: unknown; version?: unknown } };
          row.clientInfo = p.clientInfo ? { name: String(p.clientInfo.name ?? "").slice(0, 80), version: String(p.clientInfo.version ?? "").slice(0, 40) } : undefined;
          const who = `${String(p.clientInfo?.name ?? "?").slice(0, 40)}/${String(p.clientInfo?.version ?? "?").slice(0, 20)}`;
          log(`init ${maskAddress(ip)} s:${sessionId.slice(0, 8)} ${who.replace(/\s+/g, "_")} ${String(p.protocolVersion ?? "?").slice(0, 12)}`);
        }
      }
      if (queue.inFlight >= perSession && queue !== client) return rpcError(res, 429, -32000, `Too many requests at once in this session (limit ${perSession}); wait for an answer first.`, { "retry-after": "2" });
      if (queue !== client) {
        queue.inFlight++;
        held = true;
      }

      const tag = sessionId ? `s:${sessionId.slice(0, 8)}` : (modernTag ?? "s:-");
      const hitsBefore = queue.api.cacheHits;
      const server = new McpServer({
        api: queue.api,
        timeLimitMs: options.timeLimitMs,
        log,
        clientInfo: session?.clientInfo,
        allowCall: allowCall(ip, sessionId),
        report: options.acceptReports
          ? (r) => {
              if (!takeReport(ip, sessionId)) return "limited";
              log(`report ${maskAddress(ip)} ${tag} ${JSON.stringify({ tool: r.tool?.slice(0, 40) ?? null, problem: r.problem.slice(0, 2000), example: r.example?.slice(0, 300) ?? null })}`);
              return "sent";
            }
          : undefined,
        onCall: ({ name, ms, error, apiCalls }) =>
          log(`call ${maskAddress(ip)} ${tag} ${name} ${ms} ms ${apiCalls} api ${queue.api.cacheHits - hitsBefore} cached${error ? " error" : ""}`),
      });
      // notifications/cancelled arrives in a POST of its own: stop the request it names in this session.
      if (session && first?.method === "notifications/cancelled") {
        const p = (first.params ?? {}) as { requestId?: unknown; reason?: unknown };
        if (typeof p.requestId === "string" || typeof p.requestId === "number") {
          session.running.get(p.requestId)?.cancel(p.requestId, typeof p.reason === "string" ? p.reason.slice(0, 200) : "cancelled");
        }
        return send(res, 202, undefined, replyHeaders);
      }
      // The client hung up before the answer: stop the work.
      const ids = (Array.isArray(message) ? message : [message])
        .map((m) => (m && typeof m === "object" ? (m as { id?: unknown }).id : undefined))
        .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
      const onClose = () => {
        if (!res.writableEnded) for (const id of ids) server.cancel(id);
      };
      res.on("close", onClose);
      if (session) for (const id of ids) session.running.set(id, server);
      let reply: Awaited<ReturnType<McpServer["handle"]>>;
      try {
        reply = await server.handle(message);
      } finally {
        if (session) for (const id of ids) if (session.running.get(id) === server) session.running.delete(id);
      }
      res.off("close", onClose);
      if (reply === null) return send(res, 202, undefined, replyHeaders);
      // Modern era: errors of the protocol itself carry their HTTP status.
      const code = modern && !Array.isArray(reply) ? (reply as { error?: { code?: number } }).error?.code : undefined;
      const status = code === ERR.methodNotFound ? 404 : code === ERR.unsupportedVersion || code === ERR.headerMismatch ? 400 : 200;
      send(res, status, reply, replyHeaders);
    } catch (error) {
      log(`ergoscan-mcp http: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      rpcError(res, 500, -32603, "Internal error");
    } finally {
      client.inFlight--;
      inFlight--;
      if (held) queue.inFlight--;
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
      http.on("close", () => {
        clearInterval(sweep);
        clearInterval(report);
      });
      resolve(http);
    });
  });
}
