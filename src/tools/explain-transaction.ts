/**
 * Explain one Ergo transaction from ErgoScan's public API.
 *
 * Port of skills/ergoscan-transaction/scripts/explain_tx.py (its JSON output). Every number comes
 * from the API response: balance changes are inputs and outputs summed per address, the fee is the
 * box paid to the miner fee contract, a minted token is the one whose id equals the first input's
 * box id, a burned amount is what entered and did not leave. Amounts stay bigint / exact strings.
 */

import { ApiError, DEFAULT_API, FEE_TREE, erg, isP2pk, isoTime, link, short, signed, units, usd } from "../api.js";
import type { Api } from "../api.js";

type Obj = Record<string, unknown>;

export const TOKEN_LOOKUPS_MAX = 10;

/** The words ErgoScan uses for a transaction's main action (meaning.action): [label, family]. */
export const ACTIONS: ReadonlyMap<string, readonly [label: string, family: string]> = new Map([
  ["send", ["Transfer", "move"]],
  ["multisend", ["Multi-send", "move"]],
  ["self", ["Sent to self", "move"]],
  ["consolidate", ["Consolidation", "move"]],
  ["block-reward", ["Block reward", "mining"]],
  ["fee-collect", ["Block fees", "mining"]],
  ["miner-payout", ["Miner payout", "mining"]],
  ["rent", ["Storage rent", "mining"]],
  ["token-issue", ["Token issued", "token"]],
  ["nft-mint", ["NFT minted", "token"]],
  ["burn", ["Burn", "token"]],
  ["name-register", ["Name registered", "token"]],
  ["swap", ["Swap", "defi"]],
  ["order-place", ["Swap order", "defi"]],
  ["order-cancel", ["Order cancelled", "defi"]],
  ["lp-add", ["Add liquidity", "defi"]],
  ["lp-remove", ["Remove liquidity", "defi"]],
  ["pool-create", ["Pool created", "defi"]],
  ["stable-mint", ["Stablecoin mint", "defi"]],
  ["stable-redeem", ["Stablecoin redeem", "defi"]],
  ["loan", ["Loan", "defi"]],
  ["loan-repay", ["Loan repaid", "defi"]],
  ["stake", ["Deposit", "defi"]],
  ["unstake", ["Withdrawal", "defi"]],
  ["payout", ["Protocol payout", "defi"]],
  ["auction", ["Auction", "defi"]],
  ["bridge-out", ["Bridge out", "bridge"]],
  ["bridge-in", ["Bridge in", "bridge"]],
  ["mix", ["Mixing", "mixer"]],
  ["oracle-post", ["Oracle price post", "service"]],
  ["oracle-update", ["Oracle update", "service"]],
  ["service", ["Protocol upkeep", "service"]],
  ["contract-call", ["Contract call", "unknown"]],
  ["to-contract", ["Sent to contract", "unknown"]],
]);

// Actions where the actor is the one who receives: "to X", not "by X". A miner payout is one only when
// the miner claims its own reward (sub "claim"); a pool paying out (sub "pool") is the giver. Whatever
// the action, an actor who only gave is never "to".
const RECEIVING = new Set(["payout", "miner-payout", "block-reward", "fee-collect", "bridge-in", "unstake", "rent"]);

const CONFIDENCE = new Map([
  ["exact", "exact: a known contract or rule decided it"],
  ["flow", "from the money flow: no known contract, the label follows who paid whom"],
  ["guess", "a guess from the shape of the transaction"],
  ["unknown", "unknown"],
]);

// ── Python semantics the port relies on ──

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function obj(value: unknown): Obj {
  return isObj(value) ? value : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Python truthiness: None, False, 0, "", [] and {} are false. */
function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isObj(value)) return Object.keys(value).length > 0;
  return Boolean(value);
}

/** Python dict.get: a missing key is None. */
function get(o: Obj, key: string): unknown {
  return o[key] ?? null;
}

