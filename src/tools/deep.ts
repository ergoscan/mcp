/** The tools ported from github.com/ergoscan/skills: same results as the skills' scripts in JSON form. */

import { erg } from "../api.js";
import { ADDRESS } from "./chain.js";
import { describeAddress, TOKEN_LOOKUPS_DEFAULT, TXS_DEFAULT, TXS_MAX } from "./describe-address.js";
import { explainTransaction } from "./explain-transaction.js";
import { traceFunds } from "./trace-funds.js";
import type { Tool } from "./types.js";

const HEX64 = "^[0-9a-fA-F]{64}$";
type Obj = Record<string, unknown>;

export const TOKENS_DEFAULT = 25;
export const TOKENS_MAX = 300;
export const FLOWS_DEFAULT = 30;
export const FLOWS_MAX = 200;

function put(o: Obj, key: string, value: unknown) {
  // Own data property even for keys like "__proto__" that come from token data.
  Object.defineProperty(o, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * The skills' scripts give a token amount in base units plus `display`. In MCP results `amount` is the
 * scaled decimal string in every tool, so here `amount` = display, `amountRaw` = base units, and
 * `rawUnits: true` marks a token whose decimals are unknown (then both are base units).
 */
export function scaleAmounts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scaleAmounts);
  if (!value || typeof value !== "object") return value;
  const o = value as Obj;
  const asset = typeof o.amount === "string" && typeof o.display === "string" && Object.hasOwn(o, "decimals");
  const out: Obj = {};
  for (const [key, v] of Object.entries(o)) {
    if (asset && key === "display") continue;
    if (asset && key === "amount") {
      put(out, "amount", o.display);
      put(out, "amountRaw", o.amount);
      if (o.decimals === null) put(out, "rawUnits", true);
      continue;
    }
    put(out, key, scaleAmounts(v));
  }
  return out;
}

function notesOf(r: Obj): string[] {
  if (!Array.isArray(r.notes)) put(r, "notes", []);
  return r.notes as string[];
}

/** Keep the first `n` tokens of a list field, and say how many were left out. */
function capTokens(r: Obj, field: "tokens" | "pendingTokens", n: number) {
  const list = Array.isArray(r[field]) ? (r[field] as unknown[]) : [];
  if (list.length <= n) return;
  put(r, field, list.slice(0, n));
  put(r, `${field}Omitted`, list.length - n);
  notesOf(r).push(
    `${field}: showing ${n} of ${list.length} (named tokens first, A to Z). Ask again with tokens: N (up to ${TOKENS_MAX}) for more, or give the user the address link for the full list.`,
  );
}

/** Keep the `n` flows with the largest ERG change (in their order), and sum up the rest. */
function capFlows(r: Obj, n: number) {
  const rows = Array.isArray(r.flows) ? (r.flows as Obj[]) : [];
  if (rows.length <= n) return;
  const size = (row: Obj) => {
    const v = BigInt(String(row.ergNano ?? "0"));
    return v < 0n ? -v : v;
  };
  const keep = new Set(
    rows
      .map((row, i) => [i, size(row)] as const)
      .sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : a[0] - b[0]))
      .slice(0, n)
      .map(([i]) => i),
  );
  const rest = rows.filter((_, i) => !keep.has(i));
  const restNano = rest.reduce((sum, row) => sum + BigInt(String(row.ergNano ?? "0")), 0n);
  const shown = erg(restNano);
  put(r, "flows", rows.filter((_, i) => keep.has(i)));
  put(r, "flowsOmitted", {
    addresses: rest.length,
    withTokens: rest.filter((row) => Array.isArray(row.tokens) && row.tokens.length).length,
    ergNano: restNano.toString(),
    erg: shown.startsWith("-") ? shown : `+${shown}`,
  });
  notesOf(r).push(
    `flows: showing the ${n} of ${rows.length} addresses with the largest ERG change; flowsOmitted sums up the rest. Ask again with flows: N (up to ${FLOWS_MAX}) for more.`,
  );
}

const explain: Tool = {
  name: "explain_transaction",
  title: "Explain an Ergo transaction",
  description:
    "Explain one Ergo transaction in plain words: what it did (transfer, swap, mint, payout, bridge, oracle update and 30 more actions), who paid whom, net ERG and token change per address, the fee, minted and burned tokens, confirmations or pending, and the USD value at the time. Use for a transaction id or an ergoscan.me/tx link. `meaning.line` is a ready sentence; say \"ErgoScan reads this as…\" when meaning.confidence is not exact. Rows in `flows` are sorted by ERG change, so in a swap the first row is the pool, not the trader; `inputWallets` are the signers.",
  inputSchema: {
    type: "object",
    properties: {
      tx_id: { type: "string", description: "64-hex transaction id (an ergoscan.me/tx link works too).", pattern: HEX64 },
      flows: { type: "integer", description: `Addresses to list in flows, largest ERG change first (1–${FLOWS_MAX}, default ${FLOWS_DEFAULT}); the rest are summed up.`, minimum: 1, maximum: FLOWS_MAX },
      lookup_token_names: { type: "boolean", description: "Look up names of tokens the boxes do not name (up to 10 extra calls). Default true." },
    },
    required: ["tx_id"],
    additionalProperties: false,
  },
  tooLarge: `Ask again with fewer flows (flows: ${FLOWS_DEFAULT} or less) and lookup_token_names: false.`,
  async run(args, { api, signal }) {
    const r = scaleAmounts(await explainTransaction(api, String(args.tx_id), { lookups: args.lookup_token_names !== false, signal })) as Obj;
    capFlows(r, (args.flows as number | undefined) ?? FLOWS_DEFAULT);
    return r;
  },
};

