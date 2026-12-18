/**
 * Tools of 0.7.0 for contract work (after an investigation of Rosen watcher boxes, 18 Dec 2026): a transaction
 * box by box with registers, and the chain of one contract's box across transactions. Both read the
 * same public API as the rest: /v1/transactions/{id} on api.ergoscan.me carries every box with
 * registers as { serializedValue, sigmaType, renderedValue }, the creating and spending transactions,
 * and the decompiled script.
 */

import { ApiError, FEE_TREE, erg, isP2pk, isoTime, link, units } from "../api.js";
import { meaningBrief } from "./chain.js";
import { TokenBook } from "./explain-transaction.js";
import { ArgumentError, arr, compact, intString, num, obj, str, type Tool, type ToolContext } from "./types.js";

type Obj = Record<string, unknown>;
type Api = ToolContext["api"];

const TX_ID = "^[0-9a-fA-F]{64}$";
const REGISTER_MAX = 300;
const SCRIPT_MAX = 6000;

const cut = (text: string | null, max: number): string | null => (text == null ? null : text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text);

/** Registers R4–R9 as { type, value } (value = the API's rendered value), optionally with the raw hex. */
export function registersOf(b: Obj, raw = false): Obj | null {
  const regs = obj(b.additionalRegisters);
  const keys = Object.keys(regs).sort();
  if (!keys.length) return null;
  return Object.fromEntries(
    keys.map((k) => {
      const v = regs[k];
      if (typeof v === "string") return [k, compact({ hex: cut(v, REGISTER_MAX) })];
      const o = obj(v);
      const value = str(o.renderedValue) ?? str(o.serializedValue);
      return [k, compact({ type: str(o.sigmaType), value: cut(value, REGISTER_MAX), hex: raw ? cut(str(o.serializedValue), REGISTER_MAX) : null })];
    }),
  );
}

/** Tokens of a box with names and amounts in token units (raw units when decimals are unknown). */
export function tokensOf(b: Obj): Obj[] {
  return arr(b.assets).map((a) => {
    const o = obj(a);
    const amount = intString(o.amount);
    const decimals = num(o.decimals);
    return compact({ tokenId: str(o.tokenId), name: str(o.name), amount: amount ? units(amount, decimals) : null, rawUnits: decimals == null ? true : null });
  });
}

/** Short keys (A1, A2…) for the addresses of a set of boxes, so a long contract address is written once. */
export class AddressBook {
  private readonly keys = new Map<string, string>();
  readonly rows: Obj[] = [];
  constructor(private readonly names: Record<string, { name?: string; category?: string | null; current?: boolean }> = {}) {}
  key(b: Obj, withScript: boolean): string | null {
    const address = str(b.address);
    if (!address) return null;
    let k = this.keys.get(address);
    if (!k) {
      k = `A${this.keys.size + 1}`;
      this.keys.set(address, k);
      const tree = str(b.ergoTree);
      const n = Object.hasOwn(this.names, address) ? this.names[address] : undefined;
      this.rows.push(
        compact({
          key: k,
          address,
          kind: tree === FEE_TREE ? "miner fee" : isP2pk(tree) ? "wallet" : "contract",
          name: n?.name ? (n.current === false ? `${n.name} (earlier)` : n.name) : null,
          nameKind: n?.category ?? null,
          boxes: 0,
          script: withScript && tree && !isP2pk(tree) && tree !== FEE_TREE ? cut(str(b.ergoTreeScript), SCRIPT_MAX) : null,
          link: address.length <= 120 ? link("address", address) : null,
        }),
      );
    }
    const row = this.rows.find((r) => r.key === k)!;
    row.boxes = (num(row.boxes) ?? 0) + 1;
    return k;
  }
}

/** ErgoScan's names of the addresses in a transaction; an empty map when there are none or the call fails. */
export async function txNames(api: Api, txId: string, signal: AbortSignal): Promise<Record<string, { name?: string; category?: string | null; current?: boolean }>> {
  const res = await api.get(`/v1/transactions/${txId}/names`, undefined, { signal }).catch(() => null);
  const names = res && typeof res === "object" ? (res as Obj).names : null;
  return names && typeof names === "object" ? (names as Record<string, { name?: string }>) : {};
}

const SIDES = { inputs: "input", data_inputs: "data input", outputs: "output" } as const;
type Side = keyof typeof SIDES;

