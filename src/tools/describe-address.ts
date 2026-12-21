/**
 * Describe one Ergo address: balance, tag, activity, latest transactions, storage rent.
 * Port of ergoscan-address/scripts/address_report.py (github.com/ergoscan/skills): same calls, same JSON.
 *
 * Calls (all GET):
 *   /v1/addresses/{address}/balance/total        confirmed, pending and total ERG and tokens
 *   /v1/addresses/{address}?activity=0           name tag, first and last activity, tx count
 *   /v1/addresses/{address}/transactions?limit=N latest transactions with their plain-words meaning
 *   /v1/addresses/{address}/rent-due             storage rent: blocks until the oldest box is due
 *   /v1/tokens/{id}?market=0                     names of unnamed tokens, at most `tokenLookups`
 *
 * Amounts stay exact: integers in base units plus a decimal string from the token's decimals.
 */

import { ApiError, erg, link, units } from "../api.js";
import type { Api } from "../api.js";

const BLOCKS_PER_DAY = 720; // two-minute blocks
export const TXS_MAX = 100;
export const TXS_DEFAULT = 10;
export const TOKEN_LOOKUPS_DEFAULT = 10;
/** Above this many transactions the oldest page is a deep, slow read: the first funder is skipped. */
export const FIRST_FUNDER_MAX_TXS = 5000;

export interface DescribeAddressOptions {
  /** Latest transactions to list (default 10, clamped to 0..100; 0 skips the history call). */
  txs?: number;
  /** Unnamed tokens to look up by id (default 10, at least 0). */
  tokenLookups?: number;
  /**
   * The additions of 0.6.0 (default true): who sent the first coins (one more call, skipped above
   * FIRST_FUNDER_MAX_TXS) and the ids of pending transactions. false gives address_report.py's shape.
   */
  additions?: boolean;
  signal?: AbortSignal;
}

type Obj = Record<string, unknown>;

// ── Python semantics of the original, on JSON values ──

/** Python truthiness. */
function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string" || Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

function asObj(v: unknown): Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
}

function asList(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function has(o: Obj, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key);
}

/** dict.get(key, fallback). */
function get(o: Obj, key: string, fallback: unknown = null): unknown {
  return has(o, key) && o[key] !== undefined ? o[key] : fallback;
}

/** dict[key]: a missing key is an error, as in Python. */
function need(o: Obj, key: string): unknown {
  if (!has(o, key) || o[key] === undefined) throw new TypeError(`API answer has no "${key}"`);
  return o[key];
}

/** `a or b`. */
function or(a: unknown, b: unknown): unknown {
  return truthy(a) ? a : b;
}

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

/** str(value) for JSON scalars. */
function pyStr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

const NOT_PRINTABLE = /^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]$/u;

/** repr(value): Python quoting and escapes for strings, str() for the rest. */
function pyRepr(v: unknown): string {
  if (typeof v !== "string") return pyStr(v);
  const quote = v.includes("'") && !v.includes('"') ? '"' : "'";
  const hex = (n: number, width: number) => n.toString(16).padStart(width, "0");
  let out = quote;
  for (const ch of v) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === quote || ch === "\\") out += `\\${ch}`;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (cp < 0x20 || cp === 0x7f) out += `\\x${hex(cp, 2)}`;
    else if (cp > 0x7f && NOT_PRINTABLE.test(ch)) {
      out += cp <= 0xff ? `\\x${hex(cp, 2)}` : cp <= 0xffff ? `\\u${hex(cp, 4)}` : `\\U${hex(cp, 8)}`;
    } else out += ch;
  }
  return out + quote;
}

/** Python str ordering: by code point (JS `<` compares UTF-16 units). */
function cmpStr(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    if (x >= 0xd800 && y >= 0xd800) {
      // Surrogates (code points above U+FFFF) sort after U+E000..U+FFFF.
      x += x >= 0xe000 ? -0x800 : 0x2000;
      y += y >= 0xe000 ? -0x800 : 0x2000;
    }
    return x - y;
  }
  return a.length - b.length;
}

