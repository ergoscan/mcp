/** Tools that read one or a few API documents and return them compact, with ergoscan.me links. */

import { erg, HEX64, isoTime, link, SITE, units, usd } from "../api.js";
import { meaningLine, TokenBook } from "./explain-transaction.js";
import { CHART_EVENTS, CHART_META } from "./charts-meta.js";
import { markView, tokenMarks } from "./marks.js";
import { ArgumentError, arr, compact, intString, num, obj, str, type Tool, type ToolContext } from "./types.js";
import { filteredHistory, hasHistoryFilter } from "./counterparties.js";

export const ADDRESS = "^\\s*[1-9A-HJ-NP-Za-km-z]{30,5000}\\s*$";

// ── Shared pieces ──

const GENESIS_MS = 1561978977137; // block 1, 1 Jul 2019

/** A UTC time from "2025-01-01", "2025-01-01T12:00" (taken as UTC) or a full ISO time; null when not a date. */
export function utcMs(text: string): number | null {
  let t = text.trim().replace(" ", "T");
  // Date.parse rolls an impossible day forward (2025-02-30 becomes 2 March): refuse it instead.
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (ymd) {
    const [y, m, d] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
    const day = new Date(Date.UTC(y, m - 1, d));
    if (day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) return null;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(t)) t += "Z";
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Height of the first block with a timestamp at or after `when` (null when that is in the future).
 * Keeps two known blocks around the time (genesis and the tip to start), guesses between them from
 * their own timestamps, and reads a window of 500 block headers there (one call); each window narrows
 * the pair. A guess that narrows it less than half is followed by a plain halving, so slow or fast
 * stretches of the chain cannot stall it. Usually 2–3 calls.
 */
export async function blockAtTime(api: ToolContext["api"], when: number, signal: AbortSignal): Promise<number | null> {
  const latest = obj(await api.get("/v1/blocks", { limit: 1, offset: 0 }, { signal }));
  const tip = obj(arr(latest.items)[0]);
  const tipHeight = num(tip.height);
  const tipTs = num(tip.timestamp);
  if (tipHeight == null || tipTs == null) throw new Error("no chain tip");
  if (when > tipTs) return null;
  if (when <= GENESIS_MS) return 1;
  const WINDOW = 500;
  // lo.t < when <= hi.t throughout.
  let lo = { h: 1, t: GENESIS_MS };
  let hi = { h: tipHeight, t: tipTs };
  let halve = false;
  for (let round = 0; round < 40; round++) {
    if (hi.h - lo.h <= 1) return hi.h;
    const span = hi.h - lo.h;
    const guess = halve ? lo.h + Math.floor(span / 2) : lo.h + Math.round(((when - lo.t) / Math.max(1, hi.t - lo.t)) * span);
    const start = span - 1 <= WINDOW ? lo.h + 1 : Math.max(lo.h + 1, Math.min(guess - WINDOW / 2, hi.h - WINDOW));
    const page = await api.get("/v1/blocks/byGlobalIndex/stream", { minGix: start - 1, limit: WINDOW }, { signal });
    const rows = arr(Array.isArray(page) ? page : obj(page).items)
      .map(obj)
      .map((r) => ({ h: num(r.height), t: num(r.timestamp) }))
      .filter((r): r is { h: number; t: number } => r.h != null && r.t != null && r.h > lo.h && r.h < hi.h);
    if (!rows.length) return hi.h; // nothing known between the two: the later one is the first at or after
    const i = rows.findIndex((r) => r.t >= when);
    if (i > 0) return rows[i]!.h;
    if (i === 0 && rows[0]!.h === lo.h + 1) return rows[0]!.h;
    const before = span;
    if (i === 0) hi = rows[0]!;
    else lo = rows[rows.length - 1]!;
    halve = !halve && hi.h - lo.h > before / 2;
  }
  throw new Error("could not find the block for this time");
}

/**
 * from_height/to_height or from_time/to_time (UTC) of a tool's arguments as a height window.
 * `message` (with nothing to read) when the window is in the future or empty.
 */
export async function resolveWindow(
  args: Record<string, unknown>,
  api: ToolContext["api"],
  signal: AbortSignal,
): Promise<{ fromHeight: number | null; toHeight: number | null; message?: string; window?: Record<string, unknown> }> {
  if (args.from_height != null && args.from_time != null) throw new ArgumentError("Give from_height or from_time, not both.");
  if (args.to_height != null && args.to_time != null) throw new ArgumentError("Give to_height or to_time, not both.");
  const timeOf = (key: string): number | null => {
    if (args[key] == null) return null;
    const ms = utcMs(String(args[key]));
    if (ms == null) throw new ArgumentError(`${key} is not a date or time (e.g. "2026-12-18T05:00", taken as UTC).`);
    return ms;
  };
  const fromMs = timeOf("from_time");
  const toMs = timeOf("to_time");
  let fromHeight = (args.from_height as number | undefined) ?? null;
  let toHeight = (args.to_height as number | undefined) ?? null;
  if (fromMs != null) {
    fromHeight = await blockAtTime(api, fromMs, signal);
    if (fromHeight == null) return { fromHeight: null, toHeight: null, message: "from_time is later than the newest block: nothing yet." };
  }
  if (toMs != null) {
    // The last block at or before to_time: the one before the first block after it.
    const after = await blockAtTime(api, toMs + 1, signal);
    toHeight = after == null ? null : Math.max(0, after - 1);
  }
  if (fromHeight != null && toHeight != null && fromHeight > toHeight) {
    return { fromHeight, toHeight, window: { fromHeight, toHeight }, message: "The window is empty: it starts after it ends." };
  }
  return { fromHeight, toHeight };
}

/** The API's short meaning of a transaction as one sentence plus its main fields. `book` names tokens seen in the boxes. */
export function meaningBrief(m: unknown, book?: TokenBook): Record<string, unknown> | null {
  const o = obj(m);
  if (!o.action) return null;
  return compact({
    line: meaningLine(o, book ?? new TokenBook()),
    action: str(o.action),
    protocol: str(o.protocol),
    protocolName: str(o.protocolName),
    confidence: str(o.conf),
    actor: str(o.actor),
    actorName: str(o.actorName),
    counterparty: str(o.counterparty),
    counterpartyName: str(o.counterpartyName),
    pair: str(o.pair),
    service: o.service === true ? true : null,
  });
}

interface AssetLike {
  tokenId?: unknown;
  amount?: unknown;
  name?: unknown;
  decimals?: unknown;
}

/** Net change of one address in a full transaction: outputs to it minus inputs from it. */
export function addressDelta(tx: Record<string, unknown>, address: string) {
  let nano = 0n;
  const tokens = new Map<string, { amount: bigint; name: string | null; decimals: number | null }>();
  const add = (boxes: unknown, sign: 1n | -1n) => {
    for (const b of arr(boxes)) {
      const box = obj(b);
      if (box.address !== address) continue;
      const v = intString(box.value);
      if (v) nano += sign * BigInt(v);
      for (const a of arr(box.assets) as AssetLike[]) {
        const id = str(a.tokenId);
        const amt = intString(a.amount);
        if (!id || !amt) continue;
        const cur = tokens.get(id) ?? { amount: 0n, name: str(a.name), decimals: num(a.decimals) };
        cur.amount += sign * BigInt(amt);
        tokens.set(id, cur);
      }
    }
  };
  add(tx.outputs, 1n);
  add(tx.inputs, -1n);
  const tokenRows = [...tokens.entries()]
    .filter(([, t]) => t.amount !== 0n)
    .map(([tokenId, t]) => {
      const s = t.decimals ? units(t.amount, t.decimals) : t.amount.toString();
      return compact({ tokenId, name: t.name, amount: s.startsWith("-") ? s : `+${s}`, rawUnits: t.decimals == null ? true : null });
    });
  const e = erg(nano);
  return { erg: e.startsWith("-") ? e : `+${e}`, tokens: tokenRows };
}

function confirmations(height: number | null, tip: number | null): number | null {
  return height != null && tip != null && tip >= height ? tip - height + 1 : null;
}

// ── search ──

/** Addresses whose owner name, project or kind matches the query (names book, with balances). */
async function namedAddresses(api: ToolContext["api"], query: string, signal: AbortSignal): Promise<Record<string, unknown>[]> {
  const [book, stats] = await Promise.all([
    api.get("/v1/names/book", undefined, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>),
    api.get("/v1/names/stats", undefined, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>),
  ]);
  const q = query.toLowerCase();
  const balance = new Map(arr(stats.items).map((i) => [str(obj(i).address) ?? "", intString(obj(i).nanoerg)] as const));
  return arr(book.items)
    .map(obj)
    .filter((i) => {
      const project = obj(i.project);
      return [str(i.name), str(project.name), str(project.id), str(project.category)].some((v) => v != null && v.toLowerCase().includes(q));
    })
    .map((i) => {
      const address = str(i.address) ?? "";
      const nano = balance.get(address) ?? null;
      const project = obj(i.project);
      return {
        nano: nano ? BigInt(nano) : -1n,
        hit: compact({
          type: "named address",
          id: address,
          label: str(i.name),
          owner: str(project.name),
          ownerKind: str(project.category),
          current: i.current === false ? false : null,
          balanceErg: nano ? erg(nano) : null,
          link: address ? link("address", address) : null,
        }),
      };
    })
    .sort((a, b) => (b.nano > a.nano ? 1 : b.nano < a.nano ? -1 : 0))
    .slice(0, 20)
    .map((x) => x.hit);
}

const search: Tool = {
  name: "search",
  title: "Search ErgoScan",
  description:
    "Find what an Ergo identifier is: a transaction id, box id, block id or height, address, or a token name/ticker. Also finds the known addresses of an owner by name (an exchange, mining pool, bridge, oracle or protocol, e.g. \"KuCoin\"), with their ERG balance. Returns typed hits with ergoscan.me links. Use it when you do not know which tool fits the user's string. Token names are not unique on Ergo: several tokens can share a name, so check the id; a lure or a copy of a known token carries a warning (mark).",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Id, address, height, token name/ticker, or an owner's name (e.g. \"KuCoin\").", minLength: 1, maxLength: 3000 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const query = String(args.query).trim();
    const res = obj(await api.get("/v1/search", { q: query }, { signal }));
    const hits: Record<string, unknown>[] = arr(res.hits).slice(0, 15).map((h) => {
      const o = obj(h);
      const type = str(o.type);
      const path = str(o.path);
      return compact({ type, id: str(o.id) ?? (typeof o.id === "number" ? String(o.id) : null), label: str(o.label), link: path ? SITE + path : null });
    });
    const tokens = hits.filter((h) => h.type === "token");
    if (tokens.length) {
      const { marks } = await tokenMarks(api, signal);
      for (const h of tokens) {
        const mark = marks.get(String(h.id).toLowerCase());
        if (mark) h.mark = mark;
      }
    }
    const marked = tokens.filter((h) => h.mark).length;
    const named = /^[0-9a-fA-F]{64}$|^\d+$/.test(query) || query.length < 3 || query.length > 60 ? [] : await namedAddresses(api, query, signal);
    const tool: Record<string, string> = {
      tx: "explain_transaction",
      address: "describe_address",
      "named address": "describe_address",
      token: "get_token",
      block: "get_block",
      box: "get_box",
    };
    const all = [...hits, ...named];
    return {
      query,
      hits: all,
      ...(named.length ? { namedAddresses: `${named.length} address(es) ErgoScan's names book gives to owners matching "${query}", largest ERG balance first.` } : {}),
      ...(marked ? { note: `${marked} of the ${tokens.length} token(s) found have a warning on ErgoScan: see mark before using or recommending one.` } : {}),
      next: all.length ? `Open a hit with ${[...new Set(all.map((h) => tool[String(h.type)]).filter(Boolean))].join(" / ")}.` : "Nothing found. Check the spelling, or that the id is on Ergo mainnet.",
    };
  },
};

