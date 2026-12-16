/**
 * Ready questions a client can offer as slash commands (MCP prompts). Each one is a user message that
 * names the tools to use, so a model answers the usual questions the same good way.
 */

export interface PromptArg {
  name: string;
  description: string;
  required: boolean;
}

interface Prompt {
  name: string;
  title: string;
  description: string;
  arguments: PromptArg[];
  text(args: Record<string, string>): string;
}

const PROMPTS: Prompt[] = [
  {
    name: "explain-transaction",
    title: "Explain an Ergo transaction",
    description: "What a transaction did, in plain words.",
    arguments: [{ name: "tx", description: "Transaction id or ergoscan.me/tx link", required: true }],
    text: (a) =>
      `Explain the Ergo transaction ${a.tx} in plain words with the ErgoScan tool explain_transaction: what it did, who paid whom and how much, the fee, and its value in USD at the time. Name known addresses (exchanges, pools, bridges) by their names. Give the ergoscan.me link.`,
  },
  {
    name: "check-address",
    title: "Check an Ergo address",
    description: "Who an address is, what it holds and what it did lately.",
    arguments: [{ name: "address", description: "Ergo address or ergoscan.me/address link", required: true }],
    text: (a) =>
      `Tell me about the Ergo address ${a.address} with the ErgoScan tools: describe_address for its owner name if known, balance, tokens and activity, then address_transactions for its latest transactions in words. Give the ergoscan.me link.`,
  },
  {
    name: "follow-the-money",
    title: "Follow the money",
    description: "Where the funds of a transaction went next.",
    arguments: [{ name: "tx", description: "Transaction id or ergoscan.me/tx link", required: true }],
    text: (a) =>
      `Follow the money of the Ergo transaction ${a.tx} with the ErgoScan tool trace_funds (direction forward): where it went in the next steps, which hops end at an exchange or another known owner, and what the trace did not cover (its limits). Say amounts in ERG and give ergoscan.me links.`,
  },
  {
    name: "ergo-today",
    title: "Ergo today",
    description: "The state of the Ergo network and its DeFi right now.",
    arguments: [],
    text: () =>
      "Give me a short picture of Ergo right now with the ErgoScan tools: network_status (height, hashrate, fees, price), mempool, defi_overview (value locked, the SigmaUSD bank) and oracle_pools. Keep it to a few lines with numbers, and link ergoscan.me.",
  },
];

export function listPrompts() {
  return { prompts: PROMPTS.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args })) };
}

/** The prompt's messages, or an error text when the name or a required argument is wrong. */
export function getPrompt(name: unknown, args: unknown): { result: unknown } | { error: string } {
  const p = PROMPTS.find((x) => x.name === name);
  if (!p) return { error: `Unknown prompt: ${String(name)}. Use prompts/list.` };
  const given = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const values: Record<string, string> = {};
  for (const a of p.arguments) {
    const v = typeof given[a.name] === "string" ? (given[a.name] as string).trim().slice(0, 3000) : "";
    if (!v && a.required) return { error: `Prompt ${p.name} needs the argument "${a.name}".` };
    values[a.name] = v;
  }
  return {
    result: {
      description: p.description,
      messages: [{ role: "user", content: { type: "text", text: p.text(values) } }],
    },
  };
}
