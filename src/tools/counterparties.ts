/**
 * Tools of 0.8.0 for following money between addresses. They were written after an agent profiled
 * an exchange wallet by downloading its whole history through the API (1 079 calls, 1.13 GB,
 * 18 Dec 2026). The tools are: who an address deals with, links between several addresses (or with
 * a list such as oracle operators), and an address's history filtered by direction, counterparty,
 * amount or token.
 *
 * All of them read ErgoScan's short address card, /v1/addresses/{a}, 100 transactions a call
 * (~70 KB), not full transactions (~1 MB per 100). For each transaction the card gives:
 * - the address's ERG and token change;
 * - the kind (received / sent / intra);
 * - the other side: on a received one `from` = up to two senders and `to` = the address; on a sent
 *   one `from` = the address and `to` = up to two receivers; an intra one has the address on both.
 * A batch with many parties therefore counts its first two; the answers say so. Inputs of other
 * owners spent together with the address's are not in the card.
 */

import { erg, isoTime, link, units, usd } from "../api.js";
import { meaningBrief, resolveWindow } from "./chain.js";
import { TokenBook } from "./explain-transaction.js";
import { ArgumentError, arr, compact, intString, num, obj, str, type Tool, type ToolContext } from "./types.js";

// As in chain.ts (not imported: chain.ts imports this module, and schemas are built at load time).
const ADDRESS = "^\\s*[1-9A-HJ-NP-Za-km-z]{30,5000}\\s*$";
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{30,5000}$/;
const MINER_FEE =
  "2iHkR7CWvD1R4j1yZg5bkeDRQavjAaVPeTDFGGLZduHyfWMuYpmhHocX8GJoaieTx78FntzJbCBVL6rf96ocJoZdmWBL2fci7NqWgAirppPQmZ7fN9V6z13Ay6brPriBKYqLp1bT2Fk4FkFLCfdPpe";
const PAGE = 100;
const ZERO_ID = "0".repeat(64);
/** Time a scan may take inside one tool call (the call itself is cut at 45 s). */
export const SCAN_TIME_MS = 30_000;
/** Transactions a filtered history reads per call. */
export const FILTER_SCAN_MAX = 500;
const SHOW_ADDRESS_MAX = 120;
const PARTY_NOTE =
  "Each transaction lists at most two other addresses per side (a batch with more counts its first two); ERG is the amount of the transactions with them, not each one's own share when several sent together.";

export interface ActToken {
  tokenId: string;
  amount: bigint;
  name: string | null;
  decimals: number | null;
}

export interface ActRow {
  id: string;
  height: number;
  ts: number | null;
  confirmations: number | null;
  kind: string;
  nano: bigint;
  tokens: ActToken[];
  from: string[];
  to: string[];
  meaning: unknown;
  fee: string | null;
  ergUsd: number | null;
}

export interface Scan {
  rows: ActRow[];
  scanned: number;
  /** The window (or the whole history) was read to its oldest transaction. */
  complete: boolean;
  stoppedBy: "end" | "window" | "limit" | "time" | "enough" | "error";
  /** Why the API stopped answering mid-scan (what was read is kept). */
  error?: string;
  /** Keyset cursor to go on from (older than the last row read). */
  resume: string | null;
}

/** Keyset cursor that starts at the newest transaction at or below `toHeight`. */
export function cursorAtHeight(toHeight: number): string {
  return `${toHeight + 1}:${ZERO_ID}`;
}

function rowOf(t: Record<string, unknown>, a: Record<string, unknown>): ActRow | null {
  const id = str(t.id);
  const height = num(t.inclusionHeight);
  if (!id || height == null) return null;
  const parties = (v: unknown) => arr(v).map((x) => str(x)).filter((x): x is string => !!x && x !== MINER_FEE);
  return {
    id,
    height,
    ts: num(t.timestamp),
    confirmations: num(t.numConfirmations),
    kind: str(a.kind) ?? "other",
    nano: BigInt(intString(a.erg) ?? "0"),
    tokens: arr(a.tokens)
      .map(obj)
      .map((x) => ({ tokenId: (str(x.tokenId) ?? "").toLowerCase(), amount: BigInt(intString(x.amount) ?? "0"), name: str(x.name), decimals: num(x.decimals) }))
      .filter((x) => x.tokenId && x.amount !== 0n),
    from: parties(a.from),
    to: parties(a.to),
    meaning: t.meaning,
    fee: intString(t.fee),
    ergUsd: num(obj(t.priceThen).ergUsd),
  };
}

