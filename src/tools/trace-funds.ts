/**
 * Follow ERG or a token box by box through Ergo transactions.
 * Port of ergoscan-trace/scripts/trace_funds.py (github.com/ergoscan/skills): same walk, same JSON.
 *
 * Forward: each output box is followed to the transaction that spent it.
 * Backward: each input box is followed to the transaction that made it.
 * The miner fee box is never followed; forward, change back to an input address is not followed
 * unless asked; the walk stops at wallets tagged as exchanges and at contracts; edges after a
 * transaction that merged other boxes are marked mixed. What the walk did not cover is in `limits`.
 */

import { ApiError, FEE_TREE, HEX64, erg, isP2pk, isoTime, link, short, units } from "../api.js";
import type { Api } from "../api.js";

export type TraceDirection = "forward" | "backward";

export interface TraceOptions {
  tx?: string;
  box?: string;
  direction?: TraceDirection;
  /** Transactions to walk away from the start (default 3, clamped to 1..8). */
  depth?: number;
  /** Boxes followed out of each transaction, largest first (default 3, clamped to 1..20). */
  perTx?: number;
  /** Boxes worth less than this many ERG are not followed (default "0"; ERG traces only). */
  minErg?: string;
  /** Follow only boxes holding this token; amounts are then that token's. */
  token?: string;
  /** Forward only: also follow outputs back to an input address. */
  followChange?: boolean;
  /** Also follow boxes held by contracts. */
  throughContracts?: boolean;
  /** Look up address name tags (default true); without them exchanges are not detected. */
  tags?: boolean;
  /** Hard budget of API calls (default 60, clamped to 1..100). */
  maxCalls?: number;
  signal?: AbortSignal;
}

export const TRACE_BOUNDS = {
  depth: { default: 3, min: 1, max: 8 },
  perTx: { default: 3, min: 1, max: 20 },
  maxCalls: { default: 60, min: 1, max: 100 },
} as const;

/** Funds inside an exchange cannot be followed on chain. */
const STOP_CATEGORIES = new Set<unknown>(["exchange"]);

interface Asset {
  tokenId?: string;
  amount?: string | number;
  name?: string | null;
  decimals?: unknown;
}

interface Box {
  boxId: string;
  value: string | number;
  ergoTree?: string | null;
  address?: string | null;
  assets?: Asset[] | null;
  transactionId?: string | null;
  outputTransactionId?: string | null;
  spentTransactionId?: string | null;
}

interface Tx {
  id: string;
  inclusionHeight?: number | null;
  timestamp?: number | null;
  inputs?: Box[] | null;
  outputs?: Box[] | null;
  meaning?: { action?: unknown; protocol?: unknown; actorName?: unknown; counterpartyName?: unknown } | null;
}

interface Tag {
  name: unknown;
  category: unknown;
  project: unknown;
  current: unknown;
}

type Json = Record<string, unknown>;

// ── Input checks (as the Python CLI: bad ids and amounts are errors, out-of-range counts are clamped) ──

function hex64(name: string, value: unknown): string {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!HEX64.test(v)) throw new Error(`${name}: not a 64-hex id: ${JSON.stringify(value)}`);
  return v;
}

function count(name: string, value: unknown, bounds: { default: number; min: number; max: number }): number {
  if (value === undefined || value === null) return bounds.default;
  const n = typeof value === "string" && /^\s*[+-]?\d+\s*$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n)) throw new Error(`${name} must be an integer, got ${JSON.stringify(value)}`);
  return Math.max(bounds.min, Math.min(bounds.max, n));
}

function flag(name: string, value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new Error(`${name} must be true or false, got ${JSON.stringify(value)}`);
  return value;
}

/** nanoERG of a decimal ERG string, truncated toward zero like int(Decimal(x) * 10**9). */
export function minErgToNano(text: string): bigint {
  const bad = () => new Error("minErg takes a non-negative number of ERG, such as 0.5");
  // Python's Decimal strips whitespace and drops every underscore before parsing.
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text.trim().replace(/_/g, ""));
  if (!m) throw bad();
  const [, sign = "", whole = "", frac = "", exp = "0"] = m;
  if (!whole && !frac) throw bad();
  const digits = (whole + frac).replace(/^0+/, "");
  if (!digits) return 0n;
  if (sign === "-") throw bad();
  const shift = Number(exp) - frac.length + 9;
  if (shift >= 0) return shift > 60 ? 10n ** 60n : BigInt(digits) * 10n ** BigInt(shift); // 1e60 nanoERG: more than all ERG
  if (-shift >= digits.length) return 0n;
  return BigInt(digits.slice(0, digits.length + shift));
}

