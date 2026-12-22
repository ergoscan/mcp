/**
 * Small HTTP helper for ErgoScan's public API (https://api.ergoscan.me). No dependencies.
 *
 * Same rules as the Python helper of github.com/ergoscan/skills (shared/ergoscan_api.py):
 * reads are limited to 120 a minute per IP and the IP may be shared, so calls are paced; a 429
 * waits `retryAfterSec`, a 503 marked stale and a network error are tried once more.
 */

import type { ResponseCache } from "./cache.js";
import { VERSION } from "./version.js";

export const SITE = "https://ergoscan.me";
export const DEFAULT_API = "https://api.ergoscan.me";
export const USER_AGENT = `ergoscan-mcp/${VERSION} (+https://github.com/ergoscan/mcp)`;

/** The miner fee contract. Every Ergo transaction pays its fee into a box with this ErgoTree. */
export const FEE_TREE =
  "1005040004000e36100204a00b08cd0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798" +
  "ea02d192a39a8cc7a701730073011001020402d19683030193a38cc7b2a57300000193c2b2a57301007473027303830108" +
  "cdeeac93b1a57304";

export type Query = Record<string, string | number | boolean | null | undefined>;

export type FetchLike = (
  input: string,
  init: { headers: Record<string, string>; signal?: AbortSignal; method?: string; body?: string },
) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

/** A failed call. `code` is the API's `error` string, or `network` / `bad_json` / `timeout`; status 0 = no answer. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly url: string;
  readonly retryAfterSec: number | null;
  /** Seconds to wait before one more try, or null when retrying cannot help. */
  readonly retryIn: number | null;

  constructor(status: number, code: string | null, url: string, retryAfterSec: number | null = null, retryIn: number | null = null) {
    super(`HTTP ${status} ${code ?? ""} ${url}`.replace(/\s+/g, " ").trim());
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.url = url;
    this.retryAfterSec = retryAfterSec;
    this.retryIn = retryIn;
  }

  asJson(): { error: string; status: number; url: string } {
    return { error: this.code ?? "http_error", status: this.status, url: this.url };
  }
}

export interface GetOptions {
  signal?: AbortSignal;
  retries?: number;
  /** No call starts after this time (ms on the Api's clock). */
  deadline?: number;
  /** Headers of this call only (api_call marks /api/v1 calls for the Explorer shape). */
  headers?: Record<string, string>;
}