const getTransaction: Tool = {
  name: "get_transaction",
  title: "Get an Ergo transaction box by box",
  description:
    "One Ergo transaction as its boxes, for contract and protocol analysis: every input, data input and output in order (INPUTS(0), OUTPUTS(1)…) with box id, owner, ERG, tokens, registers R4–R9 (type and value), the transaction that created each input and the one that spent each output. Long contract addresses are listed once under `addresses` and boxes point to them by key (A1, A2…). Decompiled scripts only on request. For what a transaction did in plain words (who paid whom, the fee, the meaning) use explain_transaction instead.",
  inputSchema: {
    type: "object",
    properties: {
      tx_id: { type: "string", description: "64-hex transaction id (an ergoscan.me/tx link works too).", pattern: TX_ID },
      side: { type: "string", enum: ["all", "inputs", "data_inputs", "outputs"], description: "Which boxes (default all: inputs, then data inputs, then outputs)." },
      limit: { type: "integer", description: "Boxes to return (1–100, default 40).", minimum: 1, maximum: 100 },
      offset: { type: "integer", description: "Skip this many boxes of the chosen side(s), for the next page.", minimum: 0, maximum: 10000 },
      include_scripts: { type: "boolean", description: "Add each contract's decompiled script to `addresses` (once per contract, cut at 6000 characters). Default false." },
      raw_registers: { type: "boolean", description: "Add each register's serialized hex next to its value. Default false." },
    },
    required: ["tx_id"],
    additionalProperties: false,
  },
  tooLarge: "Ask for fewer boxes (limit: 20) or one side (side: \"outputs\"), without include_scripts.",
  async run(args, { api, signal }) {
    const txId = String(args.tx_id).toLowerCase();
    const side = ((args.side as string | undefined) ?? "all") as "all" | Side;
    const limit = (args.limit as number | undefined) ?? 40;
    const offset = (args.offset as number | undefined) ?? 0;
    const withScripts = args.include_scripts === true;
    const raw = args.raw_registers === true;
    let tx: Obj;
    try {
      tx = obj(await api.get(`/v1/transactions/${txId}`, undefined, { signal }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { found: false, txId, message: "No transaction with this id on chain or in the mempool." };
      throw error;
    }
    const names = await txNames(api, txId, signal);
    const book = new AddressBook(names);
    const tokenBook = new TokenBook();
    const sides: Side[] = side === "all" ? ["inputs", "data_inputs", "outputs"] : [side];
    const listed = sides.flatMap((s) => arr(tx[s === "data_inputs" ? "dataInputs" : s]).map((b, i) => ({ s, i, b: obj(b) })));
    for (const s of ["inputs", "dataInputs", "outputs"]) for (const b of arr(tx[s])) for (const a of arr(obj(b).assets)) tokenBook.see(obj(a));
    const page = listed.slice(offset, offset + limit);
    const boxes = page.map(({ s, i, b }) => {
      const value = intString(b.value);
      const tokens = tokensOf(b);
      const spent = str(b.spentTransactionId);
      return compact({
        side: SIDES[s],
        index: i,
        boxId: str(b.boxId),
        owner: book.key(b, withScripts),
        erg: value ? erg(value) : null,
        tokens: tokens.length ? tokens : null,
        registers: registersOf(b, raw),
        creationHeight: num(b.creationHeight),
        createdBy: s === "outputs" ? null : str(b.outputTransactionId) ?? str(b.transactionId),
        spentBy: s === "outputs" ? spent : null,
        unspent: s === "outputs" && tx.inclusionHeight != null && !spent ? true : null,
      });
    });
    const confirmed = tx.inclusionHeight != null;
    const more = offset + page.length < listed.length;
    return compact({
      id: str(tx.id) ?? txId,
      status: confirmed ? "confirmed" : "pending",
      height: num(tx.inclusionHeight),
      time: isoTime(num(tx.timestamp)),
      confirmations: num(tx.numConfirmations),
      sizeBytes: num(tx.size),
      meaning: meaningBrief(tx.meaning, tokenBook),
      counts: { inputs: arr(tx.inputs).length, dataInputs: arr(tx.dataInputs).length, outputs: arr(tx.outputs).length },
      addresses: book.rows,
      boxes,
      shown: listed.length > page.length ? `${page.length} of ${listed.length} boxes from ${offset}` : null,
      nextCall: more ? { tool: "get_transaction", arguments: compact({ tx_id: txId, side, limit, offset: offset + page.length, include_scripts: withScripts || null, raw_registers: raw || null }) } : null,
      notes: [
        "Registers longer than 300 characters are cut; get_box shows one box whole.",
        withScripts ? null : "Scripts are left out; include_scripts: true adds each contract's script once, inspect_contract reads one in full.",
      ].filter(Boolean),
      link: link("tx", str(tx.id) ?? txId),
    });
  },
};

// ── trace_box ──

const TRACE_TIME_MS = 30_000;
const nonEmpty = (list: (string | null)[]): string[] | null => {
  const kept = list.filter((x): x is string => !!x);
  return kept.length ? kept : null;
};
const short = (a: string | null): string | null => (a && a.length > 60 ? `${a.slice(0, 10)}…${a.slice(-6)}` : a);
const tokenIds = (b: Obj): Set<string> => new Set(arr(b.assets).map((a) => str(obj(a).tokenId)?.toLowerCase()).filter((x): x is string => !!x));
const regText = (v: unknown): string | null => (typeof v === "string" ? v : str(obj(v).renderedValue) ?? str(obj(v).serializedValue));

/** The candidate box that continues `from`: most shared tokens, then the same R4; null when none. */
export function pickNext(from: Obj, candidates: Obj[]): Obj | null {
  if (!candidates.length) return null;
  const mine = tokenIds(from);
  const r4 = regText(obj(from.additionalRegisters).R4);
  let best = candidates[0]!;
  let bestScore = -1;
  for (const c of candidates) {
    let score = 0;
    for (const id of tokenIds(c)) if (mine.has(id)) score += 10;
    if (r4 != null && regText(obj(c.additionalRegisters).R4) === r4) score += 5;
    if (score > bestScore) [best, bestScore] = [c, score];
  }
  return best;
}

/** What changed from one state of a box to the next: ERG, token amounts, registers, owner. */
export function boxChanges(prev: Obj, next: Obj): Obj | null {
  const a = BigInt(intString(prev.value) ?? "0");
  const b = BigInt(intString(next.value) ?? "0");
  const amounts = (box: Obj) => new Map(arr(box.assets).map((x) => [str(obj(x).tokenId) ?? "", obj(x)]));
  const before = amounts(prev);
  const after = amounts(next);
  const tokens: Obj[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const p = before.get(id);
    const n = after.get(id);
    const pa = intString(p?.amount) ?? "0";
    const na = intString(n?.amount) ?? "0";
    if (pa === na) continue;
    const decimals = num((n ?? p)!.decimals);
    tokens.push(compact({ tokenId: id, name: str((n ?? p)!.name), from: units(pa, decimals), to: units(na, decimals) }));
  }
  const rp = obj(prev.additionalRegisters);
  const rn = obj(next.additionalRegisters);
  const registers: Obj = {};
  for (const k of [...new Set([...Object.keys(rp), ...Object.keys(rn)])].sort()) {
    const x = regText(rp[k]);
    const y = regText(rn[k]);
    if (x !== y) registers[k] = compact({ from: cut(x, 120), to: cut(y, 120) });
  }
  const out = compact({
    erg: a === b ? null : `${b > a ? "+" : "-"}${erg(b > a ? b - a : a - b)}`,
    tokens: tokens.length ? tokens : null,
    registers: Object.keys(registers).length ? registers : null,
    owner: str(prev.address) !== str(next.address) ? str(next.address) : null,
  });
  return Object.keys(out).length ? out : null;
}

const traceBox: Tool = {
  name: "trace_box",
  title: "Trace an Ergo box through its contract's history",
  description:
    "The history of one contract's state box (a pool, a bank, an order, a watcher's collateral), not of money: for where ERG or tokens went, use trace_funds. Follows the box from transaction to transaction, forward to now or backward to its start: each step is the transaction that spent it and the box of the same contract it created, with what changed (ERG, token amounts, registers). Where the contract's chain ends, lists the outputs that took the box's value. follow: \"token\" follows a state NFT even when the contract changes.",
  inputSchema: {
    type: "object",
    properties: {
      box_id: { type: "string", description: "64-hex box id to start from (an ergoscan.me/box link works too).", pattern: TX_ID },
      direction: { type: "string", enum: ["forward", "backward"], description: "forward (default): what became of it; backward: where it came from." },
      follow: { type: "string", enum: ["contract", "token"], description: "contract (default): the next box guarded by the same script; token: the next box holding token_id." },
      token_id: { type: "string", description: "Token to follow (64 hex), with follow: \"token\".", pattern: TX_ID },
      max_hops: { type: "integer", description: "Transactions to walk (1–20, default 10).", minimum: 1, maximum: 20 },
    },
    required: ["box_id"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const started = Date.now();
    const boxId = String(args.box_id).toLowerCase();
    const forward = args.direction !== "backward";
    const follow = args.follow === "token" ? "token" : "contract";
    const tokenId = (args.token_id as string | undefined)?.toLowerCase();
    if (follow === "token" && !tokenId) throw new ArgumentError("follow: \"token\" needs token_id.");
    const maxHops = (args.max_hops as number | undefined) ?? 10;
    let start: Obj;
    try {
      start = obj(await api.get(`/v1/boxes/${boxId}`, undefined, { signal }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { found: false, boxId, message: "No box with this id." };
      throw error;
    }
    if (tokenId && !tokenIds(start).has(tokenId)) return { found: false, boxId, message: "This box does not hold that token; start from a box that does (find_boxes by token)." };
    const continues = (from: Obj) => (c: Obj) => (follow === "token" ? tokenIds(c).has(tokenId!) : str(c.ergoTree) === str(from.ergoTree));
    const hops: Obj[] = [];
    let cur = start;
    // The creating transaction: on an input of a transaction it is outputTransactionId; on a box or an output, transactionId.
    let curIsInput = false;
    let end: Obj | null = null;
    for (let hop = 1; hop <= maxHops; hop++) {
      if (Date.now() - started > TRACE_TIME_MS) break;
      const txId = forward ? str(cur.spentTransactionId) : curIsInput ? str(cur.outputTransactionId) : str(cur.transactionId);
      if (!txId) {
        end = forward
          ? { reason: "unspent", message: "The last box is not spent yet: it is the contract's current state." }
          : { reason: "start", message: "No creating transaction known." };
        break;
      }
      const tx = obj(await api.get(`/v1/transactions/${txId}`, undefined, { signal }));
      const side = arr(forward ? tx.outputs : tx.inputs).map(obj);
      const candidates = side.filter(continues(cur));
      const next = pickNext(cur, candidates);
      const action = obj(meaningBrief(tx.meaning)).line ?? null;
      if (!next) {
        const mine = tokenIds(cur);
        const others = side
          .filter((b) => str(b.ergoTree) !== FEE_TREE)
          .map((b) => ({ b, shared: [...tokenIds(b)].filter((id) => mine.has(id)).length, value: BigInt(intString(b.value) ?? "0") }))
          .sort((x, y) => y.shared - x.shared || (y.value > x.value ? 1 : y.value < x.value ? -1 : 0))
          .slice(0, 6);
        const names = forward ? await txNames(api, txId, signal) : {};
        end = compact({
          reason: forward ? "ended" : "began",
          txId,
          height: num(tx.inclusionHeight),
          time: isoTime(num(tx.timestamp)),
          action,
          message: forward
            ? `Spent by this transaction, which created no box ${follow === "token" ? "holding the token" : "of the same contract"}. wentTo lists its outputs: where the ERG and tokens went (those sharing the box's tokens first).`
            : `Created by this transaction from boxes ${follow === "token" ? "without the token" : "of other contracts"}: its inputs below.`,
          [forward ? "wentTo" : "cameFrom"]: others.map(({ b }) =>
            compact({
              boxId: str(b.boxId),
              address: str(b.address),
              name: Object.hasOwn(names, str(b.address) ?? "") ? names[str(b.address)!]!.name ?? null : null,
              kind: isP2pk(str(b.ergoTree)) ? "wallet" : "contract",
              erg: intString(b.value) ? erg(intString(b.value)!) : null,
              tokens: tokensOf(b).length ? tokensOf(b).slice(0, 8) : null,
            }),
          ),
          link: link("tx", txId),
        });
        break;
      }
      hops.push(
        compact({
          hop: forward ? hop : -hop,
          txId,
          height: num(tx.inclusionHeight),
          time: isoTime(num(tx.timestamp)),
          action,
          boxId: str(next.boxId),
          erg: intString(next.value) ? erg(intString(next.value)!) : null,
          changes: forward ? boxChanges(cur, next) : boxChanges(next, cur),
          otherCandidates: candidates.length > 1 ? candidates.length - 1 : null,
        }),
      );
      cur = next;
      curIsInput = !forward;
    }
    const last = str(cur.boxId) ?? boxId;
    const stoppedEarly = !end;
    return compact({
      direction: forward ? "forward" : "backward",
      follow,
      tokenId: tokenId ?? null,
      start: compact({
        boxId: str(start.boxId) ?? boxId,
        address: str(start.address),
        erg: intString(start.value) ? erg(intString(start.value)!) : null,
        tokens: tokensOf(start).length ? tokensOf(start) : null,
        registers: registersOf(start),
        createdBy: str(start.transactionId),
        spentBy: str(start.spentTransactionId),
      }),
      hops,
      end,
      nextCall: stoppedEarly ? { tool: "trace_box", arguments: compact({ box_id: last, direction: forward ? "forward" : "backward", follow, token_id: tokenId ?? null, max_hops: maxHops }) } : null,
      notes: nonEmpty([
        hops.some((h) => h.otherCandidates) ? "otherCandidates: the transaction made more than one box that could continue; the one sharing most tokens (then the same R4) was taken." : null,
        stoppedEarly ? `Stopped after ${hops.length} steps (max_hops or time); nextCall goes on from box ${short(last)}.` : null,
      ]),
      link: link("box", str(start.boxId) ?? boxId),
    });
  },
};

export const BOX_TOOLS: readonly Tool[] = [getTransaction, traceBox];