// ── The walk ──

class Walk {
  readonly txs = new Map<string, Json>();
  readonly edges: Json[] = [];
  readonly ends: Json[] = [];
  readonly limits: string[] = [];
  /** Name tag per address; null = looked up, none. */
  readonly tagCache = new Map<string, Tag | null>();
  readonly cache = new Map<string, Tx>();
  boxStart = false;
  tokenName: string | null = null;
  tokenDecimals: number | null = null;
  calls = 0;

  constructor(
    private readonly api: Api,
    private readonly o: {
      tx: string | null;
      box: string | null;
      direction: TraceDirection;
      depth: number;
      perTx: number;
      minNano: bigint;
      token: string | null;
      followChange: boolean;
      throughContracts: boolean;
      tags: boolean;
      maxCalls: number;
      signal?: AbortSignal;
    },
  ) {}

  /** One counted API call (the budget counts calls of this walk only, not other tools sharing `api`). */
  private get<T>(path: string, query?: Record<string, number>): Promise<T> {
    this.calls++;
    return this.api.get<T>(path, query, { signal: this.o.signal });
  }

  budgetLeft(): boolean {
    return this.calls < this.o.maxCalls;
  }

  /** The transaction, or null when the budget is spent or the call failed (noted in limits). */
  async fetchTx(txId: string): Promise<Tx | null> {
    const cached = this.cache.get(txId);
    if (cached) return cached;
    if (!this.budgetLeft()) {
      this.limits.push(`call budget ${this.o.maxCalls} reached before tx ${short(txId)}`);
      return null;
    }
    let tx: Tx;
    try {
      tx = await this.get<Tx>(`/v1/transactions/${txId}`);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // Nothing read yet: the start itself is wrong, which is an error, not a partial trace.
      if (this.txs.size === 0 && this.edges.length === 0) throw error;
      this.limits.push(
        error.code === "time_limit"
          ? `time limit reached before tx ${short(txId)}`
          : `tx ${short(txId)} could not be read: ${error.code || error.status}`,
      );
      return null;
    }
    this.cache.set(txId, tx);
    const meaning = tx.meaning || {};
    const inputs = tx.inputs || [];
    this.txs.set(txId, {
      id: txId,
      height: tx.inclusionHeight ?? null,
      time: tx.timestamp ? isoTime(tx.timestamp) : null,
      inputs: inputs.length,
      inputOwners: new Set(inputs.map((b) => b.address ?? null)).size,
      action: meaning.action ?? null,
      protocol: meaning.protocol ?? null,
      actorName: meaning.actorName ?? null,
      counterpartyName: meaning.counterpartyName ?? null,
      link: link("tx", txId),
    });
    return tx;
  }

  /** The address's name tag ({name, category, project, current}) or null. One call per address, cached. */
  async tag(address: string | null | undefined): Promise<Tag | null> {
    if (!address || !this.o.tags) return null;
    if (this.tagCache.has(address)) return this.tagCache.get(address) ?? null;
    if (!this.budgetLeft()) return null;
    let card: { name?: Json | null };
    try {
      card = await this.get(`/v1/addresses/${address}`, { activity: 0 });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      this.tagCache.set(address, null);
      return null;
    }
    const raw = card.name || null;
    let tag: Tag | null = null;
    if (raw && raw.name) {
      const project = (raw.project || {}) as Json;
      tag = {
        name: raw.name,
        category: project.category ?? null,
        project: project.name ?? null,
        current: Object.prototype.hasOwnProperty.call(raw, "current") ? raw.current ?? null : true,
      };
    }
    this.tagCache.set(address, tag);
    return tag;
  }

  amount(box: Box): bigint {
    if (this.o.token) {
      let sum = 0n;
      for (const a of box.assets || []) if (a.tokenId === this.o.token) sum += BigInt(a.amount ?? 0);
      return sum;
    }
    return BigInt(box.value);
  }

  showAmount(amount: bigint): string {
    if (this.o.token) {
      const shown = this.tokenDecimals !== null ? units(amount, this.tokenDecimals) : amount.toString();
      return `${shown} ${this.tokenName || `units of ${short(this.o.token)}`}`;
    }
    return `${erg(amount)} ERG`;
  }