export interface ApiOptions {
  baseUrl?: string;
  /** Base URL for links in results, when calls go to another address (a hosted server calls the API over loopback). */
  publicUrl?: string;
  /** Extra request headers (the hosted server passes the client's address as X-Forwarded-For). */
  headers?: Record<string, string>;
  /** User-Agent of the calls (default ergoscan-mcp/<version>). */
  userAgent?: string;
  /** Shared cache of answers (the hosted server): fresh answers are served without a call. */
  cache?: ResponseCache;
  fetch?: FetchLike;
  /** Minimum gap between two calls, ms (default 1000: half of the 120-a-minute per-IP limit). */
  minIntervalMs?: number;
  /** Gap when the server says fewer than 20 calls are left this minute, ms (default 3000). */
  slowIntervalMs?: number;
  timeoutMs?: number;
  /** Injected for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

const SLOW_BELOW = 20;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** One API connection for the whole server: pacing is shared by every tool call. */
export class Api {
  readonly baseUrl: string;
  readonly publicUrl: string;
  /** The same object for this connection and every withTimeLimit view of it (a key for kept lists). */
  readonly connection: object = {};
  private readonly extraHeaders: Record<string, string>;
  private readonly userAgent: string;
  private readonly cache?: ResponseCache;
  /** Answers served from the shared cache instead of a call. */
  cacheHits = 0;
  private readonly fetchFn: FetchLike;
  private readonly minInterval: number;
  private readonly slowInterval: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private interval: number;
  /** Time the next call may start (ms, from `now`). Reserved before waiting, so parallel calls queue. */
  private nextSlot = 0;
  calls = 0;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_API).replace(/\/+$/, "");
    this.publicUrl = (options.publicUrl ?? this.baseUrl).replace(/\/+$/, "");
    this.extraHeaders = { ...(options.headers ?? {}) };
    this.userAgent = options.userAgent ?? USER_AGENT;
    this.cache = options.cache;
    const own = options.fetch;
    if (own) this.fetchFn = own;
    else if (typeof globalThis.fetch === "function") this.fetchFn = (input, init) => globalThis.fetch(input, init);
    else throw new TypeError("ergoscan-mcp needs Node.js 18 or newer (global fetch)");
    this.minInterval = options.minIntervalMs ?? 1000;
    this.slowInterval = options.slowIntervalMs ?? 3000;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
    this.interval = this.minInterval;
  }

  url(path: string, query?: Query): string {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== null && v !== undefined) params.set(k, String(v));
    }
    const qs = params.toString();
    return this.baseUrl + path + (qs ? `?${qs}` : "");
  }

  /**
   * GET a JSON document. Retries once on 429, on 503 stale and on a network error (not after a
   * timeout). Every failure throws ApiError; past `deadline` (ms, same clock as `now`) the code is
   * `time_limit`.
   */
  async get<T = unknown>(path: string, query?: Query, options: GetOptions = {}): Promise<T> {
    const url = this.url(path, query);
    const cache = this.cache;
    if (!cache) return (await this.call(url, options)).body as T;
    const hit = cache.fresh(url);
    if (hit !== undefined) {
      this.cacheHits++;
      return parseJson(hit) as T;
    }
    const running = cache.running(url);
    if (running) {
      try {
        const text = await running;
        this.cacheHits++;
        return parseJson(text) as T;
      } catch {
        // That call failed; make our own below.
      }
    }
    const call = this.call(url, options);
    cache.track(url, call.then((r) => r.text));
    return (await call).body as T;
  }

  private async call(url: string, options: GetOptions): Promise<{ body: unknown; text: string }> {
    const retries = options.retries ?? 1;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.getOnce(url, options.signal, options.deadline, undefined, options.headers);
      } catch (error) {
        if (!(error instanceof ApiError) || attempt >= retries || error.retryIn === null) throw error;
        if (options.deadline !== undefined && this.now() + error.retryIn * 1000 > options.deadline) throw error;
        await this.sleep(error.retryIn * 1000, options.signal);
      }
    }
  }

  /** The public URL of an API call (for links in results; the call itself may go over loopback). */
  publicLink(path: string, query?: Query): string {
    return this.url(path, query).replace(this.baseUrl, this.publicUrl);
  }

  /**
   * POST a JSON body (the API's few read-only POSTs, such as /v1/ergotree/convert). Same pacing, no
   * cache, no retry.
   */
  async post<T = unknown>(path: string, body: unknown, options: GetOptions = {}): Promise<T> {
    return (await this.getOnce(this.url(path), options.signal, options.deadline, JSON.stringify(body))).body as T;
  }

  /**
   * The same connection (shared pacing and counters) with a time limit: calls that would start
   * after `ms` from now fail with ApiError `time_limit` instead of waiting.
   */
  withTimeLimit(ms: number): Api {
    const base = this;
    const deadline = this.now() + ms;
    const scoped = Object.create(base) as Api;
    scoped.get = <T>(path: string, query?: Query, options: GetOptions = {}) =>
      base.get<T>(path, query, { ...options, deadline: Math.min(options.deadline ?? Infinity, deadline) });
    scoped.post = <T>(path: string, body: unknown, options: GetOptions = {}) =>
      base.post<T>(path, body, { ...options, deadline: Math.min(options.deadline ?? Infinity, deadline) });
    return scoped;
  }

  private async getOnce(
    url: string,
    signal?: AbortSignal,
    deadline?: number,
    send?: string,
    extra?: Record<string, string>,
  ): Promise<{ body: unknown; text: string }> {
    const now = this.now();
    const start = Math.max(now, this.nextSlot);
    if (deadline !== undefined && start >= deadline) throw new ApiError(0, "time_limit", url);
    this.nextSlot = start + this.interval;
    if (start > now) await this.sleep(start - now, signal);
    this.calls++;
    const timeoutMs = deadline !== undefined ? Math.max(1000, Math.min(this.timeoutMs, deadline - start)) : this.timeoutMs;

    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    let status = 0;
    let text = "";
    try {
      const headers: Record<string, string> = { ...this.extraHeaders, ...extra, accept: "application/json", "user-agent": this.userAgent };
      const res = await this.fetchFn(
        url,
        send === undefined
          ? { headers, signal: controller.signal }
          : { headers: { ...headers, "content-type": "application/json" }, signal: controller.signal, method: "POST", body: send },
      );
      status = res.status;
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining !== null && /^\d+$/.test(remaining)) {
        this.interval = Number(remaining) < SLOW_BELOW ? this.slowInterval : this.minInterval;
      }
      text = await res.text();
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      // A timeout is not retried: a second wait of the same length rarely helps and doubles the delay.
      throw new ApiError(0, timedOut ? "timeout" : "network", url, null, timedOut ? null : 2);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    let body: unknown;
    try {
      body = parseJson(text);
    } catch {
      body = undefined;
    }
    if (status < 200 || status >= 300) {
      const obj = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
      const code = typeof obj.error === "string" ? obj.error : null;
      const retryAfter = typeof obj.retryAfterSec === "number" ? obj.retryAfterSec : null;
      let retryIn: number | null = null;
      if (status === 429) {
        retryIn = Math.min(retryAfter || 2, 60);
        // Every queued call waits, not only this one.
        this.nextSlot = Math.max(this.nextSlot, this.now() + retryIn * 1000);
        this.interval = this.slowInterval;
      }
      else if (status === 503 && obj.stale) retryIn = 2;
      throw new ApiError(status, code, url, retryAfter, retryIn);
    }
    if (body === undefined) throw new ApiError(status, "bad_json", url);
    return { body, text };
  }
}

