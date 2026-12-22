/**
 * Tools for what the site knows beyond the base explorer (audit of 16 Dec 2026, round 2): token holders
 * page by page with owner names, DeFi at a glance, the oracle pools, and transfers over the Rosen bridge.
 * Each answers the usual question in one call, from the same public API, in a short form.
 */

import { ApiError, erg, HEX64, isoTime, link, SITE, units } from "../api.js";
import { markOfToken } from "./marks.js";
import { arr, compact, intString, num, obj, str, type Tool, type ToolContext } from "./types.js";

type Obj = Record<string, unknown>;

const round = (v: number | null, digits = 2): number | null => (v == null ? null : Math.round(v * 10 ** digits) / 10 ** digits);

/** A token id from an id or a name/ticker (ErgoScan's best match for a name). */
export async function tokenIdOf(api: ToolContext["api"], token: string, signal: AbortSignal): Promise<{ id: string | null; byName: boolean }> {
  const q = token.trim();
  if (HEX64.test(q)) return { id: q.toLowerCase(), byName: false };
  const res = obj(await api.get("/v1/search", { q }, { signal }));
  const hit = arr(res.hits).map(obj).find((h) => h.type === "token");
  return { id: str(hit?.id), byName: true };
}

// ── token_holders ──

/** Percent with 3 significant digits, so small holders do not read as 0 (0.000505, not 0). */
function sharePct(amount: bigint, total: bigint): number | null {
  if (total <= 0n) return null;
  const v = Number((amount * 10n ** 12n) / total) / 1e10;
  return v === 0 ? 0 : Number(v.toPrecision(3));
}

const tokenHolders: Tool = {
  name: "token_holders",
  title: "Ergo token holders",
  description:
    "Who holds an Ergo token, largest first, page by page: address, owner name and kind when ErgoScan knows it (exchange, pool, bank, protocol), amount, share of the emission, and ERG balance. Use for \"who holds the most X\" or \"is X concentrated\". Works for any token, including a protocol's service tokens and state NFTs (e.g. which contracts hold a bridge's watcher tokens). get_token shows only the top 10.",
  inputSchema: {
    type: "object",
    properties: {
      token: { type: "string", description: "Token id (64 hex) or name/ticker, e.g. \"rsADA\".", minLength: 1, maxLength: 200 },
      limit: { type: "integer", description: "Holders to list (1–100, default 25).", minimum: 1, maximum: 100 },
      offset: { type: "integer", description: "Skip this many holders (default 0), for the next page.", minimum: 0, maximum: 100000 },
    },
    required: ["token"],
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const { id, byName } = await tokenIdOf(api, String(args.token), signal);
    if (!id) return { query: args.token, found: false, message: "No token with this name or ticker on ErgoScan." };
    const limit = (args.limit as number | undefined) ?? 25;
    const offset = (args.offset as number | undefined) ?? 0;
    const [r, mark] = await Promise.all([
      api.get(`/v1/tokens/${id}/holders`, { limit, offset }, { signal }).then(obj),
      markOfToken(api, id, signal),
    ]);
    const decimals = num(r.decimals) ?? 0;
    const page = obj(r.pagination);
    const total = intString(r.totalAmountRaw);
    const holders = arr(r.holders).map((h) => {
      const o = obj(h);
      const raw = intString(o.amountRaw) ?? intString(o.amount);
      const nano = intString(o.nanoerg);
      return compact({
        rank: num(o.rank),
        address: str(o.address),
        name: str(o.label),
        nameKind: str(o.labelCategory),
        amount: raw ? units(raw, decimals) : null,
        sharePct: raw && total ? sharePct(BigInt(raw), BigInt(total)) : round(num(o.sharePct), 2),
        ergBalance: nano ? erg(nano) : null,
        link: str(o.address) ? link("address", str(o.address)!) : null,
      });
    });
    return compact({
      token: compact({ id, name: str(r.name), mark, decimals, link: link("token", id) }),
      lookedUpByName: byName ? true : null,
      holdersTotal: num(page.total),
      shareOf: "sharePct: share of all units of the token held by addresses",
      offset,
      holders,
      next: page.hasMore === true ? `More holders: call again with offset: ${offset + holders.length}.` : null,
      note: byName ? "Looked up by name: ErgoScan's best match. Names are not unique on Ergo; get_token lists look-alikes." : null,
    });
  },
};