// ── network_status ──

/** Ergo nodes' default mempool floor (node setting minimalFeeAmount, 0.001 ERG): most nodes refuse a lower fee. */
export const NODE_MIN_FEE_NANO = 1_000_000;
/** Block size limit on mainnet (a voted parameter; the API's networkState gives the current one). */
const MAX_BLOCK_BYTES = 1_271_009;

export interface FeeEstimateInput {
  feeNano: number;
  txBytes: number | null;
  /** Fee histogram of the mempool: bucket middle (nanoERG per byte), transactions, bytes. */
  buckets: { feeRate: number; count: number; size: number }[];
  mempoolBytes: number | null;
  mempoolTxs: number | null;
  blockBytes: number | null;
  nextBlockEtaSec: number | null;
  averageBlockTimeSec: number | null;
}

/**
 * What to pay now. A fee on Ergo is an amount per transaction, not a rate per byte: nodes refuse less than
 * NODE_MIN_FEE_NANO whatever the size, and while the mempool fits in one block a higher fee does not buy an
 * earlier block. (Until 0.8.4 this was a rate per byte, which for a usual transaction came out far below the
 * floor.) `mempoolBytes` null = not known: only the floor is said.
 */
export function recommendedFee(mempoolBytes: number | null): Record<string, unknown> {
  const fee = `${NODE_MIN_FEE_NANO / 1e9} ERG`;
  const floor = `${fee} per transaction, whatever its size: the least Ergo nodes accept by default.`;
  const queue =
    mempoolBytes == null
      ? ""
      : mempoolBytes <= MAX_BLOCK_BYTES
        ? " Everything waiting now fits in one block, so paying more does not bring an earlier block."
        : ` More than one block of transactions is waiting now (${mempoolBytes} bytes, a block holds ${MAX_BLOCK_BYTES}): with this fee it can take several blocks, a higher one can go in earlier. Call again with fee_erg for an estimate.`;
  return { erg: NODE_MIN_FEE_NANO / 1e9, nanoErg: NODE_MIN_FEE_NANO, note: `${floor}${queue} Apps such as a DEX or a bridge can charge fees of their own on top.` };
}