/**
 * JSON.parse that keeps integers of 16 digits or more as strings. The API sends some amounts as bare
 * numbers (a token's emission can be 9223372036854774807); JSON.parse would round them past 2^53.
 */
export function parseJson(text: string): unknown {
  const safe = text.replace(/"(?:[^"\\]|\\.)*"|(?<=[:,[]\s*)-?\d{16,}(?=\s*[,}\]])/g, (m) => (m.startsWith('"') ? m : `"${m}"`));
  return JSON.parse(safe);
}

// ── Amounts and text helpers (exact: amounts never go through float) ──

/** Exact decimal string of an integer amount in base units. */
export function units(amount: bigint | number | string, decimals: number | null | undefined): string {
  const n = BigInt(amount);
  if (!decimals || decimals <= 0 || !Number.isInteger(decimals)) return n.toString();
  // A minter can declare any decimals; past 64 a decimal string is useless and costly to build.
  if (decimals > 64) return `${n}e-${decimals}`;
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** nanoERG to ERG, exact. */
export function erg(nano: bigint | number | string): string {
  return units(nano, 9);
}

/** Prefix a plus sign to a non-negative decimal string (for balance changes). */
export function signed(text: string): string {
  return text.startsWith("-") ? text : `+${text}`;
}

/** Dollar estimate of a nanoERG amount at an ERG price, two decimals (half-even, "-0.00" kept as Python's Decimal does). Null without a price. */
export function usd(nano: bigint | number | string, ergUsd: number | null | undefined): string | null {
  if (ergUsd === null || ergUsd === undefined || !Number.isFinite(ergUsd)) return null;
  // Price as an exact decimal (from its shortest string form), times nanoERG, in units of 1e-(9+p) USD.
  const [intPart, fracPart = ""] = String(ergUsd).replace(/^-/, "").split(".");
  if (/e/i.test(String(ergUsd))) return (Number(nano) / 1e9 * ergUsd).toFixed(2);
  const p = fracPart.length;
  const price = BigInt(`${intPart}${fracPart}`) * (ergUsd < 0 ? -1n : 1n);
  const scaled = BigInt(nano) * price; // value * 10^(9+p)
  const shift = 9 + p - 2; // keep cents
  return roundHalfEven(scaled, shift);
}

function roundHalfEven(value: bigint, shift: number): string {
  const neg = value < 0n;
  let abs = neg ? -value : value;
  let cents: bigint;
  if (shift <= 0) {
    cents = abs * 10n ** BigInt(-shift);
  } else {
    const base = 10n ** BigInt(shift);
    const q = abs / base;
    const r = abs % base;
    const half = base / 2n;
    cents = r > half || (r === half && (base % 2n === 0n) && q % 2n === 1n) ? q + 1n : q;
  }
  abs = cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

/** 9hY16v…VENQ style shortening for ids and addresses in human text. */
export function short(value: string | null | undefined, keep = 6): string {
  if (!value) return "";
  return value.length <= keep * 2 + 1 ? value : `${value.slice(0, keep)}…${value.slice(-4)}`;
}

/** A wallet address (pay-to-public-key): 0008cd + a 33-byte key. */
export function isP2pk(ergoTree: string | null | undefined): boolean {
  return !!ergoTree && ergoTree.startsWith("0008cd") && ergoTree.length === 72;
}

/** Evidence link on the website: kind is tx, address, token, box or block. */
export function link(kind: "tx" | "address" | "token" | "box" | "block", ident: string | number): string {
  return `${SITE}/${kind}/${ident}`;
}

/** ISO time (UTC, seconds) of a millisecond timestamp, or null. */
export function isoTime(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export const HEX64 = /^[0-9a-fA-F]{64}$/;