// ── defi_overview ──

const VENUES: Record<string, string> = {
  ergodex_v2: "ErgoDEX V2",
  ergodex_v3: "ErgoDEX V3",
  ergodex_cp: "ErgoDEX CP",
  lithos: "Lithos",
};

// Names and kinds as on ergoscan.me/defi.
const PROTOCOLS: Record<string, string> = {
  duckpools: "Duckpools (lending pools)",
  phoenix: "Phoenix (hodlCoin banks)",
  gluon: "Gluon Gold (gold stablecoin)",
  sigmafi: "SigmaFi (P2P bonds)",
  machinafi: "MachinaFi (grid and limit orders)",
  offthegrid: "Off the Grid (grid orders)",
  dexy: "Dexy · USE (algorithmic stablecoin)",
  basis: "Basis (reserves for IOUs)",
};

// Status words as on ergoscan.me/defi.
const STATUS: Record<string, string> = {
  active: "active",
  trading: "trading",
  quiet: "no trades in 24 h",
  still: "idle",
  asleep: "idle",
  windingDown: "winding down",
  stopped: "stopped",
  stoppedWait: "stopped, waiting for new contracts",
};

const defiOverview: Tool = {
  name: "defi_overview",
  title: "Ergo DeFi overview",
  description:
    "Ergo DeFi at a glance: DEX venues with pools, value locked and volume, the largest pools, the lending, bond, stablecoin and other protocols with their value locked and status, and the SigmaUSD bank (reserve ratio, what can be minted or redeemed now, SigUSD and SigRSV prices). Values in ERG, with USD at the current ERG price.",
  inputSchema: {
    type: "object",
    properties: {
      pools: { type: "integer", description: "Largest pools to list (0–50, default 10).", minimum: 0, maximum: 50 },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const pools = (args.pools as number | undefined) ?? 10;
    const [board, protocols, bank] = await Promise.all([
      api.get("/v1/defi/board", { limit: Math.max(1, pools) }, { signal }).then(obj).catch(() => null),
      api.get("/v1/defi/protocols", undefined, { signal }).then(obj).catch(() => null),
      api.get("/v1/defi/ageusd", undefined, { signal }).then(obj).catch(() => null),
    ]);
    if (!board && !protocols && !bank) throw new Error("ErgoScan's DeFi data is not available right now; try again shortly.");
    const ergUsd = num(board?.ergUsd) ?? num(bank?.ergUsd);
    const usdOf = (ergValue: number | null) => (ergValue != null && ergUsd ? Math.round(ergValue * ergUsd) : null);
    const venues = Object.entries(obj(board?.byVenue))
      .map(([id, v]) => {
        const o = obj(v);
        return compact({ venue: VENUES[id] ?? id, pools: num(o.pools), tvlErg: round(num(o.tvlErg), 0), tvlUsd: usdOf(num(o.tvlErg)), volume24hErg: round(num(o.vol24hErg), 0), volume7dErg: round(num(o.vol7dErg), 0) });
      })
      .sort((a, b) => (Number(b.tvlErg) || 0) - (Number(a.tvlErg) || 0));
    const topPools = pools
      ? arr(board?.rows).slice(0, pools).map((r) => {
          const o = obj(r);
          return compact({ pair: str(o.pair), venue: VENUES[str(o.venue) ?? ""] ?? str(o.venueName), tvlErg: round(num(o.tvlErg), 0), tvlUsd: round(num(o.tvlUsd), 0), volume24hErg: round(num(o.vol24hErg), 0), feePct: num(o.feePct), id: str(o.id) });
        })
      : null;
    const others = arr(protocols?.protocols)
      .map((p) => {
        const o = obj(p);
        const id = str(o.id) ?? "";
        return compact({
          protocol: PROTOCOLS[id] ?? id,
          id,
          tvlErg: round(num(o.tvlErg), 0),
          tvlUsd: usdOf(num(o.tvlErg)),
          status: STATUS[str(o.status) ?? ""] ?? str(o.status),
          lastActivity: isoTime(num(o.lastTs))?.slice(0, 10) ?? null,
        });
      })
      .sort((a, b) => (Number(b.tvlErg) || 0) - (Number(a.tvlErg) || 0));
    const sigmausd = bank
      ? compact({
          reserveRatioPct: round(num(bank.reserveRatio), 1),
          minRatioPct: num(bank.minReserveRatio),
          maxRatioPct: num(bank.maxReserveRatio),
          reserveErg: intString(bank.reserveNano) ? erg(intString(bank.reserveNano)!) : null,
          sigUsdCirculating: num(bank.circUsd),
          sigUsdPriceErg: round(num(bank.sigUsdErg), 6),
          sigRsvPriceErg: num(bank.sigRsvErg),
          canMintSigUsd: bank.mintUsd === true,
          canRedeemSigUsd: bank.redeemUsd === true,
          canMintSigRsv: bank.mintRsv === true,
          canRedeemSigRsv: bank.redeemRsv === true,
          ergUsdOracle: round(num(bank.ergUsdOracle), 5),
          height: num(bank.height),
          rule: "Minting SigUSD and redeeming SigRSV must leave the reserve ratio at or above the minimum; minting SigRSV must leave it at or below the maximum; SigUSD can always be redeemed.",
        })
      : null;
    return compact({
      ergUsd: round(ergUsd, 5),
      dex: venues.length ? venues : null,
      topPools,
      protocols: others.length ? others : null,
      sigmausd,
      link: `${SITE}/defi`,
    });
  },
};

// ── oracle_pools ──

const POOL_NAMES: Record<string, string> = {
  "erg-usd": "ERG/USD (pool v2)",
  ergusd: "ERG/USD (pool v1, the one the SigmaUSD bank reads)",
  "xau-erg": "Gold per ERG",
};

const KG_TO_TROY_OZ = 32.1507466;

function priceOf(slug: string, quote: number | null): Obj {
  if (quote == null) return {};
  if (slug === "xau-erg") return { goldKgPerErg: quote, goldTroyOzPerErg: Number((quote * KG_TO_TROY_OZ).toPrecision(6)), ergPerTroyOz: Math.round(1 / (quote * KG_TO_TROY_OZ)) };
  return { usdPerErg: round(quote, 6) };
}

const oraclePools: Tool = {
  name: "oracle_pools",
  title: "Ergo oracle pools",
  description:
    "Ergo's on-chain price oracles (EIP-23 pools: ERG/USD v2, ERG/USD v1 used by the SigmaUSD bank, gold per ERG): the latest agreed price, when and at what height it was posted, and how many operators are live. With `pool`, also each operator: address, last posting, its price and how often it won a round.",
  inputSchema: {
    type: "object",
    properties: {
      pool: { type: "string", enum: ["erg-usd", "ergusd", "xau-erg"], description: "One pool for its operators: erg-usd (v2), ergusd (v1, SigmaUSD), xau-erg (gold)." },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const health = obj(await api.get("/v1/oracles/health", undefined, { signal }));
    const slugs = args.pool ? [String(args.pool)] : arr(health.feeds).map((f) => str(obj(f).slug)).filter((s): s is string => !!s);
    const pools = await Promise.all(
      slugs.map(async (slug) => {
        const p = obj(await api.get(`/v1/oracles/${slug}`, undefined, { signal }));
        const tip = num(p.tipHeight);
        const height = num(p.height);
        const quote = num(p.quote);
        const operators = args.pool
          ? arr(p.operators).map((o) => {
              const x = obj(o);
              return compact({
                address: str(x.address),
                live: x.live === true,
                lastPostedHeight: num(x.height),
                price: priceOf(slug, num(x.quote)),
                roundsWon: num(x.wins),
                wonLastRound: x.wonLast === true ? true : null,
                link: str(x.address) ? link("address", str(x.address)!) : null,
              });
            })
          : null;
        return compact({
          pool: slug,
          name: POOL_NAMES[slug] ?? str(p.pair),
          pair: str(p.pair),
          ...priceOf(slug, quote),
          postedAtHeight: height,
          postedAt: isoTime(num(p.postedMs)),
          blocksAgo: tip != null && height != null ? tip - height : null,
          // Pool v1 keeps a block height in this field, not a round number.
          round: slug === "ergusd" ? null : num(p.epoch),
          operatorsLive: num(p.live),
          operators: num(p.total),
          seats: num(p.issued),
          operatorList: operators,
          link: `${SITE}/oracles/${slug}`,
        });
      }),
    );
    return {
      pools,
      note: "The price is the pool's agreed value of its last round (from the pool box, not from an exchange). seats: oracle tokens the pool issued; operators: addresses holding a datapoint box; operatorsLive: those posting in the current rounds.",
      link: `${SITE}/oracles`,
    };
  },
};

// ── rosen_transfers ──

const rosenTransfers: Tool = {
  name: "rosen_transfers",
  title: "Rosen bridge transfers",
  description:
    "Recent transfers over the Rosen bridge between Ergo, Cardano, Bitcoin, Ethereum, BNB Chain, Firo, Handshake and other chains: from and to which chain, token, amount, USD value, status, how many watchers confirmed it on Ergo, and the Ergo transaction that recorded it. Ergo is where the watchers agree on every transfer, even between two other chains. For volume over time use get_chart (rosen charts). With address: «where is my transfer» — every transfer from or to one address on any chain of the bridge (a Cardano address also covers its wallet by stake key).",
  inputSchema: {
    type: "object",
    properties: {
      limit: { type: "integer", description: "Transfers to list, newest first (1–50, default 20).", minimum: 1, maximum: 50 },
      address: {
        type: "string",
        description:
          "Only the transfers from or to this address, on any chain of the bridge: Cardano (addr1…, or stake1… for the whole wallet), Ethereum/BNB (0x…), Bitcoin, Firo, Handshake or Ergo. A Cardano address also finds the wallet's other addresses by its stake key. Use it for «where is my transfer».",
        maxLength: 200,
      },
    },
    additionalProperties: false,
  },
  async run(args, { api, signal }) {
    const limit = (args.limit as number | undefined) ?? 20;
    const address = typeof args.address === "string" ? args.address.trim() : "";
    const r = obj(await api.get("/v1/rosen/events", address ? { limit, address } : { limit }, { signal }));
    if (r.ready === false) throw new ApiError(503, "not_ready", "/v1/rosen/events", 10, null);
    const items = arr(r.items).map((e) => {
      const o = obj(e);
      const trigger = str(o.triggerTxId);
      return compact({
        time: isoTime(num(o.time)),
        from: str(o.fromChainLabel) ?? str(o.fromChain),
        to: str(o.toChainLabel) ?? str(o.toChain),
        token: str(o.tokenName),
        amount: str(o.amountDisplay),
        usd: round(num(o.usd), 0),
        status: str(o.status),
        watchers: num(o.widsCount),
        bridgeFee: str(o.bridgeFeeDisplay),
        networkFee: str(o.networkFeeDisplay),
        ergoTx: trigger,
        link: trigger ? link("tx", trigger) : null,
      });
    });
    const touchingErgo = items.filter((i) => i.from === "Ergo" || i.to === "Ergo").length;
    const m = obj(r.match);
    const stake = str(m.stakeAddress);
    const wallet = num(m.addresses);
    // stake1… is the wallet itself: every address found is one of its addresses, none is "the other".
    const wholeWallet = Boolean(stake) && stake === address.toLowerCase();
    const where = wholeWallet
      ? `the ${wallet ?? 0} address${wallet === 1 ? "" : "es"} of Cardano wallet ${address}`
      : `${address}${stake && wallet && wallet > 1 ? ` and the other ${wallet - 1} address${wallet === 2 ? "" : "es"} of its Cardano wallet (stake key ${stake})` : ""}`;
    const summary = address
      ? items.length
        ? `${items.length}${r.hasMore === true ? "+" : ""} transfers from or to ${where}, newest first.`
        : wholeWallet
          ? `No Rosen transfers from or to the addresses of Cardano wallet ${address}.`
          : `No Rosen transfers from or to ${address}${stake ? ` or its Cardano wallet (stake key ${stake})` : ""}.`
      : `${items.length} latest transfers; ${items.length - touchingErgo} of them between two other chains, recorded on Ergo all the same.`;
    return compact({
      transfers: items,
      summary,
      match: address ? compact({ address, stakeAddress: stake, walletAddresses: wallet }) : null,
      totalUsd: items.reduce((s, i) => s + (typeof i.usd === "number" ? i.usd : 0), 0),
      link: address ? `${SITE}/rosen?address=${encodeURIComponent(address)}` : `${SITE}/rosen`,
    });
  },
};

export const MORE_TOOLS: readonly Tool[] = [tokenHolders, defiOverview, oraclePools, rosenTransfers];