const address: Tool = {
  name: "describe_address",
  title: "Describe an Ergo address",
  description:
    "Describe one Ergo address: wallet or contract, the owner's name when ErgoScan knows it (exchange, mining pool, protocol, foundation), confirmed and pending ERG balance, tokens with names, first and last activity, transaction count, the main kinds of activity, latest transactions with their meaning, and when storage rent comes due. Use for an address or an ergoscan.me/address link; for more history use address_transactions.",
  inputSchema: {
    type: "object",
    properties: {
      address: { type: "string", description: "Ergo address (base58; an ergoscan.me/address link works too).", minLength: 1, maxLength: 5000, pattern: ADDRESS },
      tokens: { type: "integer", description: `Tokens to list, named ones first (0–${TOKENS_MAX}, default ${TOKENS_DEFAULT}); balance.tokenCount has the total.`, minimum: 0, maximum: TOKENS_MAX },
      transactions: { type: "integer", description: `Latest transactions to list (0–${TXS_MAX}, default ${TXS_DEFAULT}).`, minimum: 0, maximum: TXS_MAX },
      token_lookups: { type: "integer", description: `Token cards to fetch for tokens without a name (0–20, default ${TOKEN_LOOKUPS_DEFAULT}).`, minimum: 0, maximum: 20 },
    },
    required: ["address"],
    additionalProperties: false,
  },
  tooLarge: `Ask again with fewer tokens (tokens: ${TOKENS_DEFAULT} or less) and fewer transactions.`,
  async run(args, { api, signal }) {
    const r = scaleAmounts(
      await describeAddress(api, String(args.address), {
        txs: args.transactions as number | undefined,
        tokenLookups: args.token_lookups as number | undefined,
        signal,
      }),
    ) as Obj;
    const n = (args.tokens as number | undefined) ?? TOKENS_DEFAULT;
    capTokens(r, "tokens", n);
    capTokens(r, "pendingTokens", n);
    return r;
  },
};

const trace: Tool = {
  name: "trace_funds",
  title: "Trace Ergo funds",
  description:
    "Follow ERG (or one token) from a transaction or box forward (where did it go) or backward (where did it come from), a few transactions deep, largest boxes first. Stops at exchanges (funds inside cannot be followed on chain) and at contracts unless asked; does not follow change back to the sender unless asked; marks edges where several sources mix. Each edge has addresses, amounts and ergoscan.me links; `limits` lists where and why the walk stopped. Paced to the API limit (one call a second): a call stops after 45 s and returns what it found, with the reason in `limits`.",
  inputSchema: {
    type: "object",
    properties: {
      tx_id: { type: "string", description: "Start transaction (64 hex). Give tx_id or box_id.", pattern: HEX64 },
      box_id: { type: "string", description: "Start box (64 hex). Give tx_id or box_id.", pattern: HEX64 },
      direction: { type: "string", enum: ["forward", "backward"], description: "forward = where the funds went (default); backward = where they came from." },
      depth: { type: "integer", description: "Transactions to walk away from the start (1–8, default 3).", minimum: 1, maximum: 8 },
      per_tx: { type: "integer", description: "Boxes followed out of each transaction, largest first (1–20, default 3).", minimum: 1, maximum: 20 },
      min_erg: { type: "string", description: "Skip boxes worth less than this many ERG, e.g. \"1\" (ERG traces only).", pattern: "^\\d+(\\.\\d{1,9})?$" },
      token_id: { type: "string", description: "Follow only boxes holding this token (64 hex); amounts are then that token's.", pattern: HEX64 },
      follow_change: { type: "boolean", description: "Forward only: also follow outputs that go back to an input address. Default false." },
      through_contracts: { type: "boolean", description: "Also follow boxes held by contracts (pools, protocols). Default false." },
      max_calls: { type: "integer", description: "API call budget (1–100, default 40; about one call a second).", minimum: 1, maximum: 100 },
    },
    additionalProperties: false,
  },
  tooLarge: "Ask again with a smaller depth or per_tx.",
  run(args, { api, signal }) {
    if (!args.tx_id === !args.box_id) return Promise.reject(new Error("give exactly one of tx_id or box_id"));
    return traceFunds(api, {
      tx: args.tx_id as string | undefined,
      box: args.box_id as string | undefined,
      direction: (args.direction as "forward" | "backward" | undefined) ?? "forward",
      depth: args.depth as number | undefined,
      perTx: args.per_tx as number | undefined,
      minErg: args.min_erg as string | undefined,
      token: args.token_id as string | undefined,
      followChange: args.follow_change === true,
      throughContracts: args.through_contracts === true,
      maxCalls: (args.max_calls as number | undefined) ?? 40,
      signal,
    });
  },
};

export const DEEP_TOOLS: readonly Tool[] = [explain, address, trace];
