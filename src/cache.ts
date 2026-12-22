/**
 * Shared cache of API answers for the hosted server: many chats ask the same things (a token, today's
 * network, one viral transaction), so they share one call. Calls for the same URL that run at the same
 * time are joined into one. Only successful answers are kept, as text (each reader parses its own copy).
 */

/** How long an answer stays fresh, by API path. Chain data a few blocks deep barely moves; live data does. */
export function cacheTtlMs(url: string): number {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return 0;
  }
  if (path.startsWith("/v1/mempool")) return 5_000;
  if (path.startsWith("/v1/fees")) return 15_000;
  if (path.startsWith("/v1/addresses/")) return 15_000;
  if (path.startsWith("/v1/transactions/") || path.startsWith("/v1/boxes/")) return 20_000;
  if (path.startsWith("/v1/blocks")) return 30_000;
  if (path.startsWith("/v1/prices")) return 30_000;
  if (path === "/v1/stats") return 60_000;
  if (path.startsWith("/v1/search")) return 60_000;
  if (path.startsWith("/v1/stats/")) return 120_000;
  if (path === "/v1/tokens/marks") return 300_000;
  if (path.startsWith("/v1/tokens/")) return 120_000;
  if (path.startsWith("/v1/richlist")) return 300_000;
  if (path.startsWith("/v1/names/")) return 300_000;
  if (path === "/v1/platforms") return 600_000;
  if (path.startsWith("/v1/oracles")) return 30_000;
  if (path.startsWith("/v1/rosen/")) return 30_000;
  if (path.startsWith("/v1/defi/")) return 60_000;
  return 10_000;
}

export interface CacheStats {
  hits: number;
  joined: number;
  misses: number;
  entries: number;
  bytes: number;
}

export class ResponseCache {
  private readonly entries = new Map<string, { text: string; expires: number; size: number }>();
  private readonly inFlight = new Map<string, Promise<string>>();
  private bytes = 0;
  private readonly maxBytes: number;
  private readonly now: () => number;
  readonly stats = { hits: 0, joined: 0, misses: 0 };

  constructor(options: { maxBytes?: number; now?: () => number } = {}) {
    this.maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    this.now = options.now ?? (() => Date.now());
  }

  /** A fresh answer, or undefined. */
  fresh(key: string): string | undefined {
    const row = this.entries.get(key);
    if (!row) return undefined;
    if (row.expires <= this.now()) {
      this.drop(key);
      return undefined;
    }
    // Most recently used goes last; eviction takes from the front.
    this.entries.delete(key);
    this.entries.set(key, row);
    this.stats.hits++;
    return row.text;
  }

  /** The answer of a call for the same key that is running now, to wait on instead of calling again. */
  running(key: string): Promise<string> | undefined {
    const p = this.inFlight.get(key);
    if (p) this.stats.joined++;
    return p;
  }

  /** Register a call so others can join it; keeps the answer when it succeeds. */
  track(key: string, call: Promise<string>): void {
    this.stats.misses++;
    this.inFlight.set(key, call);
    call.then(
      (text) => {
        this.inFlight.delete(key);
        this.store(key, text);
      },
      () => this.inFlight.delete(key),
    );
  }

  store(key: string, text: string, ttlMs = cacheTtlMs(key)): void {
    const size = memoryBytes(text);
    if (ttlMs <= 0 || size > this.maxBytes / 8 || notReady(text)) return;
    this.drop(key);
    this.entries.set(key, { text, expires: this.now() + ttlMs, size });
    this.bytes += size;
    for (const k of this.entries.keys()) {
      if (this.bytes <= this.maxBytes) break;
      this.drop(k);
    }
  }

  info(): CacheStats {
    return { ...this.stats, entries: this.entries.size, bytes: this.bytes };
  }

  private drop(key: string) {
    const row = this.entries.get(key);
    if (!row) return;
    this.bytes -= row.size;
    this.entries.delete(key);
  }
}

/**
 * What a string takes in memory: one byte a character while every character fits Latin-1, two once
 * one does not (a Cyrillic or Chinese token name, an emoji), as V8 stores it.
 */
export function memoryBytes(text: string): number {
  return /[^\u0000-\u00ff]/.test(text) ? text.length * 2 : text.length;
}

/**
 * A small answer that says the data is not ready (`"loadedAt": null` of the token marks, or `"ready": false`, e.g. Rosen events while its
 * database read failed): never kept, so the next call asks again instead of serving an empty list.
 */
function notReady(text: string): boolean {
  return text.length < 2000 && /"ready"\s*:\s*false|"loadedAt"\s*:\s*null/.test(text);
}
