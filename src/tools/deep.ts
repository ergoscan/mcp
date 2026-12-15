/** The tools ported from github.com/ergoscan/skills: same results as the skills' scripts in JSON form. */

import { describeAddress, TOKEN_LOOKUPS_DEFAULT, TXS_DEFAULT, TXS_MAX } from "./describe-address.js";
import { explainTransaction } from "./explain-transaction.js";
import { traceFunds } from "./trace-funds.js";
import type { Tool } from "./types.js";

const HEX64 = "^[0-9a-fA-F]{64}$";

const explain: Tool = {
  name: "explain_transaction",
  title: "Explain an Ergo transaction",
  description:
    "Explain one Ergo transaction in plain words: what it did (transfer, swap, mint, payout, bridge, oracle update and 30 more actions), who paid whom, net ERG and token change per address, the fee, minted and burned tokens, confirmations or pending, and the USD value at the time. Use for a transaction id or an ergoscan.me/tx link. `meaning.line` is a ready sentence; say \"ErgoScan reads this as…\" when meaning.confidence is not exact. Rows in `flows` are sorted by ERG change, so in a swap the first row is the pool, not the trader; `inputWallets` are the signers.",
  inputSchema: {
    type: "object",
    properties: {
      tx_id: { type: "string", description: "64-hex transaction id.", pattern: HEX64 },
      lookup_token_names: { type: "boolean", description: "Look up names of tokens the boxes do not name (up to 10 extra calls). Default true." },
    },
    required: ["tx_id"],
    additionalProperties: false,
  },
  run(args, { api, signal }) {
    return explainTransaction(api, String(args.tx_id), { lookups: args.lookup_token_names !== false, signal });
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
      address: { type: "string", description: "Ergo address (base58).", minLength: 1, maxLength: 5000 },
      transactions: { type: "integer", description: `Latest transactions to list (0–${TXS_MAX}, default ${TXS_DEFAULT}).`, minimum: 0, maximum: TXS_MAX },
      token_lookups: { type: "integer", description: `Token cards to fetch for tokens without a name (0–20, default ${TOKEN_LOOKUPS_DEFAULT}).`, minimum: 0, maximum: 20 },
    },
    required: ["address"],
    additionalProperties: false,
  },
  run(args, { api, signal }) {
    return describeAddress(api, String(args.address), {
      txs: args.transactions as number | undefined,
      tokenLookups: args.token_lookups as number | undefined,
      signal,
    });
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