/**
 * Reads an address's transactions newest first from the short card, inside a height window, until
 * `maxTx` were read, the window or history ends, time runs out, or `enough(rows)` says stop.
 */
export async function scanActivity(
  api: ToolContext["api"],
  address: string,
  opts: {
    fromHeight: number | null;
    toHeight: number | null;
    cursor?: string | null;
    maxTx: number;
    deadline: number;
    signal: AbortSignal;
    enough?: (rows: ActRow[]) => boolean;
  },
): Promise<Scan> {
  let cursor: string | null = opts.cursor ?? (opts.toHeight != null ? cursorAtHeight(opts.toHeight) : null);
  const rows: ActRow[] = [];
  let scanned = 0;
  for (;;) {
    if (scanned >= opts.maxTx) return { rows, scanned, complete: false, stoppedBy: "limit", resume: cursor };
    if (scanned > 0 && Date.now() > opts.deadline) return { rows, scanned, complete: false, stoppedBy: "time", resume: cursor };
    let page: Record<string, unknown>;
    try {
      page = obj(
        await api.get(
          `/v1/addresses/${encodeURIComponent(address)}`,
          { txLimit: Math.min(PAGE, opts.maxTx - scanned), boxLimit: 0, tokens: 0, txCursor: cursor ?? undefined },
          { signal: opts.signal },
        ),
      );
    } catch (error) {
      // A budget or an API error after some pages: keep what was read and say why it stopped.
      if (scanned === 0 || opts.signal.aborted) throw error;
      return { rows, scanned, complete: false, stoppedBy: "error", error: error instanceof Error ? error.message.slice(0, 200) : String(error), resume: cursor };
    }
    const act = obj(page.activity);
    const txs = arr(page.recentTxs).map(obj);
    const pag = obj(obj(page.pagination).txs);
    const more = pag.hasMore === true;
    for (let i = 0; i < txs.length; i++) {
      const row = rowOf(txs[i]!, obj(act[str(txs[i]!.id) ?? ""]));
      if (!row) continue;
      if (opts.fromHeight != null && row.height < opts.fromHeight) return { rows, scanned, complete: true, stoppedBy: "window", resume: null };
      scanned++;
      rows.push(row);
      cursor = `${row.height}:${row.id}`;
      if (opts.enough?.(rows)) {
        const last = i === txs.length - 1 && !more;
        return { rows, scanned, complete: last, stoppedBy: "enough", resume: last ? null : cursor };
      }
    }
    if (!more || !txs.length) return { rows, scanned, complete: true, stoppedBy: "end", resume: null };
    cursor = str(pag.nextCursor) ?? cursor;
  }
}

// ── names ──

type Names = Map<string, { name: string | null; owner: string | null }>;

async function namesBook(api: ToolContext["api"], signal: AbortSignal): Promise<Names> {
  const book = await api.get("/v1/names/book", undefined, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>);
  const out: Names = new Map();
  for (const i of arr(book.items).map(obj)) {
    const a = str(i.address);
    if (a) out.set(a, { name: str(i.name), owner: str(obj(i.project).name) });
  }
  return out;
}

/** An address for the answer: full up to 120 characters (a contract's is often 600+), with its name. */
function shown(address: string, names: Names): Record<string, unknown> {
  const n = names.get(address);
  const long = address.length > SHOW_ADDRESS_MAX;
  return compact({
    address: long ? `${address.slice(0, 24)}…${address.slice(-8)}` : address,
    addressCut: long ? true : null,
    name: n?.name ?? null,
    owner: n?.owner ?? null,
    kind: address.startsWith("9") && address.length === 51 ? "wallet" : "contract",
    link: long ? null : link("address", address),
  });
}

// ── aggregation ──

export interface Party {
  address: string;
  txsIn: number;
  txsOut: number;
  txs: number;
  ergIn: bigint;
  ergOut: bigint;
  first: number | null;
  last: number | null;
}