  learnToken(box: Box): void {
    if (!this.o.token || (this.tokenName && this.tokenDecimals !== null)) return;
    for (const a of box.assets || []) {
      if (a.tokenId !== this.o.token) continue;
      this.tokenName = this.tokenName || (a.name ?? null);
      if (this.tokenDecimals === null && typeof a.decimals === "number" && Number.isInteger(a.decimals)) {
        this.tokenDecimals = a.decimals;
      }
    }
  }

  /** Boxes worth following, largest first, and notes on what was left out. */
  pick(tx: Tx, boxes: Box[]): { keep: Box[]; notes: string[] } {
    const o = this.o;
    const inputs = new Set((tx.inputs || []).map((b) => b.address ?? null));
    const notes: string[] = [];
    let keep: Box[] = [];
    let small = 0;
    let change = 0;
    for (const box of boxes) {
      this.learnToken(box);
      if (box.ergoTree === FEE_TREE) continue;
      if (o.token && this.amount(box) === 0n) continue;
      if (!o.token && BigInt(box.value) < o.minNano) {
        small++;
        continue;
      }
      if (o.direction === "forward" && !o.followChange && inputs.has(box.address ?? null)) {
        change++;
        this.ends.push(this.end(box, "change back to the sender (not followed)"));
        continue;
      }
      keep.push(box);
    }
    // Stable sort, largest first (as Python's sort(reverse=True): equal amounts keep their order).
    keep.sort((x, y) => {
      const a = this.amount(x);
      const b = this.amount(y);
      return a < b ? 1 : a > b ? -1 : 0;
    });
    const id = short(String(tx.id));
    if (small) notes.push(`tx ${id}: ${small} box(es) under --min-erg not followed`);
    if (keep.length > o.perTx) {
      notes.push(`tx ${id}: ${keep.length - o.perTx} smaller box(es) not followed (--per-tx ${o.perTx})`);
      keep = keep.slice(0, o.perTx);
    }
    if (change) notes.push(`tx ${id}: ${change} change box(es) back to the sender not followed`);
    return { keep, notes };
  }

  end(box: Box, reason: string): Json {
    return {
      boxId: box.boxId,
      address: box.address ?? null,
      reason,
      valueNano: String(box.value),
      amount: this.showAmount(this.amount(box)),
      boxTokens: (box.assets || []).slice(0, 3).map((a) => a.name || short(a.tokenId)),
      link: link("box", box.boxId),
    };
  }

  private stopEnd(box: Box, tag: Tag): Json {
    return this.end(box, `${String(tag.category)}: ${String(tag.name)} (funds inside it cannot be followed on chain)`);
  }

