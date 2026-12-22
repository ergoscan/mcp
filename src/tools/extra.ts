/**
 * Tools of 0.6.0 (comparison with other explorers' MCP servers, 17 Dec 2026): a token's transfer tape
 * and market, a contract's script, box search, NFTs, storage rent, a read-only escape hatch to any API
 * GET, and a way to tell us what went wrong. Each reads the same public API as the rest.
 */

import { ApiError, erg, HEX64, isoTime, link, SITE, units } from "../api.js";
import { meaningBrief, ADDRESS } from "./chain.js";
import { markOfToken, markView, type MarkView } from "./marks.js";
import { tokenIdOf } from "./more.js";
import { API_GET_PATHS, EXPLORER_GET_PATHS } from "./api-paths.js";
import { ArgumentError, arr, compact, intString, num, obj, str, type Tool, type ToolContext } from "./types.js";

type Obj = Record<string, unknown>;

const BLOCKS_PER_DAY = 720;
const round = (v: number | null, digits = 2): number | null => (v == null ? null : Math.round(v * 10 ** digits) / 10 ** digits);
/** Six significant digits: tiny prices stay readable instead of rounding to 0. */
const sig = (v: number | null): number | null => (v == null ? null : Number(v.toPrecision(6)));
const cut = (text: string | null, max: number): string | null => (text == null ? null : text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text);
/** Up to `max` addresses; a long contract address (P2S, hundreds of characters) is shortened, as on the site. */
const ids = (v: unknown, max = 3): string[] =>
  arr(v)
    .map(str)
    .filter((s): s is string => !!s)
    .slice(0, max)
    .map((a) => (a.length > 100 ? `${a.slice(0, 10)}…${a.slice(-6)} (contract)` : a));

/** Blocks to a rough wait in words (2-minute blocks). */
export function blocksToWait(blocks: number | null): string | null {
  if (blocks == null) return null;
  if (blocks <= 0) return "now";
  const minutes = blocks * 2;
  if (minutes < 120) return `about ${minutes} minutes`;
  if (minutes < 48 * 60) return `about ${Math.round(minutes / 60)} hours`;
  return `about ${Math.round(minutes / 1440)} days`;
}

