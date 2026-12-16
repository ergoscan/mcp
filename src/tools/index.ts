import { CHAIN_TOOLS } from "./chain.js";
import { DEEP_TOOLS } from "./deep.js";
import { MORE_TOOLS } from "./more.js";
import type { Tool } from "./types.js";

export type { Tool, ToolContext } from "./types.js";

const ORDER = [
  "explain_transaction",
  "describe_address",
  "address_transactions",
  "trace_funds",
  "search",
  "get_block",
  "get_token",
  "get_box",
  "token_holders",
  "mempool",
  "network_status",
  "get_chart",
  "rich_list",
  "defi_overview",
  "oracle_pools",
  "rosen_transfers",
];

const all = [...DEEP_TOOLS, ...CHAIN_TOOLS, ...MORE_TOOLS];

/** Every tool the server offers, in the order clients list them. */
export const TOOLS: readonly Tool[] = [...all].sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
