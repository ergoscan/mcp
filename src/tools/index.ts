import { CHAIN_TOOLS } from "./chain.js";
import { BOX_TOOLS } from "./boxes.js";
import { COUNTERPARTY_TOOLS } from "./counterparties.js";
import { DEEP_TOOLS } from "./deep.js";
import { EXTRA_TOOLS } from "./extra.js";
import { MORE_TOOLS } from "./more.js";
import type { Tool } from "./types.js";

export type { Tool, ToolContext } from "./types.js";

const ORDER = [
  "explain_transaction",
  "describe_address",
  "address_transactions",
  "trace_funds",
  "address_counterparties",
  "common_counterparties",
  "search",
  "get_block",
  "get_token",
  "token_holders",
  "token_transfers",
  "token_market",
  "get_box",
  "get_transaction",
  "trace_box",
  "find_boxes",
  "inspect_contract",
  "nfts",
  "mempool",
  "network_status",
  "get_chart",
  "rich_list",
  "storage_rent",
  "defi_overview",
  "oracle_pools",
  "rosen_transfers",
  "api_call",
  "report_problem",
];

const all = [...DEEP_TOOLS, ...CHAIN_TOOLS, ...COUNTERPARTY_TOOLS, ...BOX_TOOLS, ...MORE_TOOLS, ...EXTRA_TOOLS];

/** Every tool the server offers, in the order clients list them. */
export const TOOLS: readonly Tool[] = [...all].sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