/** Per other address: transactions where it paid the address (in), was paid by it (out), either (txs). */
export function aggregate(rows: ActRow[]): Map<string, Party> {
  const out = new Map<string, Party>();
  const party = (a: string): Party => {
    let p = out.get(a);
    if (!p) {
      p = { address: a, txsIn: 0, txsOut: 0, txs: 0, ergIn: 0n, ergOut: 0n, first: null, last: null };
      out.set(a, p);
    }
    return p;
  };
  for (const r of rows) {
    const seen = new Set<string>();
    // The address itself is on its own side of each row; callers drop it by name.
    if (r.kind === "received") {
      for (const a of r.from) {
        const p = party(a);
        p.txsIn++;
        p.ergIn += r.nano > 0n ? r.nano : 0n;
        seen.add(a);
      }
    } else if (r.kind === "sent") {
      for (const a of r.to) {
        const p = party(a);
        p.txsOut++;
        p.ergOut += r.nano < 0n ? -r.nano : 0n;
        seen.add(a);
      }
    }
    for (const a of seen) {
      const p = party(a);
      p.txs++;
      if (r.ts != null) {
        p.first = p.first == null ? r.ts : Math.min(p.first, r.ts);
        p.last = p.last == null ? r.ts : Math.max(p.last, r.ts);
      }
    }
  }
  return out;
}

const signedErg = (nano: bigint) => {
  const e = erg(nano);
  return e.startsWith("-") ? e : `+${e}`;
};

function scannedView(scan: Scan): Record<string, unknown> {
  const rows = scan.rows;
  return compact({
    transactions: scan.scanned,
    complete: scan.complete,
    stoppedBy: scan.complete ? null : scan.stoppedBy,
    error: scan.error ?? null,
    newest: rows.length ? isoTime(rows[0]!.ts) : null,
    oldest: rows.length ? isoTime(rows[rows.length - 1]!.ts) : null,
    oldestHeight: rows.length ? rows[rows.length - 1]!.height : null,
  });
}

// ── address_counterparties ──

const TOP = 15;