/** round(x, 1): decided on the float's exact value, exact ties to even. */
function round1(x: number): number {
  // Only odd multiples of 0.25 are exact ties at one decimal; toFixed would round them up.
  if (Number.isInteger(x * 4) && !Number.isInteger(x * 2)) {
    const n = Math.floor(x * 10);
    return (n % 2 === 0 ? n : n + 1) / 10;
  }
  return Number(x.toFixed(1));
}

/** ISO time (UTC, whole seconds) of a millisecond timestamp; null for a missing or zero one. */
function iso(ms: unknown): string | null {
  if (!truthy(ms) || typeof ms !== "number") return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Object with own keys set safely (an API string such as "__proto__" stays a plain key). */
function record(entries: Iterable<[string, unknown]>): Obj {
  const out: Obj = {};
  for (const [key, value] of entries) {
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

// ── Report ──

interface TokenFact {
  name: unknown;
  decimals: unknown;
}

interface TokenRow extends Obj {
  tokenId: string;
  name: unknown;
  decimals: unknown;
  amount: string;
  display: string;
  link: string;
}

function tokenRows(tokens: unknown[], names: Map<string, TokenFact>): TokenRow[] {
  const rows: TokenRow[] = [];
  for (const raw of tokens) {
    const t = asObj(raw);
    const tokenId = pyStr(need(t, "tokenId"));
    const fact = names.get(tokenId);
    const name = or(get(t, "name"), fact?.name ?? null);
    const own = get(t, "decimals");
    const decimals = isInt(own) ? own : (fact?.decimals ?? null);
    const amount = need(t, "amount");
    rows.push({
      tokenId,
      name,
      decimals,
      amount: pyStr(amount),
      display: typeof decimals === "number" ? units(amount as string | number, decimals) : pyStr(amount),
      link: link("token", tokenId),
    });
  }
  // Named tokens first, then by id: there is no common unit to rank different tokens by size.
  const lower = (r: TokenRow) => (truthy(r.name) ? String(r.name) : "").toLowerCase();
  rows.sort(
    (a, b) =>
      Number(a.name === null) - Number(b.name === null) ||
      cmpStr(lower(a), lower(b)) ||
      cmpStr(a.tokenId, b.tokenId),
  );
  return rows;
}

function count(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (!isInt(value)) throw new Error(`${name} must be an integer, got ${JSON.stringify(value)}`);
  return value;
}

/**
 * The JSON of `address_report.py <address> --format json`.
 * A bad address or option throws an Error; a failed balance, activity, history or rent call throws
 * its ApiError (the script prints `error.asJson()` then). Failed token lookups are skipped.
 */
export async function describeAddress(api: Api, address: string, opts: DescribeAddressOptions = {}): Promise<Obj> {
  if (typeof address !== "string") throw new Error("address must be a string");
  const addr = address.trim();
  // The script accepts str.isalnum(); non-ASCII letters would only fail later in the URL.
  if (!/^[0-9A-Za-z]+$/.test(addr)) throw new Error("an Ergo address is base58 text");
  const txs = Math.max(0, Math.min(TXS_MAX, count(opts.txs, "txs", TXS_DEFAULT)));
  const tokenLookups = Math.max(0, count(opts.tokenLookups, "tokenLookups", TOKEN_LOOKUPS_DEFAULT));
  const signal = opts.signal;

  // Requests this report made (other tools may share `api`); a retried request counts once.
  let calls = 0;
  const call = async (path: string, query?: Record<string, number>): Promise<Obj> => {
    calls++;
    return asObj(await api.get(path, query, { signal }));
  };

  // Independent reads: at once (the API answers each in its own time; one slow one no longer adds up).
  const [balance, showcase, history, rent] = await Promise.all([
    call(`/v1/addresses/${addr}/balance/total`),
    call(`/v1/addresses/${addr}`, { activity: 0 }),
    txs ? call(`/v1/addresses/${addr}/transactions`, { limit: txs }) : Promise.resolve({ items: [] } as Obj),
    call(`/v1/addresses/${addr}/rent-due`),
  ]);

  const confirmed = asObj(or(get(balance, "confirmed"), {}));
  const pending = asObj(or(get(balance, "unconfirmed"), {}));
  const names = new Map<string, TokenFact>();
  const unnamed: string[] = [];
  for (const raw of asList(or(get(confirmed, "tokens"), []))) {
    const t = asObj(raw);
    if (!truthy(get(t, "name"))) unnamed.push(pyStr(need(t, "tokenId")));
  }
  let lookups = 0;
  for (const tokenId of unnamed.slice(0, tokenLookups)) {
    lookups++;
    try {
      const card = await call(`/v1/tokens/${tokenId}`, { market: 0 });
      names.set(tokenId, { name: get(card, "name"), decimals: get(card, "decimals") });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    }
  }

  const recent: Obj[] = [];
  const actions = new Map<string, number>();
  for (const raw of asList(or(get(history, "items"), []))) {
    const item = asObj(raw);
    const meaning = asObj(or(get(item, "meaning"), {}));
    const action = get(meaning, "action");
    if (truthy(action)) actions.set(pyStr(action), (actions.get(pyStr(action)) ?? 0) + 1);
    const id = pyStr(need(item, "id"));
    recent.push({
      id,
      height: get(item, "inclusionHeight"),
      time: iso(get(item, "timestamp")),
      action,
      protocol: get(meaning, "protocol"),
      // Only when the API names it (since 0.8.1), so rows without one stay as address_report.py gives them.
      ...(truthy(get(meaning, "protocolName")) ? { protocolName: get(meaning, "protocolName") } : {}),
      confidence: truthy(meaning) ? get(meaning, "conf", "exact") : null,
      link: link("tx", id),
    });
  }

  const tagRaw = or(get(showcase, "name"), null);
  const tag = tagRaw === null ? null : asObj(tagRaw);
  const pages = asObj(or(get(asObj(or(get(showcase, "pagination"), {})), "txs"), {}));
  const blocks = get(rent, "blocksUntilRent");
  const tokens = tokenRows(asList(or(get(confirmed, "tokens"), [])), names);
  const notes: string[] = [];
  if (unnamed.length > tokenLookups) {
    notes.push(`${unnamed.length - tokenLookups} more token(s) without a name were not looked up.`);
  }
  // Address history always says truncated: true (it is one page); only the balance flag matters.
  if (truthy(get(balance, "truncated"))) {
    notes.push("The token list of this address was cut by the API: the token count may be higher.");
  }
  const rawUnits = tokens.filter((t) => t.decimals === null);
  if (rawUnits.length) notes.push(`${rawUnits.length} token(s) with unknown decimals are shown in raw units.`);
  const txTotal = get(pages, "total");
  // Who sent this address its first coins: the senders of its oldest transaction (cheap up to FIRST_FUNDER_MAX_TXS).
  let firstFunder: Obj | null = null;
  const additions = opts.additions !== false;
  if (additions && isInt(txTotal) && txTotal > 0 && txTotal <= FIRST_FUNDER_MAX_TXS) {
    try {
      const oldest = asObj(asList(or(get(await call(`/v1/addresses/${addr}/transactions`, { limit: 1, offset: txTotal - 1 }), "items"), []))[0] ?? {});
      const id = get(oldest, "id");
      if (truthy(id)) {
        // The API leaves inputs out when it cannot read them (too big, not filled yet): then the senders
        // are unknown, not "none".
        const inputs = asList(or(get(oldest, "inputs"), []));
        const senders = [...new Set(inputs.map((i) => get(asObj(i), "address")).filter((a): a is string => typeof a === "string" && a !== addr))];
        firstFunder = inputs.length
          ? {
              tx: pyStr(id),
              time: iso(get(oldest, "timestamp")),
              from: senders.slice(0, 3).map((a) => (a.length > 100 ? `${a.slice(0, 10)}…${a.slice(-6)} (contract)` : a)),
              fromCount: senders.length,
              selfStarted: senders.length === 0 ? true : null,
              link: link("tx", pyStr(id)),
            }
          : {
              tx: pyStr(id),
              time: iso(get(oldest, "timestamp")),
              note: "The senders of this transaction were not in the answer: explain_transaction shows them.",
              link: link("tx", pyStr(id)),
            };
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    }
  } else if (additions && isInt(txTotal) && txTotal > FIRST_FUNDER_MAX_TXS) {
    notes.push(`More than ${FIRST_FUNDER_MAX_TXS} transactions: the first funder is not looked up (address_transactions pages back through history).`);
  }
  const pendingList = asList(or(get(showcase, "mempoolTxs"), []))
    .slice(0, 10)
    .map((raw) => {
      const t = asObj(raw);
      const id = pyStr(get(t, "id"));
      return { id, action: get(asObj(or(get(t, "meaning"), {})), "action"), link: link("tx", id) };
    });
  const nano = get(confirmed, "nanoErgs");
  if (!truthy(txTotal) && !truthy(get(showcase, "firstTs")) && (nano === null || nano === "0" || nano === 0)) {
    notes.push("This address has never appeared on chain: no transactions, no balance.");
  }
  if (tag && get(tag, "current") === false) {
    notes.push(
      `The tag ${pyRepr(get(tag, "name"))} is historical (until ${pyStr(get(tag, "until"))}): say "was tagged as".`,
    );
  }

  const project = tag ? asObj(or(get(tag, "project"), {})) : {};
  const blocksInt = isInt(blocks);
  // Counter.most_common(): by count, ties in first-seen order (sort is stable).
  const recentActions = record([...actions.entries()].sort((a, b) => b[1] - a[1]));

  return {
    address: addr,
    kind: addr.startsWith("9") && addr.length === 51 ? "wallet" : "contract or script address",
    tag: tag
      ? {
          name: get(tag, "name"),
          kind: get(tag, "kind"),
          project: get(project, "name"),
          category: get(project, "category"),
          current: get(tag, "current", true),
          until: get(tag, "until"),
          source: get(tag, "fileUrl"),
        }
      : null,
    balance: {
      confirmedNanoErg: pyStr(get(confirmed, "nanoErgs", "0")),
      confirmedErg: erg(get(confirmed, "nanoErgs", 0) as string | number),
      pendingNanoErg: pyStr(get(pending, "nanoErgs", "0")),
      pendingErg: erg(get(pending, "nanoErgs", 0) as string | number),
      tokenCount: asList(or(get(confirmed, "tokens"), [])).length,
    },
    pendingTokens: tokenRows(asList(or(get(pending, "tokens"), [])), names),
    tokens,
    activity: {
      firstSeen: iso(get(showcase, "firstTs")),
      lastSeen: iso(get(showcase, "lastTs")),
      txCount: txTotal,
      pendingTxs: asList(or(get(showcase, "mempoolTxs"), [])).length,
      recentActions,
    },
    // Additions of 0.6.0, only when there is something to say (the rest keeps the shape of address_report.py).
    ...(additions && pendingList.length ? { pending: pendingList } : {}),
    ...(firstFunder ? { firstFunder } : {}),
    recent,
    storageRent: {
      blocksUntilRent: blocks,
      daysUntilRent: blocksInt ? round1(blocks / BLOCKS_PER_DAY) : null,
      meaning:
        blocks === 0
          ? "the oldest box is already due"
          : blocksInt
            ? "due within 90 days"
            : "nothing due within 90 days",
    },
    links: { address: link("address", addr), api: `${api.publicUrl}/v1/addresses/${addr}` },
    tokenLookups: lookups,
    apiCalls: calls,
    notes,
  };
}