  async run(): Promise<void> {
    const o = this.o;
    const forward = o.direction === "forward";
    let startTx: string | null = o.tx;
    if (o.box) {
      // Read even when the budget is 1 (it is counted, as in Python); a start box that cannot be read throws.
      const box = await this.get<Box>(`/v1/boxes/${o.box}`);
      this.learnToken(box);
      if (forward) {
        if (!box.spentTransactionId) {
          this.ends.push(this.end(box, "unspent"));
          return;
        }
        const tag = isP2pk(box.ergoTree) ? await this.tag(box.address) : null;
        if (tag && STOP_CATEGORIES.has(tag.category)) {
          this.ends.push(this.stopEnd(box, tag));
          return;
        }
        // Forward from a box: the walk starts in the transaction that spent it, whose outputs
        // carry that box's money together with the other inputs'.
        startTx = box.spentTransactionId;
        this.boxStart = true;
      } else {
        startTx = box.transactionId ?? null;
        if (!startTx) throw new Error(`box ${o.box} has no creating transaction id`);
      }
    }
    const queue: Array<[string, number, boolean]> = [[startTx as string, 0, false]];
    const seen = new Set<string>();
    while (queue.length) {
      const [txId, depth, mixedIn] = queue.shift() as [string, number, boolean];
      if (seen.has(txId)) continue;
      seen.add(txId);
      const tx = await this.fetchTx(txId);
      if (!tx) continue;
      const info = this.txs.get(txId) as Json;
      // A transaction with inputs from more than one box mixes money: what leaves it is not
      // only the traced funds any more.
      const mixed = mixedIn || (forward && (depth > 0 || this.boxStart) && (info.inputs as number) > 1);
      const boxes = (forward ? tx.outputs : tx.inputs) || [];
      const { keep, notes } = this.pick(tx, boxes);
      this.limits.push(...notes);
      for (const box of keep) {
        const next = forward ? (box.spentTransactionId ?? null) : box.outputTransactionId || (box.transactionId ?? null);
        const edge: Json = {
          from: forward ? txId : next,
          to: forward ? next : txId,
          boxId: box.boxId,
          address: box.address ?? null,
          isWallet: isP2pk(box.ergoTree),
          valueNano: String(box.value),
          amount: this.showAmount(this.amount(box)),
          mixed,
          depth: depth + 1,
          link: link("box", box.boxId),
        };
        if (o.token) edge.tokenAmount = this.amount(box).toString();
        const tag = edge.isWallet ? await this.tag(box.address) : null;
        if (tag) edge.tag = tag;
        this.edges.push(edge);
        if (forward && !next) {
          this.ends.push(this.end(box, "unspent"));
          continue;
        }
        if (tag && STOP_CATEGORIES.has(tag.category)) {
          this.ends.push(this.stopEnd(box, tag));
          continue;
        }
        if (!o.throughContracts && !edge.isWallet) {
          this.ends.push(this.end(box, "contract (not followed)"));
          continue;
        }
        if (depth + 1 >= o.depth) {
          this.ends.push(this.end(box, "depth limit"));
          continue;
        }
        // Backward, an input without a creating tx id cannot be followed (Python would ask for tx "None").
        if (next && !seen.has(next)) queue.push([next, depth + 1, mixed]);
      }
    }
    if (this.ends.some((e) => e.reason === "depth limit")) this.limits.push(`depth limit ${o.depth} reached: the money goes further`);
    if (this.edges.some((e) => e.mixed)) {
      this.limits.push(
        "edges marked mixed passed through a transaction that merged other boxes: their amounts are not only the traced funds",
      );
    }
    if (!forward) this.limits.push("backward: each input box may hold money from several earlier sources");
  }

  /** Tags for end addresses that are contracts or were not looked up during the walk. */
  async labelEnds(): Promise<void> {
    for (const end of this.ends) {
      const tag = await this.tag(end.address as string | null);
      if (tag) end.tag = tag;
    }
  }
}

/**
 * Trace funds forward (where did the outputs go) or backward (where did the inputs come from).
 * Bad input throws an Error; a start transaction or box that cannot be read throws its ApiError
 * (the Python CLI prints that error's JSON and exits 2). Anything later that fails is listed in `limits`.
 */
export async function traceFunds(api: Api, opts: TraceOptions): Promise<Record<string, unknown>> {
  const given = (v: unknown) => v !== undefined && v !== null;
  if (given(opts.tx) === given(opts.box)) throw new Error("give exactly one of tx or box");
  const tx = given(opts.tx) ? hex64("tx", opts.tx) : null;
  const box = given(opts.box) ? hex64("box", opts.box) : null;
  const token = given(opts.token) ? hex64("token", opts.token) : null;
  const direction = opts.direction ?? "forward";
  if (direction !== "forward" && direction !== "backward") {
    throw new Error(`direction must be "forward" or "backward", got ${JSON.stringify(direction)}`);
  }
  const minErg = given(opts.minErg) ? String(opts.minErg) : "0";
  const minNano = minErgToNano(minErg);
  const depth = count("depth", opts.depth, TRACE_BOUNDS.depth);
  const perTx = count("perTx", opts.perTx, TRACE_BOUNDS.perTx);
  const maxCalls = count("maxCalls", opts.maxCalls, TRACE_BOUNDS.maxCalls);
  const followChange = flag("followChange", opts.followChange, false);
  const throughContracts = flag("throughContracts", opts.throughContracts, false);
  const tags = flag("tags", opts.tags, true);

  const walk = new Walk(api, {
    tx,
    box,
    direction,
    depth,
    perTx,
    minNano,
    token,
    followChange,
    throughContracts,
    tags,
    maxCalls,
    signal: opts.signal,
  });
  await walk.run();
  await walk.labelEnds();
  return {
    start: tx ?? box,
    params: {
      direction,
      depth,
      perTx,
      minErg,
      token,
      tokenName: walk.tokenName,
      tokenDecimals: walk.tokenDecimals,
      followChange,
      throughContracts,
      tags,
      maxCalls,
    },
    txs: Object.fromEntries(walk.txs),
    edges: walk.edges,
    ends: walk.ends,
    limits: [...new Set(walk.limits)],
    apiCalls: walk.calls,
  };
}