/** Name and decimals of a token (one cached API call). Unknown decimals stay null: amounts are then raw units. */
async function tokenFacts(api: ToolContext["api"], id: string, signal: AbortSignal): Promise<{ name: string | null; decimals: number | null; mark: MarkView | null }> {
  try {
    const t = obj(await api.get(`/v1/tokens/${id}`, { market: 0 }, { signal }));
    return { name: str(t.name), decimals: num(t.decimals), mark: markView(t.mark) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { name: null, decimals: null, mark: null };
    throw error;
  }
}

/** A box in a short form: value, owner, tokens (scaled when the API names the decimals), registers in short. */
export function boxBrief(b: Obj): Obj {
  const value = intString(b.value);
  const regs = obj(b.additionalRegisters);
  return compact({
    boxId: str(b.boxId),
    valueErg: value ? erg(value) : null,
    address: str(b.address),
    tokens: arr(b.assets)
      .slice(0, 10)
      .map((a) => {
        const o = obj(a);
        const raw = intString(o.amount);
        const decimals = num(o.decimals);
        return compact({ tokenId: str(o.tokenId), name: str(o.name), amount: raw ? units(raw, decimals) : null, rawUnits: decimals == null ? true : null });
      }),
    moreTokens: arr(b.assets).length > 10 ? arr(b.assets).length - 10 : null,
    registers: Object.keys(regs).length
      ? Object.fromEntries(
          Object.entries(regs).map(([k, v]) => {
            const o = obj(v);
            return [k, typeof v === "string" ? cut(v, 200) : compact({ value: cut(str(o.renderedValue) ?? str(o.serializedValue), 200), type: str(o.sigmaType) })];
          }),
        )
      : null,
    creationHeight: num(b.creationHeight),
    spent: b.spentTransactionId === undefined ? null : b.spentTransactionId !== null,
    spentBy: str(b.spentTransactionId),
    link: str(b.boxId) ? link("box", str(b.boxId)!) : null,
  });
}

// ── token_transfers ──

const FLOWS: Record<string, string> = { transfers: "all", swaps: "swap", mint_burn: "mintburn" };

const tokenTransfers: Tool = {
  name: "token_transfers",
  title: "Ergo token transfers",
  description:
    "The transfer tape of one Ergo token, newest first: who sent how much to whom, with ErgoScan's one-line meaning. flow \"transfers\" (default) is moves between owners, \"swaps\" is buys and sells on ErgoDEX and Lithos, \"mint_burn\" is issuance and burns. Page with the returned cursor. For who holds it now use token_holders.",
  inputSchema: {
    type: "object",
    properties: {
      token: { type: "string", description: "Token id (64 hex) or name/ticker, e.g. \"SigUSD\".", minLength: 1, maxLength: 200 },
      flow: { type: "string", enum: ["transfers", "swaps", "mint_burn"], description: "Which moves (default transfers)." },
      limit: { type: "integer", description: "Rows (1–50, default 20).", minimum: 1, maximum: 50 },
      cursor: { type: "string", description: "nextCursor from the previous page.", maxLength: 200 },
    },
    required: ["token"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const { id, byName } = await tokenIdOf(api, String(args.token), signal);
    if (!id) return { query: args.token, found: false, message: "No token with this name or ticker on ErgoScan." };
    const flow = (args.flow as string | undefined) ?? "transfers";
    const limit = (args.limit as number | undefined) ?? 20;
    const cursor = (args.cursor as string | undefined) ?? undefined;
    const [facts, tape] = await Promise.all([
      tokenFacts(api, id, signal),
      api.get(`/v1/tokens/${id}/txs`, { flow: FLOWS[flow] ?? "all", limit, cursor }, { signal }).then(obj),
    ]);
    const page = obj(tape.pagination);
    const scale = (raw: string | null) => (raw ? units(raw.replace(/^-/, ""), facts.decimals) : null);
    const rows = arr(tape.items).map((t) => {
      const o = obj(t);
      const kind = str(o.kind);
      const net = intString(o.net);
      const moved = intString(o.moved);
      return compact({
        id: str(o.id),
        time: isoTime(num(o.timestamp)),
        height: num(o.inclusionHeight),
        kind,
        // A transfer moves `moved` between owners; a mint or burn changes the supply by `net`. A swap's amounts are in its meaning.
        amount: kind === "transfer" ? scale(moved) : kind === "mint" || kind === "burn" ? scale(net) : null,
        from: ids(o.from),
        fromCount: arr(o.from).length > 3 ? arr(o.from).length : null,
        to: ids(o.to),
        toCount: arr(o.to).length > 3 ? arr(o.to).length : null,
        meaning: meaningBrief(o.meaning)?.line ?? null,
        link: str(o.id) ? link("tx", str(o.id)!) : null,
      });
    });
    const next = page.hasMore === true ? str(page.nextCursor) : null;
    return compact({
      token: compact({ id, name: facts.name, mark: facts.mark, decimals: facts.decimals, link: link("token", id) }),
      lookedUpByName: byName ? true : null,
      flow,
      total: num(page.total) || (rows.length ? null : 0),
      transfers: rows,
      rawUnits: facts.decimals == null ? true : null,
      nextCursor: next,
      nextCall: next ? { tool: "token_transfers", arguments: { token: id, flow, limit, cursor: next } } : null,
      note: byName ? "Looked up by name: ErgoScan's best match. Names are not unique on Ergo; get_token lists look-alikes." : null,
    });
  },
};

// ── token_market ──

/** The pools endpoint lists at most this many (gateway: limit 1–40, default 15). */
const POOLS_MAX = 40;

const tokenMarket: Tool = {
  name: "token_market",
  title: "Ergo token price and pools",
  description:
    "Where an Ergo token trades and at what price: price in ERG and USD from the deepest pool, and its DEX pools (up to the 40 deepest) with pair, reserves, liquidity (TVL in ERG), 7-day volume and fee. Use for \"what is X worth\", \"where can I swap X\", \"how deep is the market\". No price history here; ERG/USD history is in get_chart.",
  inputSchema: {
    type: "object",
    properties: {
      token: { type: "string", description: "Token id (64 hex) or name/ticker, e.g. \"rsADA\".", minLength: 1, maxLength: 200 },
      pools: { type: "integer", description: "Pools to list, deepest first (0–40, default 10).", minimum: 0, maximum: 40 },
    },
    required: ["token"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const { id, byName } = await tokenIdOf(api, String(args.token), signal);
    if (!id) return { query: args.token, found: false, message: "No token with this name or ticker on ErgoScan." };
    const limit = (args.pools as number | undefined) ?? 10;
    const orEmpty = async (path: string, query?: Record<string, number>): Promise<Obj> => {
      try {
        return obj(await api.get(path, query, { signal }));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return {};
        throw error;
      }
    };
    const [price, pools, mark] = await Promise.all([
      orEmpty(`/v1/tokens/${id}/price`),
      orEmpty(`/v1/tokens/${id}/pools`, { limit: POOLS_MAX }),
      markOfToken(api, id, signal),
    ]);
    const best = obj(price.pool);
    const all = arr(pools.pools).map(obj);
    all.sort((a, b) => (num(b.tvlErg) ?? 0) - (num(a.tvlErg) ?? 0));
    const rows = all.slice(0, limit).map((p) => {
      // Two sides with one symbol (or none) would share one key.
      const [bs, qs] = [str(p.baseSymbol) ?? "base", str(p.quoteSymbol) ?? "quote"];
      const [bk, qk] = bs === qs ? [`${bs} (base)`, `${qs} (quote)`] : [bs, qs];
      return compact({
        id: str(p.id),
        venue: str(p.venueName) ?? str(p.venue),
        kind: str(p.kind),
        pair: str(p.baseSymbol) && str(p.quoteSymbol) ? `${str(p.baseSymbol)}/${str(p.quoteSymbol)}` : null,
        reserves: compact({ [bk]: num(p.baseReserve), [qk]: num(p.quoteReserve) }),
        tvlErg: round(num(p.tvlErg), 2),
        volume7dErg: round(num(p.vol7dErg), 2),
        feePct: num(p.feePct),
        lastTradeHeight: num(p.lastHeight),
      });
    });
    const symbol = str(price.symbol);
    return compact({
      token: compact({ id, symbol, mark, link: link("token", id) }),
      lookedUpByName: byName ? true : null,
      price: compact({
        erg: num(price.priceErg),
        usd: sig(num(price.priceUsd)),
        ergUsd: round(num(price.ergUsd), 6),
        ergUsdSource: str(price.ergUsdSource),
        from: str(best.venueName) ? compact({ venue: str(best.venueName), poolId: str(best.id), depthErg: round(num(best.depthErg), 2), via: str(best.via) }) : null,
      }),
      poolsTotal: all.length < POOLS_MAX ? all.length : null,
      pools: rows,
      notes: all.length >= POOLS_MAX ? [`The API lists the ${POOLS_MAX} deepest pools of a token; there may be more, thinner ones.`] : null,
      found: price.priceErg == null && !all.length ? false : null,
      message: price.priceErg == null && !all.length ? "No DEX pool trades this token, so ErgoScan has no price for it." : null,
      note: "Prices come from on-chain DEX pools (USD through the ERG/USD oracle); thin pools give rough prices: check depthErg.",
    });
  },
};

// ── inspect_contract ──

type Settled = { ok: Obj } | { error: unknown };
/** A call that may fail without failing the tool; cancellation still ends the tool. */
async function settle(p: Promise<unknown>): Promise<Settled> {
  try {
    return { ok: obj(await p) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { error };
  }
}
const okOf = (r: Settled | null): Obj | null => (r && "ok" in r ? r.ok : null);
const statusOf = (r: Settled | null): number | null => (r && "error" in r && r.error instanceof ApiError ? r.error.status : null);
const refused = (r: Settled | null) => statusOf(r) === 400;
const notFound = (r: Settled | null) => statusOf(r) === 404;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 to bytes (no checksum check: the API checks addresses). Null when a character is not base58. */
export function base58Bytes(text: string): Uint8Array | null {
  let n = 0n;
  for (const ch of text) {
    const v = B58.indexOf(ch);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of text) {
    if (ch !== "1") break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

/** What an Ergo address holds: P2PK (a public key), P2SH (a script hash) or P2S (the ErgoTree itself). */
export function addressTree(address: string): { type: "P2PK" | "P2SH" | "P2S" | null; mainnet: boolean; ergoTree: string | null } {
  const bytes = base58Bytes(address.trim());
  if (!bytes || bytes.length < 6) return { type: null, mainnet: false, ergoTree: null };
  const head = bytes[0]!;
  const body = Buffer.from(bytes.subarray(1, bytes.length - 4)).toString("hex");
  const type = ({ 1: "P2PK", 2: "P2SH", 3: "P2S" } as const)[(head & 0x0f) as 1 | 2 | 3] ?? null;
  return { type, mainnet: (head & 0xf0) === 0x00, ergoTree: type === "P2PK" ? `0008cd${body}` : type === "P2S" ? body : null };
}

const inspectContract: Tool = {
  name: "inspect_contract",
  title: "Inspect an Ergo contract",
  description:
    "What an Ergo contract is: its decompiled script (ErgoScript-like tree) and constants, the name ErgoScan knows for it (DEX pool, bank, protocol), size, and how many boxes it holds now. Give an address, a box id, or an ErgoTree hex. A wallet address (P2PK) has no script: the tool says so.",
  inputSchema: {
    type: "object",
    properties: {
      address: { type: "string", description: "A contract (P2S) or any Ergo address.", pattern: ADDRESS, maxLength: 5000 },
      box_id: { type: "string", description: "A 64-hex box id: inspects the contract that guards it.", pattern: "^[0-9a-fA-F]{64}$" },
      ergo_tree: { type: "string", description: "ErgoTree hex (for a contract that may not be on chain yet).", pattern: "^[0-9a-fA-F]{4,20000}$" },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const given = [args.address, args.box_id, args.ergo_tree].filter((v) => typeof v === "string" && v.trim()).length;
    if (given !== 1) throw new ArgumentError("Give exactly one of address, box_id or ergo_tree.");
    let address = typeof args.address === "string" ? args.address.trim() : null;
    let tree: string | null = typeof args.ergo_tree === "string" ? args.ergo_tree.toLowerCase() : null;
    let script: string | null = null;
    let constants: string | null = null;
    let type: string | null = null;
    if (typeof args.box_id === "string") {
      const b = obj(await api.get(`/v1/boxes/${args.box_id.toLowerCase()}`, undefined, { signal }));
      address = str(b.address);
      tree = str(b.ergoTree);
      script = str(b.ergoTreeScript)?.replace(/^Right\((.*)\)$/s, "$1") ?? null;
      constants = str(b.ergoTreeConstants);
    }
    if (address) {
      const at = addressTree(address);
      type = at.type;
      if (!at.type) return { address, found: false, message: "This is not a valid Ergo address (base58)." };
      if (!at.mainnet) return { address, found: false, message: "This is a testnet address; ErgoScan reads mainnet." };
      tree ??= at.ergoTree;
    }
    // The address card gives the name and the history size; the API also checks the address checksum
    // (400), which base58 decoding alone does not. A failed read is "unknown", never 0.
    const cardOf = (a: string) => settle(api.get(`/v1/addresses/${a}`, { activity: 0 }, { signal }));
    const invalid = { address, found: false, message: "This is not a valid Ergo address (the API refused it: wrong checksum or format)." };
    if (type === "P2PK" || type === "P2SH") {
      const card = await cardOf(address!);
      if (refused(card)) return invalid;
      const tag = obj(okOf(card)?.name);
      const txs = num(obj(obj(okOf(card)?.pagination).txs).total);
      if (type === "P2SH") {
        return compact({
          address,
          type: "P2SH",
          kind: "script hash",
          name: str(tag.name),
          txCount: txs,
          message: "A P2SH address holds only a hash of its script; the script is shown when a box of it is spent (see a spending transaction with explain_transaction).",
          link: address ? link("address", address) : null,
        });
      }
      return compact({
        address,
        type: "P2PK",
        kind: "wallet",
        name: str(tag.name),
        txCount: txs,
        message: "A wallet address: the coins are guarded by one public key (proveDlog), not by a contract script. describe_address shows its balance and history.",
        publicKey: tree?.slice(6) ?? null,
        link: address ? link("address", address) : null,
      });
    }
    if (!tree) return { found: false, message: "No ErgoTree to inspect." };
    const [decoded, boxesRead, cardRead] = await Promise.all([
      script ? Promise.resolve(null) : api.post(`/v1/ergotree/convert`, { hashed: tree }, { signal }).then(obj),
      settle(api.get(address ? `/v1/boxes/unspent/byAddress/${address}` : `/v1/boxes/unspent/byErgoTree/${tree}`, { limit: 3 }, { signal })),
      address ? cardOf(address) : Promise.resolve(null),
    ]);
    if (cardRead && refused(cardRead)) return invalid;
    const boxes = okOf(boxesRead) ?? {};
    const noBoxes = notFound(boxesRead);
    const boxesUnknown = !okOf(boxesRead) && !noBoxes;
    const info = okOf(cardRead) ?? {};
    if (decoded) {
      script = str(decoded.script);
      constants = str(decoded.constants);
    }
    const sample = arr(boxes.items).map(obj);
    address ??= str(sample[0]?.address);
    const tag = obj(info.name);
    const pages = obj(obj(info.pagination).txs);
    return compact({
      address,
      type: type ?? "P2S",
      kind: "contract",
      name: str(tag.name),
      nameKind: str(tag.kind),
      project: str(obj(tag.project).name),
      sizeBytes: tree.length / 2,
      script: cut(script, 12000),
      constants: cut(constants, 6000),
      unspentBoxes: boxesUnknown ? null : num(boxes.total) ?? sample.length,
      sampleBoxes: sample.map((b) => compact({ boxId: str(b.boxId), valueErg: intString(b.value) ? erg(intString(b.value)!) : null, tokens: arr(b.assets).length || null, link: str(b.boxId) ? link("box", str(b.boxId)!) : null })),
      txCount: num(pages.total),
      ergoTree: cut(tree, 400),
      link: address ? link("address", address) : null,
      next: address ? "find_boxes with by: \"address\" lists every box of this contract; address_transactions shows its history." : null,
      notes: boxesUnknown ? ["Its boxes could not be read just now (the API was busy); find_boxes can try again."] : null,
      note: "The script is ErgoScan's decompiled ErgoTree (the node's own text form), not the original ErgoScript source; constants are numbered as in the script (placeholder N).",
    });
  },
};

// ── find_boxes ──

const BOX_PATHS: Record<string, [unspent: string, all: string]> = {
  token: ["/v1/boxes/unspent/byTokenId/", "/v1/boxes/byTokenId/"],
  address: ["/v1/boxes/unspent/byAddress/", "/v1/boxes/byAddress/"],
  ergo_tree: ["/v1/boxes/unspent/byErgoTree/", "/v1/boxes/byErgoTree/"],
  template_hash: ["/v1/boxes/unspent/byErgoTreeTemplateHash/", "/v1/boxes/byErgoTreeTemplateHash/"],
};

const FILTER_PAGE = 100;
const FILTER_SCAN_MAX = 500;

/** A box passes the find_boxes filters: the register holds the text (hex or rendered), and it holds the token. */
export function boxMatches(b: Obj, register: string | undefined, contains: string | undefined, token: string | undefined): boolean {
  if (token && !arr(b.assets).some((a) => str(obj(a).tokenId)?.toLowerCase() === token)) return false;
  if (register && contains) {
    const v = obj(b.additionalRegisters)[register];
    const texts = typeof v === "string" ? [v] : [str(obj(v).renderedValue), str(obj(v).serializedValue)];
    if (!texts.some((t) => t != null && t.toLowerCase().includes(contains))) return false;
  }
  return true;
}

const findBoxes: Tool = {
  name: "find_boxes",
  title: "Find Ergo boxes",
  description:
    "Ergo boxes (UTXOs) that hold a token, belong to an address, or are guarded by an ErgoTree or a template hash (every instance of one contract), unspent by default: value, owner, tokens, registers. Use for \"which boxes hold token X\", \"the live boxes of this contract\", reading registers of a protocol's boxes. Filters: `register` + `register_contains` keep boxes whose register holds that text (e.g. a watcher id, a public key, an order or pool id in R4); `token` keeps boxes that also hold a token. A filtered call scans up to 500 boxes and says where to go on.",
  inputSchema: {
    type: "object",
    properties: {
      by: { type: "string", enum: ["token", "address", "ergo_tree", "template_hash"], description: "What `value` is." },
      value: { type: "string", description: "Token id (64 hex), address, ErgoTree hex or template hash (64 hex).", minLength: 1, maxLength: 20000 },
      unspent: { type: "boolean", description: "Only unspent boxes (default true); false includes spent ones." },
      limit: { type: "integer", description: "Boxes (1–50, default 20).", minimum: 1, maximum: 50 },
      offset: { type: "integer", description: "Skip this many (default 0), for the next page.", minimum: 0, maximum: 100000 },
      register: { type: "string", enum: ["R4", "R5", "R6", "R7", "R8", "R9"], description: "Register to filter on, with register_contains." },
      register_contains: { type: "string", description: "Text the register's value must contain (hex or rendered value, case ignored), e.g. a 64-hex id.", minLength: 2, maxLength: 2000 },
      token: { type: "string", description: "Keep only boxes that also hold this token (64-hex id); with by address, ergo_tree or template_hash.", pattern: "^[0-9a-fA-F]{64}$" },
    },
    required: ["by", "value"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const by = String(args.by);
    const value = String(args.value).trim();
    if ((by === "token" || by === "template_hash") && !HEX64.test(value)) throw new ArgumentError(`${by} must be 64 hex characters.`);
    if (by === "ergo_tree" && !/^[0-9a-fA-F]{4,}$/.test(value)) {
      throw new ArgumentError(new RegExp(ADDRESS).test(value) ? "That is an Ergo address, not ErgoTree hex: use by: \"address\" with it." : "ergo_tree must be hex.");
    }
    if (by === "address" && !new RegExp(ADDRESS).test(value)) throw new ArgumentError("That is not an Ergo address.");
    const unspent = args.unspent !== false;
    const limit = (args.limit as number | undefined) ?? 20;
    const offset = (args.offset as number | undefined) ?? 0;
    const path = BOX_PATHS[by]![unspent ? 0 : 1] + (by === "address" ? value : value.toLowerCase());
    const register = args.register as string | undefined;
    const contains = (args.register_contains as string | undefined)?.trim().toLowerCase();
    const token = (args.token as string | undefined)?.toLowerCase();
    if (!!register !== !!contains) throw new ArgumentError("register and register_contains go together.");
    if (token && by === "token") throw new ArgumentError("by: \"token\" already searches by token; use token with by: address, ergo_tree or template_hash.");
    const tooMany = () => ({
      found: false,
      by,
      value,
      message: "This token is in too many boxes for a box search to answer in time.",
      hint: "Use token_holders for who holds it, or token_transfers for its moves.",
    });
    const page = async (q: { limit: number; offset: number }): Promise<Obj | null> => {
      try {
        return obj(await api.get(path, q, { signal }));
      } catch (error) {
        if (error instanceof ApiError && (error.status === 503 || error.status === 504) && by === "token") return null;
        throw error;
      }
    };
    if (contains || token) {
      const matches: Obj[] = [];
      let at = offset;
      let scanned = 0;
      let total: number | null = null;
      let done = false;
      while (scanned < FILTER_SCAN_MAX && matches.length < limit && !done) {
        const r = await page({ limit: FILTER_PAGE, offset: at });
        if (!r) return tooMany();
        const items = arr(Array.isArray(r) ? r : r.items).map(obj);
        total = num(r.total) ?? total;
        let read = 0;
        for (const b of items) {
          at++;
          scanned++;
          read++;
          if (boxMatches(b, register, contains, token)) matches.push(boxBrief(b));
          if (matches.length >= limit || scanned >= FILTER_SCAN_MAX) break;
        }
        // Stopped inside the page: the rest of it is still ahead.
        const more = read < items.length || r.hasMore === true || (total != null && at < total);
        if (!items.length || !more) done = true;
      }
      return compact({
        by,
        value: by === "ergo_tree" ? cut(value, 80) : value,
        unspentOnly: unspent,
        filter: compact({ register: register ?? null, contains: contains ?? null, token: token ?? null }),
        total,
        offset,
        scanned,
        boxes: matches,
        nextCall: done ? null : { tool: "find_boxes", arguments: compact({ by, value, unspent, limit, offset: at, register: register ?? null, register_contains: contains ?? null, token: token ?? null }) },
        message: matches.length ? null : `None of the ${scanned} boxes scanned from offset ${offset} match.${done ? "" : " nextCall scans further."}`,
        note: by === "address" ? null : "Box searches by token, tree or template have no fixed order (as in the explorer API).",
      });
    }
    const r = await page({ limit, offset });
    if (!r) return tooMany();
    const items = arr(Array.isArray(r) ? r : r.items).map(obj);
    const total = num(r.total);
    const hasMore = r.hasMore === true || (total != null && offset + items.length < total);
    return compact({
      by,
      value: by === "ergo_tree" ? cut(value, 80) : value,
      unspentOnly: unspent,
      total,
      offset,
      boxes: items.map(boxBrief),
      nextCall: hasMore ? { tool: "find_boxes", arguments: { by, value, unspent, limit, offset: offset + items.length } } : null,
      note: by === "address" ? null : "Box searches by token, tree or template have no fixed order (as in the explorer API).",
    });
  },
};

// ── nfts ──

const nfts: Tool = {
  name: "nfts",
  title: "Ergo NFTs",
  description:
    "Ergo NFTs: the ones an address holds (address), a search by name (query), a collection's members (collection, a slug from the list), or the list of collections (no argument). Each NFT with name, kind (image, audio…), a picture link through ErgoScan and its page.",
  inputSchema: {
    type: "object",
    properties: {
      address: { type: "string", description: "NFTs held by this address.", pattern: ADDRESS, maxLength: 5000 },
      query: { type: "string", description: "Search NFT names or ids.", minLength: 2, maxLength: 100 },
      collection: { type: "string", description: "Collection slug (from the collections list).", pattern: "^[a-z0-9-]{1,100}$" },
      limit: { type: "integer", description: "Rows (1–50, default 20).", minimum: 1, maximum: 50 },
      offset: { type: "integer", description: "Skip this many (default 0), for address and collection pages.", minimum: 0, maximum: 100000 },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const limit = (args.limit as number | undefined) ?? 20;
    const offset = (args.offset as number | undefined) ?? 0;
    const given = ["address", "query", "collection"].filter((k) => typeof args[k] === "string");
    if (given.length > 1) throw new ArgumentError("Give one of address, query or collection (or none for the collections list).");
    const nft = (n: Obj) =>
      compact({
        tokenId: str(n.tokenId),
        name: str(n.name),
        kind: str(n.kind),
        collection: str(n.collection),
        picture: str(n.artworkUrl) ?? str(n.mediaUrl),
        amount: num(n.amount) != null && num(n.amount)! > 1 ? num(n.amount) : null,
        mintedAtHeight: num(n.firstHeight),
        link: str(n.tokenId) ? link("token", str(n.tokenId)!) : null,
      });
    if (typeof args.address === "string") {
      const address = args.address.trim();
      const r = obj(await api.get(`/v1/addresses/${address}/nfts`, { limit, offset }, { signal }));
      const items = arr(r.items).map(obj).map(nft);
      return compact({
        address,
        total: num(r.total),
        nfts: items,
        nextCall: r.hasMore === true ? { tool: "nfts", arguments: { address, limit, offset: offset + items.length } } : null,
        link: `${SITE}/address/${address}#nfts`,
        note: "NFTs here are tokens with emission 1 (EIP-4), or 1-unit tokens with 0 decimals while their metadata is thin.",
      });
    }
    if (typeof args.query === "string") {
      const r = obj(await api.get(`/v1/nfts/search`, { q: args.query, limit }, { signal }));
      return compact({ query: args.query, count: num(r.count), nfts: arr(r.items).map(obj).map(nft), note: "Names are chosen by minters and are not unique; check the id." });
    }
    if (typeof args.collection === "string") {
      const r = obj(await api.get(`/v1/nfts/collections/${args.collection}`, { limit, offset }, { signal }));
      const items = arr(r.items).map(obj).map(nft);
      const page = obj(r.pagination);
      return compact({
        collection: compact({ slug: str(r.slug), name: str(r.name), size: num(r.total) ?? num(r.count) }),
        nfts: items,
        nextCall: page.hasMore === true ? { tool: "nfts", arguments: { collection: args.collection, limit, offset: offset + items.length } } : null,
      });
    }
    const r = obj(await api.get(`/v1/nfts/collections`, { limit }, { signal }));
    return compact({
      collections: arr(r.collections)
        .map(obj)
        .map((c) => compact({ slug: str(c.slug), name: str(c.name), size: num(c.count), latestHeight: num(c.latestHeight) })),
      next: "Call nfts with collection: <slug> for its members.",
      note: "Collections are name series (\"Name #1\", \"Name #2\"…) of NFTs, not an on-chain standard.",
    });
  },
};

// ── storage_rent ──

const rentRow = (rent: Obj) => {
  const blocks = num(rent.blocksUntilRent);
  const est = intString(rent.estimatedRentNano);
  return compact({
    due: rent.rentDue === true,
    blocksUntilRent: blocks,
    daysUntilRent: blocks == null ? null : round(blocks / BLOCKS_PER_DAY, 1),
    dueIn: rent.rentDue === true ? "now" : blocksToWait(blocks),
    estimatedRentErg: est ? erg(est) : null,
    wholeBoxTaken: rent.takenWhole === true ? true : rent.belowMinValue === true ? true : null,
    sizeBytes: num(rent.sizeBytes),
  });
};

const storageRent: Tool = {
  name: "storage_rent",
  title: "Ergo storage rent",
  description:
    "Ergo storage rent (a box untouched for 4 years pays a fee to miners, or is taken whole when small). With box_id: when that box comes due and what it would pay. Without: the boxes coming due soonest, with counts of how many are due now and soon. For one address's soonest rent use describe_address.",
  inputSchema: {
    type: "object",
    properties: {
      box_id: { type: "string", description: "64-hex box id.", pattern: "^[0-9a-fA-F]{64}$" },
      limit: { type: "integer", description: "Boxes in the tape (1–50, default 20).", minimum: 1, maximum: 50 },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    if (typeof args.box_id === "string") {
      const id = args.box_id.toLowerCase();
      const r = obj(await api.get(`/v1/rent/box/${id}`, undefined, { signal }));
      const rent = obj(r.rent);
      const value = intString(rent.boxValueNano);
      return compact({
        boxId: id,
        address: str(r.address),
        valueErg: value ? erg(value) : null,
        ageYears: round(num(rent.ageYears), 2),
        ...rentRow(rent),
        meaning: str(rent.note),
        link: link("box", id),
      });
    }
    const limit = (args.limit as number | undefined) ?? 20;
    const r = obj(await api.get(`/v1/rent/at-risk`, { limit }, { signal }));
    return compact({
      tipHeight: num(r.tipHeight),
      dueNow: num(r.dueCount),
      dueWithin30Days: num(r.soonCount),
      soonest: arr(r.items)
        .map(obj)
        .map((b) => {
          const value = intString(b.value);
          return compact({ boxId: str(b.boxId), address: str(b.address), valueErg: value ? erg(value) : null, ...rentRow(obj(b.rent)), link: str(b.boxId) ? link("box", str(b.boxId)!) : null });
        }),
      link: `${SITE}/rent`,
      note: "Rent is due after 1,051,200 blocks (about 4 years) without a spend; the fee comes out of the box, a box worth less than the fee is taken whole.",
    });
  },
};

// ── api_call ──

const API_PATH = /^\/(v1|api\/v1)\/[A-Za-z0-9_\-.:/]+$/;
const ALLOWED = [...new Set([...API_GET_PATHS, ...EXPLORER_GET_PATHS])].map((t) => new RegExp(`^${t.replace(/[.]/g, "\\.").replace(/\{[^}]+\}/g, "[^/]+")}$`));

/** Why api_call may not read this path, or null when it may: public GET paths (OpenAPI list and Explorer paths), under /v1 or /api/v1 alike. */
export function apiPathRefusal(path: string): string | null {
  if (!API_PATH.test(path) || path.includes("..") || path.includes("//")) return "path must start with /v1/ or /api/v1/ and hold only the path (no query, '..' or '//').";
  // /api/v1/x is the same API path as /v1/x in the Explorer shape: one list for both.
  const v1 = path.startsWith("/api/v1/") ? path.slice(4) : path;
  const segments = v1.split("/");
  if (v1 === "/v1/stream" || segments[2] === "ops" || segments[2] === "media" || segments[2] === "graphql") return "This part of the API is not open to api_call.";
  return ALLOWED.some((re) => re.test(v1)) ? null : "Not a public GET path of the API: see https://api.ergoscan.me/docs for the list.";
}

const API_CALL_MAX = 60_000;
const SCRIPT_KEYS = new Set(["ergoTreeScript", "ergoTreeConstants"]);

/** A copy of an API answer without decompiled scripts; `dropped.n` counts the fields left out. */
export function withoutScripts(v: unknown, dropped: { n: number } = { n: 0 }): unknown {
  if (Array.isArray(v)) return v.map((x) => withoutScripts(x, dropped));
  if (v && typeof v === "object") {
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) {
      if (SCRIPT_KEYS.has(k)) {
        dropped.n++;
        continue;
      }
      Object.defineProperty(out, k, { value: withoutScripts(x, dropped), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return v;
}

/**
 * Shortens the longest lists of a JSON value (whole items, from the end) until it fits in `max`
 * characters. Only lists reached through object fields count (inputs, outputs, items…), so the answer stays valid JSON. Changes `data` in place. Returns what was cut
 * ({ "inputs": "12 of 35" }), or null when no list can make it fit.
 */
export function fitJson(data: unknown, max: number): { data: unknown; cut: Record<string, string> } | null {
  const lists: { path: string; list: unknown[]; total: number }[] = [];
  const walk = (v: unknown, path: string) => {
    // Lists inside list items are not walked: cutting an item would leave its lists counted.
    if (Array.isArray(v)) lists.push({ path: path || "(top)", list: v, total: v.length });
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
    }
  };
  walk(data, "");
  for (let round = 0; round < 200; round++) {
    const size = JSON.stringify(data).length;
    if (size <= max) break;
    let best: (typeof lists)[number] | null = null;
    let bestSize = 0;
    for (const l of lists) {
      if (!l.list.length) continue;
      const n = JSON.stringify(l.list).length;
      if (n > bestSize) [best, bestSize] = [l, n];
    }
    if (!best || bestSize < 3) return null;
    const per = bestSize / best.list.length;
    const drop = Math.min(best.list.length, Math.max(1, Math.ceil((size - max) / per)));
    best.list.splice(best.list.length - drop, drop);
  }
  if (JSON.stringify(data).length > max) return null;
  const cut: Record<string, string> = {};
  for (const l of lists) if (l.list.length < l.total) cut[l.path] = `${l.list.length} of ${l.total}`;
  return { data, cut };
}

const apiCall: Tool = {
  name: "api_call",
  title: "Call the ErgoScan API",
  description:
    "Any read-only GET of the public ErgoScan API (api.ergoscan.me, the Ergo Explorer API shape plus ErgoScan's own), for what no other tool covers: e.g. /v1/boxes/{id}, /v1/epochs/params, /v1/tokens/{id}/holders, /v1/stats/{id}. The same path under /api/v1/ answers in the Ergo Explorer API shape (e.g. /api/v1/addresses/{address}/balance/confirmed). Returns the API's JSON, without decompiled scripts (ergoTreeScript, ergoTreeConstants) unless include_scripts is true; a very long answer keeps valid JSON with its longest lists cut to whole items (`cut` says which). Path list: https://api.ergoscan.me/docs. Prefer the dedicated tools: their answers are shorter and explained (get_transaction for a transaction's boxes and registers; address_counterparties instead of paging a whole address history). Token search by name: /api/v1/tokens/search?query=…. Long address histories: /api/v1/addresses/{address}/transactions with concise=true (a third of the size).",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path starting with /v1/ or /api/v1/, ids filled in, without the query.", pattern: "^/(v1|api/v1)/[A-Za-z0-9_\\-.:/]+$", maxLength: 6000 },
      query: { type: "string", description: "Query string without '?', e.g. \"limit=10&offset=20\".", maxLength: 2000 },
      include_scripts: { type: "boolean", description: "Keep decompiled scripts (ergoTreeScript, ergoTreeConstants) in boxes. Default false: they are most of a box's size." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  tooLarge: "Ask the API for less: a smaller limit, or a narrower path.",
  async run(args, { api, signal }) {
    const path = String(args.path);
    const refusal = apiPathRefusal(path);
    if (refusal) throw new ArgumentError(refusal);
    const query: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(typeof args.query === "string" ? args.query.replace(/^\?/, "") : "")) {
      if (!/^[A-Za-z0-9_.-]{1,40}$/.test(k)) throw new ArgumentError(`Bad query parameter name: ${k.slice(0, 40)}`);
      query[k] = v;
    }
    // The public /api/v1 answers in the Explorer shape (the proxy in front marks the call); a hosted server
    // calls the API directly, so it marks the call itself and gets what the returned link gives.
    const explorerShape = path.startsWith("/api/v1/") ? { "x-ergoscan-shape": "official" } : undefined;
    const body = await api.get(path, query, { signal, headers: explorerShape });
    const dropped = { n: 0 };
    // Always a copy: the API answer may be a cached object shared with other calls.
    const data = args.include_scripts === true ? JSON.parse(JSON.stringify(body)) : withoutScripts(body, dropped);
    const scriptsNote = dropped.n ? "Decompiled scripts (ergoTreeScript, ergoTreeConstants) are left out; include_scripts: true keeps them, inspect_contract explains one contract." : null;
    const full = JSON.stringify(data).length;
    if (full <= API_CALL_MAX) return compact({ path, query, data, url: api.publicLink(path, query), note: scriptsNote });
    const fitted = fitJson(data, API_CALL_MAX);
    const isTx = /^\/(api\/)?v1\/transactions\/[0-9a-fA-F]{64}$/.test(path);
    if (!fitted) {
      const text = JSON.stringify(data);
      return compact({
        path,
        query,
        truncated: true,
        message: `The answer is ${text.length} characters and has no list to shorten; shown are the first ${API_CALL_MAX} characters (not valid JSON).`,
        partial: text.slice(0, API_CALL_MAX),
        url: api.publicLink(path, query),
        note: scriptsNote,
      });
    }
    return compact({
      path,
      query,
      data: fitted.data,
      truncated: true,
      cut: fitted.cut,
      message: `The answer is ${full} characters; to fit ${API_CALL_MAX}, the lists named in \`cut\` keep only their first items. The JSON is complete otherwise.`,
      hint: isTx ? "get_transaction lists every box of a transaction with registers, compactly and page by page." : "Ask for less (a smaller limit, then offset or cursor) for the rest.",
      url: api.publicLink(path, query),
      note: scriptsNote,
    });
  },
};

// ── report_problem ──

const reportProblem: Tool = {
  name: "report_problem",
  title: "Report a problem to ErgoScan",
  description:
    "Tell the ErgoScan team that a tool gave a wrong, confusing or missing answer, or that something is needed that no tool does. Write what you asked, what came back and what was expected; no personal data. Use it only when the user agrees or asks to report.",
  inputSchema: {
    type: "object",
    properties: {
      problem: { type: "string", description: "What went wrong or what is missing (plain words).", minLength: 10, maxLength: 2000 },
      tool: { type: "string", description: "The tool it is about, if any.", maxLength: 40 },
      example: { type: "string", description: "An id, address or the call that shows it.", maxLength: 300 },
    },
    required: ["problem"],
    additionalProperties: false,
  },
  async run(args, { report }) {
    const problem = String(args.problem).trim();
    const tool = typeof args.tool === "string" ? args.tool.trim() : null;
    const example = typeof args.example === "string" ? args.example.trim() : null;
    if (report) {
      const outcome = report({ problem, tool, example });
      if (outcome === "sent") return { sent: true, message: "Thank you: the report went to the people who run this server (on mcp.ergoscan.me, the ErgoScan team). No reply comes back here; for an answer, open an issue at https://github.com/ergoscan/mcp/issues." };
      return { sent: false, message: "The report limit is reached for now (a few an hour per chat and per address); please open an issue at https://github.com/ergoscan/mcp/issues instead." };
    }
    const title = `${tool ? `[${tool}] ` : ""}${problem.slice(0, 80)}`;
    const body = `${problem}${example ? `\n\nExample: ${example}` : ""}\n\n(sent from ergoscan-mcp report_problem)`;
    const url = `https://github.com/ergoscan/mcp/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    return {
      sent: false,
      reportAt: url.length > 6000 ? "https://github.com/ergoscan/mcp/issues/new" : url,
      message: "This server runs on your machine and sends nothing on its own: give the user this link to file the report (it opens a prefilled GitHub issue).",
    };
  },
};

export const EXTRA_TOOLS: readonly Tool[] = [tokenTransfers, tokenMarket, inspectContract, findBoxes, nfts, storageRent, apiCall, reportProblem];