const addressCounterparties: Tool = {
  name: "address_counterparties",
  title: "Who an Ergo address deals with",
  description:
    "Profile of the other addresses one Ergo address deals with, from its recent transactions (up to 1000, or a height/time window): top senders and receivers with transaction counts and ERG, addresses in a large share of its transactions, and how many counterparties are seen once. Use it to tell an exchange or service wallet from a person, or to find who funds or is paid by an address, without paging its history.",
  inputSchema: {
    type: "object",
    properties: {
      address: { type: "string", description: "Ergo address (base58).", pattern: ADDRESS },
      max_transactions: { type: "integer", description: "Newest transactions to read (50–1000, default 500).", minimum: 50, maximum: 1000 },
      from_height: { type: "integer", description: "Only transactions in this block or later.", minimum: 0, maximum: 100000000 },
      to_height: { type: "integer", description: "Only transactions in this block or earlier.", minimum: 0, maximum: 100000000 },
      from_time: { type: "string", description: "Only transactions at or after this UTC time, e.g. \"2026-12-01\".", maxLength: 40 },
      to_time: { type: "string", description: "Only transactions at or before this UTC time.", maxLength: 40 },
    },
    required: ["address"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const address = String(args.address).trim();
    const maxTx = (args.max_transactions as number | undefined) ?? 500;
    const win = await resolveWindow(args, api, signal);
    if (win.message) return compact({ address, window: win.window, message: win.message, link: link("address", address) });
    const scan = await scanActivity(api, address, { fromHeight: win.fromHeight, toHeight: win.toHeight, maxTx, deadline: Date.now() + SCAN_TIME_MS, signal });
    const names = await namesBook(api, signal);
    const parties = [...aggregate(scan.rows).values()].filter((p) => p.address !== address);
    const kinds = { received: 0, sent: 0, self: 0, other: 0 };
    let ergIn = 0n;
    let ergOut = 0n;
    for (const r of scan.rows) {
      if (r.kind === "received") kinds.received++;
      else if (r.kind === "sent") kinds.sent++;
      else if (r.kind === "intra") kinds.self++;
      else kinds.other++;
      if (r.nano > 0n) ergIn += r.nano;
      else ergOut -= r.nano;
    }
    const view = (p: Party, side: "in" | "out" | "any") =>
      compact({
        ...shown(p.address, names),
        txs: side === "in" ? p.txsIn : side === "out" ? p.txsOut : p.txs,
        erg: side === "in" ? erg(p.ergIn) : side === "out" ? erg(p.ergOut) : null,
        share: side === "any" && scan.scanned ? Math.round((p.txs / scan.scanned) * 1000) / 10 : null,
        first: isoTime(p.first),
        last: isoTime(p.last),
      });
    const by = (key: (p: Party) => number, erg2: (p: Party) => bigint) => (a: Party, b: Party) =>
      key(b) - key(a) || (erg2(b) > erg2(a) ? 1 : erg2(b) < erg2(a) ? -1 : 0);
    const senders = parties.filter((p) => p.txsIn > 0).sort(by((p) => p.txsIn, (p) => p.ergIn));
    const receivers = parties.filter((p) => p.txsOut > 0).sort(by((p) => p.txsOut, (p) => p.ergOut));
    const recurringMin = Math.max(3, Math.ceil(scan.scanned * 0.2));
    const recurring = parties.filter((p) => p.txs >= recurringMin).sort(by((p) => p.txs, () => 0n));
    const oldest = scan.rows.length ? scan.rows[scan.rows.length - 1]!.height : null;
    return compact({
      address: shown(address, names),
      window: win.fromHeight != null || win.toHeight != null ? compact({ fromHeight: win.fromHeight, toHeight: win.toHeight }) : null,
      scanned: scannedView(scan),
      summary: {
        transactions: scan.scanned,
        received: kinds.received,
        sent: kinds.sent,
        self: kinds.self,
        other: kinds.other || null,
        ergReceived: erg(ergIn),
        ergSent: erg(ergOut),
        counterparties: parties.length,
        senders: senders.length,
        receivers: receivers.length,
        seenOnce: parties.filter((p) => p.txs === 1).length,
      },
      senders: senders.slice(0, TOP).map((p) => view(p, "in")),
      receivers: receivers.slice(0, TOP).map((p) => view(p, "out")),
      recurring: recurring.slice(0, 10).map((p) => view(p, "any")),
      nextCall:
        !scan.complete && oldest != null
          ? { tool: "address_counterparties", arguments: compact({ address, max_transactions: maxTx, from_height: win.fromHeight, to_height: Math.max(0, oldest - 1) }) }
          : null,
      notes: [
        PARTY_NOTE,
        scan.complete ? null : `Read the newest ${scan.scanned} transactions of the window; nextCall reads the older ones (counted separately).`,
      ].filter(Boolean),
      link: address.length <= SHOW_ADDRESS_MAX ? link("address", address) : null,
    });
  },
};

// ── common_counterparties ──

export function addressList(text: string, max: number, field: string): string[] {
  const list = [...new Set(text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
  for (const a of list) if (!ADDRESS_RE.test(a)) throw new ArgumentError(`${field}: "${a.slice(0, 20)}…" is not an Ergo address.`);
  if (list.length > max) throw new ArgumentError(`${field}: at most ${max} addresses.`);
  return list;
}

/** Transfers between two addresses, from both histories read (each transaction once, by id). */
export function directLink(a: string, rowsA: ActRow[], b: string, rowsB: ActRow[]): Record<string, unknown> | null {
  const seen = new Map<string, { aToB: boolean; ts: number | null }>();
  const take = (r: ActRow, other: string, otherPays: boolean) => {
    if (seen.has(r.id)) return;
    if (r.kind === "received" && r.from.includes(other)) seen.set(r.id, { aToB: otherPays, ts: r.ts });
    else if (r.kind === "sent" && r.to.includes(other)) seen.set(r.id, { aToB: !otherPays, ts: r.ts });
  };
  for (const r of rowsA) take(r, b, false);
  for (const r of rowsB) take(r, a, true);
  if (!seen.size) return null;
  const all = [...seen.values()];
  const times = all.map((v) => v.ts).filter((t): t is number => t != null);
  return {
    txs: seen.size,
    aSentToB: all.filter((v) => v.aToB).length || null,
    bSentToA: all.filter((v) => !v.aToB).length || null,
    first: times.length ? isoTime(Math.min(...times)) : null,
    last: times.length ? isoTime(Math.max(...times)) : null,
  };
}

const commonCounterparties: Tool = {
  name: "common_counterparties",
  title: "Links between Ergo addresses",
  description:
    "Links between several Ergo addresses (2–10) from their recent transactions: direct transfers between them, other addresses that deal with two or more of them (a shared exchange deposit, funder or payee), and, with `match`, which addresses of a second list (e.g. oracle operators or known wallets, up to 100) appear among their counterparties. For investigations of a cluster of addresses.",
  inputSchema: {
    type: "object",
    properties: {
      addresses: { type: "string", description: "2–10 Ergo addresses, separated by commas or spaces.", maxLength: 10000 },
      match: { type: "string", description: "Optional list of up to 100 addresses to look for among their counterparties, separated by commas or spaces.", maxLength: 70000 },
      max_transactions: { type: "integer", description: "Newest transactions read per address (20–500, default 200).", minimum: 20, maximum: 500 },
    },
    required: ["addresses"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const list = addressList(String(args.addresses), 10, "addresses");
    if (list.length < 2) throw new ArgumentError("addresses: give at least 2.");
    const match = args.match != null ? addressList(String(args.match), 100, "match") : [];
    const maxTx = (args.max_transactions as number | undefined) ?? 200;
    const end = Date.now() + SCAN_TIME_MS;
    const per = new Map<string, Map<string, Party>>();
    const rowsOf = new Map<string, ActRow[]>();
    const scanned: Record<string, unknown>[] = [];
    const names = await namesBook(api, signal);
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      // An equal share of the time left for each address still to read.
      const deadline = Date.now() + Math.max(1000, (end - Date.now()) / (list.length - i));
      const scan = await scanActivity(api, a, { fromHeight: null, toHeight: null, maxTx, deadline, signal });
      per.set(a, aggregate(scan.rows));
      rowsOf.set(a, scan.rows);
      scanned.push(compact({ ...shown(a, names), ...scannedView(scan) }));
    }
    const inList = new Set(list);
    const direct: Record<string, unknown>[] = [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const link = directLink(list[i]!, rowsOf.get(list[i]!)!, list[j]!, rowsOf.get(list[j]!)!);
        if (link) direct.push(compact({ a: shown(list[i]!, names).address, b: shown(list[j]!, names).address, ...link }));
      }
    }
    const shared = new Map<string, { with: { address: string; p: Party }[] }>();
    for (const [a, parties] of per) {
      for (const p of parties.values()) {
        if (inList.has(p.address)) continue;
        const s = shared.get(p.address) ?? { with: [] };
        s.with.push({ address: a, p });
        shared.set(p.address, s);
      }
    }
    const withView = (w: { address: string; p: Party }) =>
      compact({ address: shown(w.address, names).address, txs: w.p.txs, theySent: w.p.txsIn || null, theyReceived: w.p.txsOut || null, first: isoTime(w.p.first), last: isoTime(w.p.last) });
    const sharedRows = [...shared.entries()]
      .filter(([, s]) => s.with.length >= 2)
      .sort((x, y) => y[1].with.length - x[1].with.length || y[1].with.reduce((n, w) => n + w.p.txs, 0) - x[1].with.reduce((n, w) => n + w.p.txs, 0))
      .slice(0, 20)
      .map(([addr, s]) => compact({ ...shown(addr, names), addresses: s.with.length, with: s.with.map(withView) }));
    const matches = match
      .filter((m) => shared.has(m) || inList.has(m))
      .map((m) => compact({ ...shown(m, names), inList: inList.has(m) ? true : null, with: (shared.get(m)?.with ?? []).map(withView) }));
    return compact({
      scanned,
      direct,
      shared: sharedRows,
      sharedCount: [...shared.values()].filter((s) => s.with.length >= 2).length,
      match: match.length ? { looked: match.length, found: matches.length, matches } : null,
      notes: [
        PARTY_NOTE,
        "Only the newest transactions of each address are read (see scanned); an older link can be missing. address_counterparties with a time window reads further back.",
      ],
    });
  },
};

// ── address_transactions filters ──

export function hasHistoryFilter(args: Record<string, unknown>): boolean {
  return args.direction != null || args.counterparty != null || args.min_erg != null || args.token_id != null;
}

const KIND_OF: Record<string, string> = { in: "received", out: "sent", self: "intra" };

/** address_transactions with direction / counterparty / min_erg / token_id: reads up to 500 transactions. */
export async function filteredHistory(
  args: Record<string, unknown>,
  { api, signal }: Pick<ToolContext, "api" | "signal">,
  q: { address: string; limit: number; cursor: string | undefined; fromHeight: number | null; toHeight: number | null },
): Promise<Record<string, unknown>> {
  const kind = args.direction != null ? KIND_OF[String(args.direction)] : null;
  const counterparty = args.counterparty != null ? String(args.counterparty).trim() : null;
  const tokenId = args.token_id != null ? String(args.token_id).toLowerCase() : null;
  const minNano = args.min_erg != null ? BigInt(Math.round(Number(args.min_erg) * 1e6)) * 1000n : null;
  const keep = (r: ActRow) =>
    (kind == null || r.kind === kind) &&
    (counterparty == null || r.from.includes(counterparty) || r.to.includes(counterparty)) &&
    (minNano == null || (r.nano < 0n ? -r.nano : r.nano) >= minNano) &&
    (tokenId == null || r.tokens.some((t) => t.tokenId === tokenId));
  let found = 0;
  const scan = await scanActivity(api, q.address, {
    fromHeight: q.fromHeight,
    toHeight: q.toHeight,
    cursor: q.cursor ?? null,
    maxTx: FILTER_SCAN_MAX,
    deadline: Date.now() + SCAN_TIME_MS,
    signal,
    enough: (rows) => {
      if (keep(rows[rows.length - 1]!)) found++;
      return found >= q.limit;
    },
  });
  const book = new TokenBook();
  const items = scan.rows.filter(keep).map((r) => {
    for (const t of r.tokens) book.see({ tokenId: t.tokenId, name: t.name, decimals: t.decimals });
    return compact({
      id: r.id,
      height: r.height,
      time: isoTime(r.ts),
      confirmations: r.confirmations,
      change: {
        erg: signedErg(r.nano),
        tokens: r.tokens.map((t) => {
          const s = t.decimals ? units(t.amount, t.decimals) : t.amount.toString();
          return compact({ tokenId: t.tokenId, name: t.name, amount: s.startsWith("-") ? s : `+${s}`, rawUnits: t.decimals == null ? true : null });
        }),
      },
      changeUsdThen: r.ergUsd != null ? usd(r.nano, r.ergUsd) : null,
      meaning: meaningBrief(r.meaning, book),
      from: r.from.length ? r.from.map((a) => (a.length > SHOW_ADDRESS_MAX ? `${a.slice(0, 24)}…${a.slice(-8)}` : a)) : null,
      to: r.to.length ? r.to.map((a) => (a.length > SHOW_ADDRESS_MAX ? `${a.slice(0, 24)}…${a.slice(-8)}` : a)) : null,
      feeErg: r.fee ? erg(r.fee) : null,
      link: link("tx", r.id),
    });
  });
  const filter = compact({ direction: args.direction, counterparty, min_erg: args.min_erg, token_id: tokenId });
  return compact({
    address: q.address,
    filter,
    window: q.fromHeight != null || q.toHeight != null ? compact({ fromHeight: q.fromHeight, toHeight: q.toHeight }) : null,
    scanned: scannedView(scan),
    transactions: items,
    nextCall: scan.resume
      ? {
          tool: "address_transactions",
          arguments: compact({ address: q.address, limit: q.limit, cursor: scan.resume, ...filter, from_height: q.fromHeight }),
        }
      : null,
    message: items.length ? null : scan.complete ? "No transaction of this address matches the filter." : "None among the transactions read; nextCall reads older ones.",
    notes: counterparty ? [PARTY_NOTE] : null,
    link: q.address.length <= SHOW_ADDRESS_MAX ? link("address", q.address) : null,
  });
}

export const COUNTERPARTY_TOOLS: Tool[] = [addressCounterparties, commonCounterparties];