/** Python str() of a JSON value inside an f-string. */
function text(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  return String(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

/** Python int() of an amount: integer strings or numbers, exact. */
function int(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\s*[+-]?\d+\s*$/.test(value)) return BigInt(value.trim());
  throw new TypeError(`not an integer amount: ${JSON.stringify(value)}`);
}

function byKey(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Dollars of a nanoERG amount at the price of the time (api.usd prints "-0.00" as Python's Decimal does). */
function usdThen(nano: bigint, ergUsd: unknown): string | null {
  if (ergUsd === null || ergUsd === undefined) return null;
  return usd(nano, typeof ergUsd === "number" ? ergUsd : Number(ergUsd));
}

// ── Tokens ──

export interface AssetView {
  tokenId: string | null;
  name: unknown;
  decimals: number | null;
  /** Integer amount in base units. */
  amount: string;
  /** Amount scaled by decimals; the raw integer when decimals are unknown. */
  display: string;
}

interface TokenFact {
  name: unknown;
  decimals: number | null;
}

/** Names and decimals of tokens: first from the boxes, then (with an api) from the token card. */
export class TokenBook {
  readonly facts = new Map<string, TokenFact>();
  readonly missing: string[] = [];
  lookups = 0;
  private readonly api: Api | null;
  private readonly signal: AbortSignal | undefined;

  constructor(api: Api | null = null, signal?: AbortSignal) {
    this.api = api;
    this.signal = signal;
  }

  private fact(tokenId: string): TokenFact {
    let fact = this.facts.get(tokenId);
    if (!fact) {
      fact = { name: null, decimals: null };
      this.facts.set(tokenId, fact);
    }
    return fact;
  }

  see(asset: Obj): void {
    const fact = this.fact(String(asset.tokenId));
    if (fact.name === null && truthy(asset.name)) fact.name = asset.name;
    if (fact.decimals === null && isInt(asset.decimals)) fact.decimals = asset.decimals;
  }

  async fill(tokenIds: string[]): Promise<void> {
    for (const tokenId of tokenIds) {
      const fact = this.fact(tokenId);
      if (fact.name !== null && fact.decimals !== null) continue;
      if (!this.api || this.lookups >= TOKEN_LOOKUPS_MAX) {
        this.missing.push(tokenId);
        continue;
      }
      this.lookups++;
      let card: Obj;
      try {
        card = obj(await this.api.get(`/v1/tokens/${tokenId}`, { market: 0 }, { signal: this.signal }));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        this.missing.push(tokenId);
        continue;
      }
      fact.name = truthy(fact.name) ? fact.name : get(card, "name");
      if (fact.decimals === null && isInt(card.decimals)) fact.decimals = card.decimals;
      if (fact.name === null || fact.decimals === null) this.missing.push(tokenId);
    }
  }

  /** An amount of a token (null/undefined tokenId = ERG in nanoERG). */
  show(tokenId: unknown, amount: bigint): AssetView {
    if (tokenId === null || tokenId === undefined) {
      return { tokenId: null, name: "ERG", decimals: 9, amount: amount.toString(), display: erg(amount) };
    }
    const fact = this.facts.get(String(tokenId));
    const decimals = fact?.decimals ?? null;
    return {
      tokenId: tokenId as string,
      name: fact?.name ?? null,
      decimals,
      amount: amount.toString(),
      // Without known decimals the raw integer is the only honest number.
      display: decimals !== null ? units(amount, decimals) : amount.toString(),
    };
  }
}

function assetText(item: AssetView): string {
  const name = truthy(item.name) ? item.name : truthy(item.tokenId) ? short(item.tokenId) : "ERG";
  const unit = item.decimals !== null || item.tokenId === null ? "" : " (raw units)";
  return `${item.display.replace(/^\++/, "")} ${text(name)}${unit}`;
}

function plural(n: unknown, one: string, many: string): string {
  return `${text(n)} ${n === 1 ? one : many}`;
}

// ── Meaning ──

/** The `meaning` block of the result, with its ready sentence in `line`. Null when there is no meaning. */
export function meaningView(meaning: unknown, book: TokenBook = new TokenBook()): Obj | null {
  if (!isObj(meaning) || !truthy(meaning)) return null;
  const m = meaning;
  const action = get(m, "action");
  const known = typeof action === "string" ? ACTIONS.get(action) : undefined;
  const [label, family] = known ?? [truthy(action) ? text(action) : "Unknown", "unknown"];
  const conf = Object.hasOwn(m, "conf") ? get(m, "conf") : "exact";

  const side = (items: unknown): AssetView[] =>
    list(items).map((raw) => {
      const item = obj(raw);
      const token = get(item, "token");
      if (truthy(token)) book.see({ tokenId: token, name: get(item, "name"), decimals: get(item, "decimals") });
      return book.show(token, int(item.amount));
    });

  const gave = side(m.gave);
  const got = side(m.got);
  const sub = get(m, "sub");
  const receiving =
    typeof action === "string" && RECEIVING.has(action) && sub !== "pool" && !(gave.length > 0 && got.length === 0);
  const who = truthy(m.actorName) ? m.actorName : short(str(m.actor));
  let line = label;
  // The protocol's name from the API (0.8.1+ gateways), else its id.
  if (truthy(m.protocol) && m.protocol !== "ergo") line += ` (${text(truthy(m.protocolName) ? m.protocolName : m.protocol)})`;
  if (truthy(m.label)) line += `, ${text(m.label)}`;
  const count = get(m, "count");
  const count2 = get(m, "count2");
  if (action === "consolidate" && truthy(count)) line += `, ${text(count)} boxes into ${text(truthy(count2) ? count2 : 0)}`;
  else if (action === "multisend" && truthy(count)) line += ` to ${text(count)} addresses`;
  else if ((action === "fee-collect" || action === "rent") && truthy(count)) line += `, ${text(count)} boxes`;
  if (truthy(who)) line += ` ${receiving ? "to" : "by"} ${text(who)}`;
  if (action === "miner-payout" && sub === "pool" && truthy(count)) line += " to " + plural(count, "miner", "miners");
  if (truthy(m.counterparty) || truthy(m.counterpartyName)) {
    line += ` to ${text(truthy(m.counterpartyName) ? m.counterpartyName : short(str(m.counterparty)))}`;
  }
  if (truthy(m.chain)) line += ` (${action === "bridge-out" ? "to" : "from"} ${text(m.chain)})`;
  const parts: string[] = [];
  if (gave.length) parts.push("gave " + gave.map(assetText).join(", "));
  if (got.length) parts.push("got " + got.map(assetText).join(", "));
  if (parts.length) line += ": " + parts.join("; ");
  if (action === "miner-payout" && truthy(count2)) line += `, from ${plural(count2, "block reward", "block rewards")}`;
  const reShare = get(m, "reemission");
  if (truthy(reShare) && truthy(obj(reShare).amount)) {
    // EIP-27: the part of a block reward that goes to the re-emission contract.
    const re = obj(reShare);
    line += ` (+${assetText(book.show(get(re, "token"), int(re.amount)))} to re-emission)`;
  }
  const extras: string[] = [];
  for (const raw of list(m.extra)) {
    const e = obj(raw);
    const asset = obj(e.asset);
    if (!truthy(asset.amount)) continue;
    const to = e.role === "reemission" ? "re-emission" : truthy(e.name) ? text(e.name) : short(str(e.to));
    extras.push(`${assetText(book.show(get(asset, "token"), int(asset.amount)))} to ${to}`);
  }
  if (extras.length) {
    const more = extras.length > 2 ? ` and ${extras.length - 2} more` : "";
    line += "; also " + extras.slice(0, 2).join(", ") + more;
  }
  if (truthy(m.each)) {
    const each = obj(m.each);
    line += `, ${assetText(book.show(get(each, "token"), int(each.amount)))} each`;
  }
  const also = list(m.secondary).map((a) => (typeof a === "string" ? (ACTIONS.get(a)?.[0] ?? a) : text(a)));
  if (also.length) line += ". Also: " + also.join(", ");
  if (Object.hasOwn(m, "feePayer")) {
    const payer = m.feePayer;
    line += ". Fee paid by " + (truthy(payer) ? short(String(payer)) : "an executor bot");
  }
  return {
    action,
    label,
    family,
    protocol: get(m, "protocol"),
    protocolName: get(m, "protocolName"),
    confidence: conf,
    confidenceText: typeof conf === "string" ? (CONFIDENCE.get(conf) ?? conf) : conf,
    actor: get(m, "actor"),
    actorName: get(m, "actorName"),
    counterparty: get(m, "counterparty"),
    counterpartyName: get(m, "counterpartyName"),
    gave,
    got,
    secondary: truthy(m.secondary) ? m.secondary : [],
    stepLabel: get(m, "label"),
    venues: truthy(m.venues) ? m.venues : [],
    count,
    count2,
    feePayer: Object.hasOwn(m, "feePayer") ? get(m, "feePayer") : "actor",
    chain: get(m, "chain"),
    sub,
    truncated: truthy(m.truncated),
    line,
    raw: meaning,
  };
}

/**
 * One plain-words sentence from an API `meaning` object, e.g.
 * "Swap (ergodex) by 9ginYt…bgiv: gave 0.52 SigUSD; got 3.244312508 ERG".
 *
 * @param meaning the `meaning` object of a transaction, as the API gives it (in /v1/transactions/{id}
 *   and in every transaction of list endpoints). Null, undefined, a non-object or {} gives null.
 * @param book token names and decimals known so far, for example from the transaction's boxes
 *   (`book.see(asset)` for each box asset). The `gave`/`got` items add theirs to it. Without one,
 *   only the names and decimals carried by the meaning itself are used: any other token shows as a
 *   short id in raw units. No API calls are made.
 */
export function meaningLine(meaning: unknown, book: TokenBook = new TokenBook()): string | null {
  const view = meaningView(meaning, book);
  return view ? (view.line as string) : null;
}

// ── Transaction ──

interface Flow {
  address: string;
  isWallet: boolean;
  nano: bigint;
  tokens: Map<string, bigint>;
}

async function analyze(tx: Obj, book: TokenBook, apiBase: string): Promise<Obj> {
  const inputs = list(tx.inputs).map(obj);
  const outputs = list(tx.outputs).map(obj);
  let fee = 0n;
  const flows = new Map<string, Flow>();
  const tokenIn = new Map<string, bigint>();
  const tokenOut = new Map<string, bigint>();

  const flow = (box: Obj): Flow => {
    const address = truthy(box.address) ? String(box.address) : `ergoTree:${(str(box.ergoTree) ?? "").slice(0, 16)}`;
    let f = flows.get(address);
    if (!f) {
      f = { address, isWallet: isP2pk(str(box.ergoTree)), nano: 0n, tokens: new Map() };
      flows.set(address, f);
    }
    return f;
  };
  const add = (into: Map<string, bigint>, key: string, amount: bigint) => into.set(key, (into.get(key) ?? 0n) + amount);

  for (const box of inputs) {
    const f = flow(box);
    f.nano -= int(box.value);
    for (const raw of list(box.assets)) {
      const asset = obj(raw);
      book.see(asset);
      const id = String(asset.tokenId);
      const amount = int(asset.amount);
      add(f.tokens, id, -amount);
      add(tokenIn, id, amount);
    }
  }
  for (const box of outputs) {
    if (box.ergoTree === FEE_TREE) {
      fee += int(box.value);
      continue;
    }
    const f = flow(box);
    f.nano += int(box.value);
    for (const raw of list(box.assets)) {
      const asset = obj(raw);
      book.see(asset);
      const id = String(asset.tokenId);
      const amount = int(asset.amount);
      add(f.tokens, id, amount);
      add(tokenOut, id, amount);
    }
  }

  // Wallets (P2PK) that own inputs: the likely signers, and usually who paid the fee.
  const inputWallets = [...new Set(inputs.filter((b) => isP2pk(str(b.ergoTree))).map((b) => get(b, "address")))];
  const firstInput = inputs.length ? get(inputs[0] as Obj, "boxId") : null;
  const mintedIds = [...tokenOut.keys()].filter((t) => t === firstInput && !tokenIn.has(t));
  const burned = new Map<string, bigint>();
  for (const [t, n] of tokenIn) {
    const out = tokenOut.get(t) ?? 0n;
    if (n > out) burned.set(t, n - out);
  }
  const shown = new Set<string>();
  for (const f of flows.values()) for (const [t, d] of f.tokens) if (d !== 0n) shown.add(t);
  await book.fill([...new Set([...shown, ...mintedIds, ...burned.keys()])].sort(byKey));

  const price = truthy(tx.priceThen) ? tx.priceThen : null;
  const ergUsd = isObj(price) ? get(price, "ergUsd") : null;
  const rows: Obj[] = [];
  for (const f of flows.values()) {
    const tokens = [...f.tokens]
      .sort(([a], [b]) => byKey(a, b))
      .filter(([, d]) => d !== 0n)
      .map(([t, d]) => {
        const view = book.show(t, d);
        return { ...view, display: signed(view.display) };
      });
    if (f.nano === 0n && !tokens.length) continue;
    rows.push({
      address: f.address,
      isWallet: f.isWallet,
      ergNano: f.nano.toString(),
      erg: signed(erg(f.nano)),
      usdThen: usdThen(f.nano, ergUsd),
      tokens,
      link: f.address.startsWith("ergoTree:") ? null : link("address", f.address),
    });
  }
  rows.sort((a, b) => {
    const x = BigInt(a.ergNano as string);
    const y = BigInt(b.ergNano as string);
    return x < y ? -1 : x > y ? 1 : 0;
  });

  const height = get(tx, "inclusionHeight");
  const ts = get(tx, "timestamp");
  const meaning = isObj(tx.meaning) && truthy(tx.meaning) ? tx.meaning : null;
  const notes: string[] = [];
  if (book.missing.length) {
    notes.push(
      `${book.missing.length} token(s) without a known name or decimals: shown by id, in raw units where decimals are unknown.`,
    );
  }
  if (!meaning) notes.push("No plain-words summary from ErgoScan for this transaction: describe it from the flows only.");
  else if (truthy(meaning.truncated)) {
    notes.push("The transaction was too large for ErgoScan to read whole: its summary covers part of it.");
  }
  if (height === null) notes.push("Pending: not in a block yet, and it can still drop out of the mempool.");
  if (fee === 0n) {
    notes.push(
      height === null
        ? "No fee: no output pays the miner fee contract. Ergo has no minimum fee, so a miner may never pick it up."
        : "No fee: no output pays the miner fee contract. Ergo has no minimum fee and a miner included it anyway; 0 is the real fee, not a reading error.",
    );
  }
  if (ergUsd === null) notes.push("No ERG price for the time of this transaction: no dollar figures.");

  const id = get(tx, "id");
  const result: Obj = {
    id,
    status: height !== null ? "confirmed" : "pending",
    height,
    blockId: get(tx, "blockId"),
    time: truthy(ts) ? isoTime(Number(ts)) : null,
    confirmations: get(tx, "numConfirmations"),
    counts: {
      inputs: inputs.length,
      outputs: outputs.length,
      dataInputs: list(tx.dataInputs).length,
    },
    fee: { nanoErg: fee.toString(), erg: erg(fee), usdThen: usdThen(fee, ergUsd) },
  };
  // After the flows and before minted/burned, as in Python: names in the meaning reach those two.
  result.meaning = meaningView(meaning, book);
  result.inputWallets = inputWallets;
  result.flows = rows;
  result.minted = mintedIds.map((t) => book.show(t, tokenOut.get(t) ?? 0n));
  result.burned = [...burned].sort(([a], [b]) => byKey(a, b)).map(([t, n]) => book.show(t, n));
  result.priceThen = price;
  result.links = {
    tx: link("tx", text(id)),
    block: height !== null ? link("block", text(height)) : null,
    api: `${apiBase}/v1/transactions/${text(id)}`,
  };
  result.tokenLookups = book.lookups;
  result.notes = notes;
  return result;
}

export interface ExplainOptions {
  /** Fetch token cards for tokens the boxes do not name (up to 10 calls). Default true. */
  lookups?: boolean;
  signal?: AbortSignal;
}

/**
 * Same result as `explain_tx.py <txId> --format json`: one GET /v1/transactions/{id}, plus up to 10
 * GET /v1/tokens/{id}?market=0. Throws RangeError on a malformed id and ApiError when the call fails.
 * `apiCalls` counts the requests this call made (a retry inside Api.get is not counted).
 */
export async function explainTransaction(api: Api, txId: string, opts: ExplainOptions = {}): Promise<Record<string, unknown>> {
  const id = String(txId ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) throw new RangeError("a transaction id is 64 hex characters");
  const tx = await api.get(`/v1/transactions/${id}`, undefined, { signal: opts.signal });
  if (!isObj(tx)) throw new ApiError(200, "bad_json", api.url(`/v1/transactions/${id}`));
  const book = new TokenBook(opts.lookups === false ? null : api, opts.signal);
  const result = await analyze(tx, book, api.publicUrl);
  result.apiCalls = 1 + book.lookups;
  return result;
}

/**
 * Same as `explain_tx.py --file saved.json`: a saved /v1/transactions/{id} response (object or JSON
 * text). Offline when `api` is null or `lookups` is false; otherwise token cards are fetched as online.
 */
export async function explainSaved(tx: unknown, api: Api | null, opts: ExplainOptions = {}): Promise<Record<string, unknown>> {
  const parsed: unknown = typeof tx === "string" ? JSON.parse(tx) : tx;
  if (!isObj(parsed)) throw new TypeError("a saved transaction is a JSON object");
  const book = new TokenBook(opts.lookups === false ? null : api, opts.signal);
  const result = await analyze(parsed, book, api?.publicUrl ?? DEFAULT_API);
  result.apiCalls = book.lookups;
  return result;
}