const minutes = (sec: number) => (sec < 90 ? `${Math.round(sec)} s` : `${Math.round(sec / 60)} min`);

/**
 * How soon a transaction paying this fee should confirm. Miners order the mempool by fee per byte or per
 * execution cost (each node picks one), so a fee rate says where it stands; when its size is not known,
 * every waiting byte counts as ahead of it (the safe side). Blocks to wait = 1 + bytes ahead / block size.
 */
export function feeEstimate(i: FeeEstimateInput): Record<string, unknown> {
  const feeErg = i.feeNano / 1e9;
  const rate = i.txBytes ? i.feeNano / i.txBytes : null;
  const head = {
    feeErg,
    txBytes: i.txBytes,
    feeRateNanoErgPerByte: rate != null ? Math.round(rate) : null,
  };
  if (i.feeNano < NODE_MIN_FEE_NANO) {
    return compact({
      ...head,
      belowNodeMinimum: true,
      minimumFeeErg: NODE_MIN_FEE_NANO / 1e9,
      blocksToWait: null,
      meaning: `${feeErg} ERG is below 0.001 ERG, the least Ergo nodes accept into their mempool by default: such a transaction is most likely refused or never mined. Pay at least 0.001 ERG.`,
    });
  }
  const capacity = i.blockBytes && i.blockBytes > 0 ? i.blockBytes : MAX_BLOCK_BYTES;
  let ahead: number;
  let aheadTxs: number | null;
  if (rate != null && i.buckets.length) {
    // A bucket counts as ahead when any part of it pays more per byte (its upper edge is above the rate).
    const width = i.buckets.length > 1 ? Math.abs(i.buckets[1]!.feeRate - i.buckets[0]!.feeRate) : i.buckets[0]!.feeRate * 2;
    const over = i.buckets.filter((b) => b.feeRate + width / 2 > rate);
    ahead = over.reduce((s, b) => s + b.size, 0);
    aheadTxs = over.reduce((s, b) => s + b.count, 0);
  } else {
    ahead = i.mempoolBytes ?? 0;
    aheadTxs = i.mempoolTxs;
  }
  const blocks = 1 + Math.floor(ahead / capacity);
  const avg = i.averageBlockTimeSec;
  const eta = i.nextBlockEtaSec != null ? i.nextBlockEtaSec + (blocks - 1) * (avg ?? 120) : avg != null ? blocks * avg : null;
  const where = rate != null ? `${aheadTxs ?? "?"} waiting transaction(s), ${ahead} bytes, pay about as much per byte or more` : `the whole mempool (${aheadTxs ?? "?"} transaction(s), ${ahead} bytes) is counted as ahead, since the size of the transaction is not given`;
  // Blocks come at random; past the average interval the next one is simply due (not "in 0 s").
  const soon = eta != null && eta < 15;
  const every = avg != null ? `, blocks come about every ${minutes(avg)} on average` : "";
  const when =
    blocks === 1
      ? `the next block${soon ? ` (due any moment${every})` : eta != null ? `, in about ${minutes(eta)}` : ""}, or the one after if it reaches the miners after they built their next block`
      : `about ${blocks} blocks${eta != null ? `, roughly ${minutes(eta)}` : ""}`;
  return compact({
    ...head,
    mempoolBytesAhead: ahead,
    mempoolTransactionsAhead: aheadTxs,
    aheadIsUpperBound: rate == null ? true : null,
    blockCapacityBytes: capacity,
    blocksToWait: blocks,
    etaSec: eta != null ? Math.round(eta) : null,
    meaning: `With ${feeErg} ERG it should confirm in ${when}: ${where}; a block holds ${capacity} bytes.`,
    note: "An estimate from the mempool now. Miners order by fee per byte or per execution cost; new transactions with higher fees can still come ahead.",
  });
}

const networkStatus: Tool = {
  name: "network_status",
  title: "Ergo network status",
  description:
    "The Ergo network right now: block height and time, average block time, hashrate, transactions and fees in the last 24 h, mempool size, the fee to pay (a flat 0.001 ERG per transaction), ERG price (market and on-chain oracle), circulating supply, the EIP-27 re-emission reserve, storage rent collected so far. No arguments needed. With fee_erg (and tx_bytes when known) it also says how soon a transaction paying that fee should confirm ('will my transaction go through with this fee?').",
  inputSchema: {
    type: "object",
    properties: {
      fee_erg: { type: "number", description: "A transaction fee in ERG (e.g. 0.0011): adds feeEstimate, the blocks and time it should take to confirm.", minimum: 0, maximum: 1000 },
      tx_bytes: { type: "integer", description: "Size of that transaction in bytes, when known (a simple payment is about 300–700). Without it the whole mempool counts as ahead.", minimum: 100, maximum: 2_000_000 },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const feeArg = typeof args.fee_erg === "number" ? args.fee_erg : null;
    if (feeArg == null && args.tx_bytes != null) throw new ArgumentError("tx_bytes goes with fee_erg: give the fee too.");
    const [stats, price, oracle, fees, mempool, state] = await Promise.all([
      api.get("/v1/stats", undefined, { signal }).then(obj),
      api.get("/v1/prices/erg", undefined, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>),
      api.get("/v1/prices/erg/oracle", undefined, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>),
      api.get("/v1/fees/histogram", undefined, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>),
      api.get("/v1/mempool", { limit: 1 }, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>),
      feeArg != null ? api.get("/v1/networkState", undefined, { signal }).then(obj).catch(() => ({}) as Record<string, unknown>) : Promise.resolve({} as Record<string, unknown>),
    ]);
    const live = obj(stats.live);
    const hashrate = num(live.hashrate);
    const eta = obj(fees.eta);
    const mempoolFees = intString(mempool.totalFees);
    const averageBlockTimeSec = num(live.avgBlockMs) != null ? Math.round(num(live.avgBlockMs)! / 1000) : null;
    const estimate =
      feeArg != null
        ? feeEstimate({
            feeNano: Math.round(feeArg * 1e9),
            txBytes: typeof args.tx_bytes === "number" ? args.tx_bytes : null,
            buckets: arr(fees.buckets).map((b) => obj(b)).map((b) => ({ feeRate: num(b.feeRate) ?? 0, count: num(b.count) ?? 0, size: num(b.size) ?? 0 })),
            mempoolBytes: num(mempool.totalSize),
            mempoolTxs: num(mempool.count),
            blockBytes: num(obj(state.params).maxBlockSize),
            nextBlockEtaSec: num(eta.nextEtaSec),
            averageBlockTimeSec,
          })
        : null;
    return compact({
      height: num(live.height),
      lastBlockTime: isoTime(num(live.blockAt)),
      averageBlockTimeSec,
      nextBlockEtaSec: num(eta.nextEtaSec),
      hashrate: hashrate != null ? formatHashrate(hashrate) : null,
      hashesPerSecond: hashrate,
      transactions24h: num(live.tx24h),
      transactionsTotal: num(live.txTotal),
      fees24hErg: num(live.fees24h),
      mempool: compact({
        transactions: num(mempool.count),
        sizeBytes: num(mempool.totalSize),
        feesErg: mempoolFees ? erg(mempoolFees) : null,
      }),
      recommendedFee: recommendedFee(num(mempool.totalSize)),
      feeEstimate: estimate,
      ergPrice: compact({
        usd: num(price.usd),
        change24hPct: num(price.change24h) != null ? Math.round(num(price.change24h)! * 100) / 100 : null,
        marketCapRank: num(price.rank),
        volume24hUsd: num(price.volume24h),
        source: str(price.source),
        oracleUsd: num(oracle.usd),
        oracleNote: num(oracle.usd) != null ? "on-chain ERG/USD oracle pool, the price Ergo contracts use" : null,
      }),
      circulatingErg: num(live.circulating),
      reemissionReserveErg: num(live.reserve),
      addressesWithBalance: num(live.holders),
      tokens: num(live.tokens),
      unspentBoxes: num(live.utxo),
      storageRentCollected: compact({ erg: num(live.rentErg), boxes: num(live.rentBoxes) }),
      links: { site: SITE, stats: `${SITE}/stats`, mempool: `${SITE}/mempool` },
    });
  },
};

export function formatHashrate(hs: number): string {
  const units = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s"];
  let v = hs;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

// ── get_block ──

const getBlock: Tool = {
  name: "get_block",
  title: "Get an Ergo block",
  description:
    "One Ergo block by height, header id, or date (the first block at or after a UTC time): time, miner (with pool name when known), size, transaction count, fees, difficulty, confirmations, and its transactions with ErgoScan's one-line meaning (block reward, swap, send, oracle update…).",
  inputSchema: {
    type: "object",
    properties: {
      block: { type: "string", description: "Block height (e.g. \"1939000\") or 64-hex header id.", pattern: "^(\\d{1,9}|[0-9a-fA-F]{64})$" },
      at: { type: "string", description: "Instead of block: a UTC date or time, e.g. \"2025-01-01\" or \"2025-01-01T12:00:00Z\"; gives the first block at or after it.", pattern: "^\\d{4}-\\d{2}-\\d{2}([T ]\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?(Z|[+-]\\d{2}:\\d{2})?)?$" },
      transactions: { type: "integer", description: "How many of its transactions to list (0–100, default 25).", minimum: 0, maximum: 100 },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const limit = (args.transactions as number | undefined) ?? 25;
    if ((typeof args.block === "string") === (typeof args.at === "string")) throw new ArgumentError("Give block (a height or id) or at (a UTC date), one of them.");
    let foundBy: string | null = null;
    let which = String(args.block ?? "").toLowerCase();
    if (typeof args.at === "string") {
      const when = utcMs(args.at);
      if (when == null) throw new ArgumentError("at is not a date: use 2025-01-01 or 2025-01-01T12:00:00Z.");
      const height = await blockAtTime(api, when, signal);
      if (height == null) return { found: false, at: new Date(when).toISOString(), message: "No block at or after this time yet: it is in the future." };
      which = String(height);
      foundBy = `first block at or after ${new Date(when).toISOString()}`;
    }
    const b = obj(await api.get(`/v1/blocks/${which}`, { limit: Math.max(limit, 1) }, { signal }));
    const height = num(b.height);
    const tip = num(b.tipHeight);
    const header = obj(obj(b.block).header);
    const minerName = arr(b.txs).map((t) => obj(obj(t).meaning)).find((m) => m.action === "block-reward")?.actorName;
    const txs = arr(b.txs)
      .slice(0, limit)
      .map((t) => {
        const o = obj(t);
        const fee = intString(o.fee);
        return compact({
          id: str(o.id),
          meaning: meaningBrief(o.meaning),
          category: str(o.category),
          inputs: num(o.inputs),
          outputs: num(o.outputs),
          valueErg: intString(o.value) ? erg(intString(o.value)!) : null,
          feeErg: fee ? erg(fee) : null,
          link: str(o.id) ? link("tx", str(o.id)!) : null,
        });
      });
    const fee = intString(b.feeNano);
    return compact({
      foundBy,
      height,
      id: str(b.id),
      time: isoTime(num(b.timestamp)),
      secondsAfterPrevious: num(b.timestamp) != null && num(b.prevTimestamp) != null ? Math.round((num(b.timestamp)! - num(b.prevTimestamp)!) / 1000) : null,
      confirmations: confirmations(height, tip),
      miner: compact({ address: str(b.minerAddress), name: typeof minerName === "string" ? minerName : null }),
      transactionCount: num(b.txCount),
      sizeBytes: num(b.size),
      feesErg: fee ? erg(fee) : null,
      difficulty: intString(b.difficulty),
      epoch: num(header.epoch),
      parentId: str(b.parentId),
      nextId: str(b.nextId),
      transactions: txs,
      moreTransactions: num(b.txCount) != null && num(b.txCount)! > txs.length ? num(b.txCount)! - txs.length : null,
      link: height != null ? link("block", height) : null,
    });
  },
};

// ── get_token ──

/** Platform names by id from /v1/platforms (cached; one call for all ids). Empty when it fails: ids stay. */
async function platformNames(api: ToolContext["api"], ids: (string | null)[], signal: AbortSignal): Promise<Map<string, string>> {
  if (!ids.some(Boolean)) return new Map();
  try {
    const res = obj(await api.get("/v1/platforms", undefined, { signal }));
    const names = new Map<string, string>();
    for (const p of arr(res.platforms).map(obj)) {
      const id = str(p.id);
      const name = str(p.name);
      if (id && name) names.set(id, name);
    }
    return names;
  } catch {
    return new Map();
  }
}

/** Why the best match for a name is that token, in words the model can repeat (or why to be careful). */
function whyThisOne(protocol: string | null, holders: number | null, others: Record<string, unknown>[]): string {
  const most = Math.max(0, ...others.map((o) => (typeof o.holders === "number" ? o.holders : 0)));
  const parts: string[] = [];
  if (protocol) parts.push(`it is the token of a known protocol (${protocol})`);
  if (holders != null && holders > most) parts.push(`it has the most holders (${holders}; the others at most ${most})`);
  else if (holders != null) parts.push(`careful: another token with this name has as many or more holders (${most} vs ${holders})`);
  return parts.length ? `ErgoScan's best match because ${parts.join(" and ")}.` : "ErgoScan's best match by its search order; compare ids.";
}

const getToken: Tool = {
  name: "get_token",
  title: "Get an Ergo token",
  description:
    "An Ergo token (or NFT) by 64-hex token id or by name/ticker: name, description, decimals, total emission, type, issuer, mint transaction, holder and transaction counts, price in USD and ERG when it trades, the top 10 holders, and a warning (mark) when the name is a lure or copies a known token (for a longer holder list, page by page, use token_holders). Names are not unique on Ergo; when looked up by name the result lists the other tokens with that name, so you can warn about look-alikes.",
  inputSchema: {
    type: "object",
    properties: {
      token: { type: "string", description: "Token id (64 hex) or name/ticker, e.g. \"SigUSD\".", minLength: 1, maxLength: 200 },
      holders: { type: "integer", description: "Top holders to list (0–50, default 10).", minimum: 0, maximum: 50 },
    },
    required: ["token"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const q = String(args.token).trim();
    const top = (args.holders as number | undefined) ?? 10;
    let tokenId = q.toLowerCase();
    let sameName: Record<string, unknown>[] = [];
    if (!HEX64.test(q)) {
      const res = obj(await api.get("/v1/search", { q }, { signal }));
      const hits = arr(res.hits).map(obj).filter((h) => h.type === "token");
      const first = hits[0];
      if (!first || !str(first.id)) return { query: q, found: false, message: "No token with this name or ticker on ErgoScan." };
      tokenId = str(first.id)!;
      // Evidence for each look-alike, so the answer can say why it is not the one (cards are cached).
      sameName = await Promise.all(
        hits.slice(1, 7).map(async (h) => {
          const id = str(h.id);
          const card = id ? await api.get(`/v1/tokens/${id}`, { market: 0 }, { signal }).then(obj).catch(() => null) : null;
          return {
            id,
            name: str(h.label),
            mark: card ? markView(card.mark) : null,
            holders: card ? num(card.holders) : null,
            firstHeight: card ? num(card.firstHeight) : null,
            protocol: card ? str(card.platform) : null,
            protocolName: null as string | null,
            link: id ? link("token", id) : null,
          };
        }),
      );
    }
    const [t, holders] = await Promise.all([
      api.get(`/v1/tokens/${tokenId}`, undefined, { signal }).then(obj),
      top > 0 ? api.get(`/v1/tokens/${tokenId}/holders`, { limit: top }, { signal }).then(obj).catch(() => null) : Promise.resolve(null),
    ]);
    const platform = str(t.platform);
    const names = await platformNames(api, [platform, ...sameName.map((o) => str(o.protocol))], signal);
    sameName = sameName.map((o) => compact({ ...o, protocolName: names.get(str(o.protocol) ?? "") ?? null }));
    const platformName = platform ? names.get(platform) ?? null : null;
    const decimals = num(t.decimals) ?? 0;
    const emission = intString(t.emissionAmount);
    const price = obj(t.price);
    const pool = obj(price.pool);
    const holderRows = holders
      ? arr(holders.holders).map((h) => {
          const o = obj(h);
          const raw = intString(o.amountRaw) ?? intString(o.amount);
          return compact({
            rank: num(o.rank),
            address: str(o.address),
            label: str(o.label),
            labelKind: str(o.labelCategory),
            amount: raw ? units(raw, decimals) : null,
            sharePct: num(o.sharePct) != null ? Math.round(num(o.sharePct)! * 1000) / 1000 : null,
            link: str(o.address) ? link("address", str(o.address)!) : null,
          });
        })
      : null;
    return compact({
      id: str(t.tokenId) ?? tokenId,
      name: str(t.name),
      mark: markView(t.mark),
      description: str(t.description),
      decimals,
      emission: emission ? units(emission, decimals) : null,
      type: str(t.type),
      isNft: t.isNft === true ? true : null,
      category: str(t.category),
      protocol: platform,
      protocolName: platformName,
      issuerAddress: str(t.issuerAddress),
      mintTransaction: str(t.mintTxId),
      firstHeight: num(t.firstHeight),
      lastActivityHeight: num(t.lastHeight),
      holders: num(t.holders) ?? num(obj(holders?.pagination).total),
      transactions: num(t.txCount),
      price: Object.keys(price).length
        ? compact({
            usd: num(price.priceUsd),
            erg: num(price.priceErg),
            venue: str(pool.venueName) ?? str(pool.venue),
            pair: str(obj(price.market).pair),
          })
        : null,
      topHolders: holderRows,
      otherTokensWithThisName: sameName.length ? sameName : null,
      whyThisOne: sameName.length ? whyThisOne(platformName ?? platform, num(t.holders), sameName) : null,
      note: sameName.length ? "Looked up by name: this is ErgoScan's best match; other tokens use the same name. Compare ids before trusting a name." : null,
      link: link("token", str(t.tokenId) ?? tokenId),
    });
  },
};

// ── address_transactions ──

const addressTransactions: Tool = {
  name: "address_transactions",
  title: "Ergo address history",
  description:
    "Transactions of one Ergo address, newest first, each with the address's net ERG and token change, ErgoScan's meaning (send, swap, payout…), time and confirmations. Page with the returned cursor. Narrow to a window with from_height/to_height or from_time/to_time (UTC), e.g. \"what did this address do before 05:00 today\", and filter by direction, counterparty, min_erg or token_id (e.g. \"incoming payments over 1000 ERG\"). For an overview of an address (balance, tokens, labels) use describe_address first.",
  inputSchema: {
    type: "object",
    properties: {
      address: { type: "string", description: "Ergo address (base58).", pattern: ADDRESS },
      limit: { type: "integer", description: "Transactions per page (1–50, default 10).", minimum: 1, maximum: 50 },
      cursor: { type: "string", description: "nextCursor from the previous page.", maxLength: 200 },
      from_height: { type: "integer", description: "Only transactions in this block or later.", minimum: 0, maximum: 100000000 },
      to_height: { type: "integer", description: "Only transactions in this block or earlier.", minimum: 0, maximum: 100000000 },
      from_time: { type: "string", description: "Only transactions at or after this UTC time, e.g. \"2026-12-18T05:00\" or \"2026-12-18\".", maxLength: 40 },
      to_time: { type: "string", description: "Only transactions at or before this UTC time.", maxLength: 40 },
      direction: { type: "string", enum: ["in", "out", "self"], description: "Only incoming (in), outgoing (out) or own-address (self) transactions." },
      counterparty: { type: "string", description: "Only transactions with this other address.", pattern: ADDRESS },
      min_erg: { type: "number", description: "Only transactions moving at least this much ERG for the address (in or out).", minimum: 0, maximum: 100000000 },
      token_id: { type: "string", description: "Only transactions that change this token's balance of the address.", pattern: "^[0-9a-fA-F]{64}$" },
    },
    required: ["address"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const address = String(args.address).trim();
    const limit = (args.limit as number | undefined) ?? 10;
    const cursor = (args.cursor as string | undefined) ?? undefined;
    const win = await resolveWindow(args, api, signal);
    if (win.message) return compact({ address, transactions: [], window: win.window, message: win.message, link: link("address", address) });
    const { fromHeight, toHeight } = win;
    if (hasHistoryFilter(args)) return filteredHistory(args, { api, signal }, { address, limit, cursor, fromHeight, toHeight });
    const windowed = fromHeight != null || toHeight != null;
    const res = obj(
      await api.get(
        `/v1/addresses/${encodeURIComponent(address)}/transactions`,
        { limit, cursor, offset: cursor ? undefined : 0, fromHeight: fromHeight ?? undefined, toHeight: toHeight ?? undefined },
        { signal },
      ),
    );
    const items = arr(res.items).map((t) => {
      const o = obj(t);
      const id = str(o.id);
      const fee = intString(o.fee);
      const priceThen = num(obj(o.priceThen).ergUsd);
      const delta = addressDelta(o, address);
      const book = new TokenBook();
      for (const box of [...arr(o.inputs), ...arr(o.outputs)]) for (const asset of arr(obj(box).assets)) book.see(obj(asset));
      return compact({
        id,
        height: num(o.inclusionHeight),
        time: isoTime(num(o.timestamp)),
        confirmations: num(o.numConfirmations),
        change: delta,
        changeUsdThen: priceThen != null ? usd(ergToNano(delta.erg), priceThen) : null,
        meaning: meaningBrief(o.meaning, book),
        feeErg: fee ? erg(fee) : null,
        link: id ? link("tx", id) : null,
      });
    });
    const nextCursor = res.hasMore ? str(res.nextCursor) : null;
    return compact({
      address,
      // The API's count of a height window falls back to the whole history when counting is slow: not shown.
      total: windowed ? null : num(res.total),
      window: windowed ? compact({ fromHeight, toHeight }) : null,
      transactions: items,
      nextCursor,
      nextCall:
        windowed && nextCursor
          ? { tool: "address_transactions", arguments: compact({ address, limit, cursor: nextCursor, from_height: fromHeight, to_height: toHeight }) }
          : null,
      note: windowed ? "Within a window the total is not counted; page with nextCall until it is absent." : null,
      link: link("address", address),
    });
  },
};

/** "+1.5" / "-0.000000001" ERG → nanoERG integer string. */
export function ergToNano(text: string): string {
  const m = /^([+-]?)(\d+)(?:\.(\d{1,9}))?$/.exec(text.trim());
  if (!m) throw new Error(`not an ERG amount: ${text}`);
  const nano = BigInt(m[2]!) * 1_000_000_000n + BigInt((m[3] ?? "").padEnd(9, "0") || "0");
  return (m[1] === "-" ? -nano : nano).toString();
}

// ── get_chart ──

const UNIT_NAME: Record<string, string> = { count: "count", erg: "ERG", minutes: "minutes", bytes: "bytes", usd: "USD", pct: "percent", hs: "H/s" };
const CARD_MEANING: Record<string, string> = {
  sum7: "sum of the last 7 days",
  avg7: "average of the last 7 days",
  level: "current level",
  mix: "largest share now",
  total: "total so far",
  now: "now",
  next30: "due in the next 30 days",
};
const HASH_UNITS = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s", "EH/s"];

function round(v: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/**
 * How a chart's raw values are shown: percent charts send fractions (0.48 = 48 %), the hashrate
 * chart sends hashes per second. Values come back already in the named unit, so a model does not
 * have to rescale them (it did, by 1000×, in a test).
 */
export function chartScale(unit: string | null, values: number[]): { unit: string; factor: number } {
  if (unit === "pct") return { unit: "percent", factor: 100 };
  if (unit === "hs") {
    const max = Math.max(0, ...values.map((v) => Math.abs(v)));
    let i = 0;
    while (i < HASH_UNITS.length - 1 && max >= 1000 ** (i + 1)) i++;
    return { unit: HASH_UNITS[i]!, factor: 1 / 1000 ** i };
  }
  return { unit: UNIT_NAME[unit ?? ""] ?? unit ?? "value", factor: 1 };
}

const getChart: Tool = {
  name: "get_chart",
  title: "Ergo statistics chart",
  description:
    "History of an Ergo network metric from ErgoScan's 32 charts (hashrate, transactions, fees, block time, mining pools, emission, inflation, storage rent, active addresses, wallets by balance, DEX volume, Rosen bridge, ERG price by oracle, coin age…). Without `chart` it lists the charts with their latest value. With `chart` it returns the last points of the series; values are already in the unit named in `unit` (hashrate in GH/s or TH/s, shares in percent).",
  inputSchema: {
    type: "object",
    properties: {
      chart: { type: "string", description: "Chart id from the list, e.g. \"hashrate\". Omit to list charts.", pattern: "^[a-z0-9-]{2,40}$" },
      resolution: { type: "string", enum: ["day", "week", "month"], description: "Bucket size (default: the chart's own default)." },
      points: { type: "integer", description: "How many latest points to return (1–400, default 30).", minimum: 1, maximum: 400 },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const chart = args.chart as string | undefined;
    if (!chart) {
      const cat = obj(await api.get("/v1/stats", undefined, { signal }));
      return {
        charts: arr(cat.charts).map((c) => {
          const o = obj(c);
          const fig = obj(o.figure);
          const unit = str(o.unit);
          const value = num(fig.value);
          const scale = chartScale(unit, value != null ? [value] : []);
          const delta = num(fig.delta);
          const meta = CHART_META[str(o.id) ?? ""];
          return compact({
            id: str(o.id),
            title: meta?.title ?? null,
            category: str(o.cat),
            kind: str(o.kind),
            unit: scale.unit,
            resolutions: arr(o.res),
            latest: value != null ? round(value * scale.factor) : null,
            latestIs: value != null ? CARD_MEANING[str(o.card) ?? ""] ?? null : null,
            change:
              delta == null
                ? null
                : fig.deltaKind === "pct"
                  ? `${delta >= 0 ? "+" : ""}${round(delta * 100, 2)} % vs the period before`
                  : unit === "pct"
                    ? `${delta >= 0 ? "+" : ""}${round(delta * 100, 4)} percentage points vs the period before`
                    : `${delta >= 0 ? "+" : ""}${round(delta * scale.factor)} ${scale.unit} vs the period before`,
            since: isoTime(num(o.first))?.slice(0, 10) ?? null,
          });
        }),
        next: "Call get_chart with one of these ids for its series.",
        link: `${SITE}/stats`,
      };
    }
    const points = (args.points as number | undefined) ?? 30;
    const s = obj(await api.get(`/v1/stats/${chart}`, { res: args.resolution as string | undefined }, { signal }));
    const cols = arr(s.cols).map(String);
    const rows = arr(s.rows).map((r) => arr(r));
    const last = rows.slice(-points);
    const unit = str(s.unit);
    const scale = chartScale(unit, last.flatMap((r) => r.slice(1).map(num).filter((v): v is number => v != null)));
    const partialAfter = num(s.partialAfter);
    const forecastFrom = num(s.forecastFrom);
    const series = last.map((r) => {
      const t = num(r[0]);
      const row: Record<string, unknown> = { date: isoTime(t)?.slice(0, 10) ?? null };
      cols.slice(1).forEach((c, i) => {
        const v = num(r[i + 1]);
        row[c] = v == null ? null : round(v * scale.factor);
      });
      if (forecastFrom != null && t != null && t >= forecastFrom) row.forecast = true;
      else if (partialAfter != null && t != null && t >= partialAfter) row.partial = true;
      return row;
    });
    const meta = CHART_META[str(s.id) ?? chart];
    return compact({
      chart: str(s.id),
      title: meta?.title ?? null,
      about: meta?.about || null,
      category: str(s.cat),
      kind: str(s.kind),
      unit: scale.unit,
      resolution: str(s.res),
      columns: cols.slice(1),
      totalPoints: rows.length,
      since: rows.length ? isoTime(num(rows[0]![0]))?.slice(0, 10) ?? null : null,
      points: series,
      note:
        [
          series.some((r) => r.partial) ? "Points marked partial cover a period that is not over yet." : null,
          series.some((r) => r.forecast) ? "Points marked forecast are computed from the emission schedule, not observed." : null,
          unit === "pct" ? "Values are percent (0–100)." : null,
          str(s.res) && str(s.kind) !== "line" ? `Each point is one ${str(s.res)}.` : null,
        ]
          .filter(Boolean)
          .join(" ") || null,
      events: arr(s.events).length
        ? arr(s.events).map((e) => compact({ id: str(obj(e).id), label: CHART_EVENTS[str(obj(e).id) ?? ""] ?? null, height: num(obj(e).h), date: isoTime(num(obj(e).t))?.slice(0, 10) ?? null, future: obj(e).future === true ? true : null }))
        : null,
      csv: `${api.publicUrl}/v1/stats/${chart}?res=${str(s.res) ?? "week"}&format=csv`,
      link: `${SITE}/stats/${chart}`,
    });
  },
};

// ── rich_list ──

const richList: Tool = {
  name: "rich_list",
  title: "Ergo rich list",
  description: "The Ergo addresses holding the most ERG, with balance, USD value, share of the total supply (97,739,924 ERG, all that will ever exist; the emission contract holds the part not mined yet), and the owner's name and kind when ErgoScan knows it (exchange, protocol, bridge…).",
  inputSchema: {
    type: "object",
    properties: { limit: { type: "integer", description: "Rows (1–100, default 20).", minimum: 1, maximum: 100 } },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const limit = (args.limit as number | undefined) ?? 20;
    const r = obj(await api.get("/v1/richlist", { limit }, { signal }));
    return {
      ergUsd: num(r.ergUsd),
      shareOf: str(r.shareOf) ?? "total supply",
      addresses: arr(r.items).map((i) => {
        const o = obj(i);
        const nano = intString(o.balanceNano);
        return compact({
          rank: num(o.rank),
          address: str(o.address),
          label: str(o.label),
          labelKind: str(o.labelCategory),
          isContract: o.isContract === true ? true : null,
          balanceErg: nano ? erg(nano) : null,
          balanceUsd: num(o.balanceUsd) != null ? Math.round(num(o.balanceUsd)!) : null,
          sharePct: num(o.sharePct) != null ? Math.round(num(o.sharePct)! * 1000) / 1000 : null,
          link: str(o.address) ? link("address", str(o.address)!) : null,
        });
      }),
      link: `${SITE}/addresses`,
    };
  },
};

// ── mempool ──

const mempool: Tool = {
  name: "mempool",
  title: "Ergo mempool",
  description: "Unconfirmed Ergo transactions waiting for a block: count, total size and fees, and each transaction with its meaning, fee rate and how long it has waited.",
  inputSchema: {
    type: "object",
    properties: { limit: { type: "integer", description: "Transactions to list (0–100, default 20).", minimum: 0, maximum: 100 } },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const limit = (args.limit as number | undefined) ?? 20;
    const m = obj(await api.get("/v1/mempool", { limit: Math.max(limit, 1) }, { signal }));
    const now = num(m.ts) ?? Date.now();
    const fees = intString(m.totalFees);
    return compact({
      transactions: num(m.count),
      sizeBytes: num(m.totalSize),
      feesErg: fees ? erg(fees) : null,
      list: arr(m.balls)
        .slice(0, limit)
        .map((b) => {
          const o = obj(b);
          const id = str(o.txId) ?? str(o.id);
          const fee = intString(o.fee);
          const seen = num(o.firstSeen);
          return compact({
            id,
            meaning: meaningBrief(o.meaning),
            feeErg: fee ? erg(fee) : null,
            feeNanoErgPerByte: num(o.feeRate) != null ? Math.round(num(o.feeRate)!) : null,
            sizeBytes: num(o.size),
            inputs: num(o.inputCount),
            outputs: num(o.outputCount),
            valueErg: intString(o.value) ? erg(intString(o.value)!) : null,
            waitingSec: seen != null ? Math.max(0, Math.round((now - seen) / 1000)) : null,
            link: id ? link("tx", id) : null,
          });
        }),
      link: `${SITE}/mempool`,
    });
  },
};

// ── get_box ──

const getBox: Tool = {
  name: "get_box",
  title: "Get an Ergo box (UTXO)",
  description:
    "One Ergo box (unspent or spent output) by 64-hex box id: value, owner address, tokens, registers, the transaction that created it and the one that spent it.",
  inputSchema: {
    type: "object",
    properties: { box_id: { type: "string", description: "64-hex box id.", pattern: "^[0-9a-fA-F]{64}$" } },
    required: ["box_id"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const b = obj(await api.get(`/v1/boxes/${String(args.box_id).toLowerCase()}`, undefined, { signal }));
    const value = intString(b.value);
    const regs = obj(b.additionalRegisters);
    return compact({
      boxId: str(b.boxId),
      valueErg: value ? erg(value) : null,
      address: str(b.address),
      tokens: arr(b.assets).map((a) => {
        const o = obj(a);
        const amt = intString(o.amount);
        const d = num(o.decimals);
        return compact({ tokenId: str(o.tokenId), name: str(o.name), amount: amt ? (d ? units(amt, d) : amt) : null, rawUnits: d == null ? true : null });
      }),
      registers: Object.keys(regs).length
        ? Object.fromEntries(
            Object.entries(regs).map(([k, v]) => {
              const o = obj(v);
              return [k, typeof v === "string" ? v : compact({ value: str(o.renderedValue) ?? str(o.serializedValue), type: str(o.sigmaType) })];
            }),
          )
        : null,
      creationHeight: num(b.creationHeight),
      settlementHeight: num(b.settlementHeight),
      createdBy: str(b.transactionId),
      spentBy: str(b.spentTransactionId),
      unspent: b.spentTransactionId ? null : true,
      ergoTreeScript: str(b.ergoTreeScript) && str(b.ergoTreeScript)!.length <= 2000 ? str(b.ergoTreeScript) : null,
      link: str(b.boxId) ? link("box", str(b.boxId)!) : null,
    });
  },
};

export const CHAIN_TOOLS: readonly Tool[] = [search, networkStatus, getBlock, getToken, addressTransactions, getChart, richList, mempool, getBox];

export type { ToolContext };
