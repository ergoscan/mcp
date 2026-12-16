// Fixes of 0.4.0 (audit of 16 Dec 2026): errors with the public URL and a hint, ids taken out of links,
// one meaning of `amount` in every tool, capped token and flow lists, rich_list share and owner kind.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Api, ApiError, type FetchLike } from "../src/api.js";
import { errorInfo, McpServer } from "../src/server.js";
import { scaleAmounts } from "../src/tools/deep.js";
import { normalizeArgs } from "../src/validate.js";
import { TOOLS } from "../src/tools/index.js";

type Route = (url: URL) => { status?: number; body: unknown };

function fakeFetch(route: Route, seen: string[] = []): FetchLike {
  return async (input) => {
    seen.push(input);
    const r = route(new URL(input));
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: async () => JSON.stringify(r.body) };
  };
}

/** A server whose API sits on loopback but is shown to the model as api.ergoscan.me (as hosted). */
function hosted(route: Route, seen?: string[]) {
  const api = new Api({ baseUrl: "http://127.0.0.1:4401", publicUrl: "https://api.ergoscan.me", fetch: fakeFetch(route, seen), minIntervalMs: 0, sleep: async () => {} });
  return new McpServer({ api, log: () => {} });
}

async function result(s: McpServer, name: string, args: unknown) {
  const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  return { isError: r.result.isError === true, json: JSON.parse(r.result.content[0]!.text) as Record<string, unknown> };
}

const TX = "3687b08e29d5c1d6c0da9986375b1366d4a0e7c0d4c0af0916c5f20da4501c82";
const ADDR = "9how9k2dp67jXDnCM6TeRPKtQrToCs5MYL2JoSgyGHLXm1eHxWs";

test("errors name the public API, never the loopback one, and say what to do", async () => {
  const s = hosted(() => ({ status: 404, body: { error: "not_found" } }));
  const r = await result(s, "get_box", { box_id: "a".repeat(64) });
  assert.equal(r.isError, true);
  assert.doesNotMatch(JSON.stringify(r.json), /127\.0\.0\.1|4401/);
  assert.match(String(r.json.error), /https:\/\/api\.ergoscan\.me\/v1\/boxes\//);
  assert.equal(r.json.code, "not_found");
  assert.equal(r.json.retryable, false);
  assert.match(String(r.json.hint), /explain_transaction/);
  const chart = await result(hosted(() => ({ status: 404, body: { error: "unknown_chart" } })), "get_chart", { chart: "nope" });
  assert.match(String(chart.json.hint), /get_chart without arguments/);
  const down = errorInfo(new ApiError(0, "network", "http://127.0.0.1:4401/v1/stats"));
  assert.equal(down.retryable, true);
  assert.doesNotMatch(down.error, /127\.0\.0\.1/);
});

test("ids and addresses pasted as links or with spaces are taken out before the check", async () => {
  const tool = (n: string) => TOOLS.find((t) => t.name === n)!;
  assert.equal(normalizeArgs(tool("explain_transaction").inputSchema, { tx_id: `https://ergoscan.me/tx/${TX}` }).tx_id, TX);
  assert.equal(normalizeArgs(tool("explain_transaction").inputSchema, { tx_id: ` ${TX}\n` }).tx_id, TX);
  assert.equal(normalizeArgs(tool("describe_address").inputSchema, { address: `ergoscan.me/address/${ADDR}?tab=tokens` }).address, ADDR);
  assert.equal(normalizeArgs(tool("describe_address").inputSchema, { address: `https://api.ergoscan.me/v1/addresses/${ADDR}/balance/total` }).address, ADDR);
  assert.equal(normalizeArgs(tool("search").inputSchema, { query: `https://ergoscan.me/token/${"b".repeat(64)}#holders` }).query, "b".repeat(64));
  assert.equal(normalizeArgs(tool("search").inputSchema, { query: "SigUSD/ERG" }).query, "SigUSD/ERG", "free text stays");
  const out = normalizeArgs(tool("search").inputSchema, JSON.parse('{"__proto__": "x"}') as Record<string, unknown>);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  const s = hosted(() => ({ status: 404, body: { error: "not_found" } }));
  const bad = await result(s, "explain_transaction", { tx_id: "abc" });
  assert.match(String(bad.json.error), /expected: 64-hex transaction id.*got 3 characters/);
  assert.equal(bad.json.code, "invalid_arguments");
});

test("token amounts: `amount` is scaled in every tool, `amountRaw` keeps base units", () => {
  const out = scaleAmounts({
    tokens: [
      { tokenId: "t1", name: "bPaideia", decimals: 4, amount: "120000", display: "12", link: "x" },
      { tokenId: "t2", name: null, decimals: null, amount: "5", display: "5", link: "y" },
    ],
    fee: { nanoErg: "1100000", erg: "0.0011" },
  }) as { tokens: Record<string, unknown>[]; fee: Record<string, unknown> };
  assert.deepEqual(out.tokens[0], { tokenId: "t1", name: "bPaideia", decimals: 4, amount: "12", amountRaw: "120000", link: "x" });
  assert.deepEqual(out.tokens[1], { tokenId: "t2", name: null, decimals: null, amount: "5", amountRaw: "5", rawUnits: true, link: "y" });
  assert.deepEqual(out.fee, { nanoErg: "1100000", erg: "0.0011" }, "non-token objects are untouched");
});

test("describe_address lists 25 tokens by default and says how many more there are", async () => {
  const tokens = Array.from({ length: 80 }, (_, i) => ({ tokenId: i.toString(16).padStart(64, "0"), name: `T${String(i).padStart(2, "0")}`, decimals: 2, amount: "1050" }));
  const s = hosted((u) => {
    if (u.pathname.endsWith("/balance/total")) return { body: { confirmed: { nanoErgs: "1000000000", tokens }, unconfirmed: { nanoErgs: "0", tokens: [] } } };
    if (u.pathname.endsWith("/rent-due")) return { body: { blocksUntilRent: null } };
    if (u.pathname.endsWith("/transactions")) return { body: { items: [] } };
    return { body: { name: null, firstTs: 1, lastTs: 2, pagination: { txs: { total: 3 } } } };
  });
  const r = await result(s, "describe_address", { address: ADDR, transactions: 0 });
  const list = r.json.tokens as Record<string, unknown>[];
  assert.equal(list.length, 25);
  assert.equal(r.json.tokensOmitted, 55);
  assert.equal((r.json.balance as { tokenCount: number }).tokenCount, 80);
  assert.equal(list[0]!.amount, "10.5");
  assert.equal(list[0]!.amountRaw, "1050");
  assert.ok((r.json.notes as string[]).some((n) => /showing 25 of 80/.test(n)));
  const all = await result(s, "describe_address", { address: ADDR, transactions: 0, tokens: 300 });
  assert.equal((all.json.tokens as unknown[]).length, 80);
  assert.equal(all.json.tokensOmitted, undefined);
});

test("explain_transaction keeps the flows with the largest ERG change and sums up the rest", async () => {
  const P2PK = (n: number) => `0008cd${n.toString(16).padStart(66, "0")}`;
  const outputs = Array.from({ length: 60 }, (_, i) => ({ boxId: `o${i}`, address: `9addr${i}`, ergoTree: P2PK(i + 1), value: String((i + 1) * 1_000_000), assets: [] }));
  const tx = {
    id: TX,
    inclusionHeight: 100,
    timestamp: 1_700_000_000_000,
    numConfirmations: 5,
    inputs: [{ boxId: "in0", address: "9sender", ergoTree: P2PK(999), value: String(60 * 61 / 2 * 1_000_000 + 1_000_000), assets: [] }],
    dataInputs: [],
    outputs,
    meaning: null,
  };
  const s = hosted((u) => (u.pathname === `/v1/transactions/${TX}` ? { body: tx } : { status: 404, body: { error: "not_found" } }));
  const r = await result(s, "explain_transaction", { tx_id: TX, flows: 10, lookup_token_names: false });
  const flows = r.json.flows as { address: string; ergNano: string }[];
  assert.equal(flows.length, 10);
  assert.ok(flows.some((f) => f.address === "9sender"), "the payer, the largest change, stays");
  assert.ok(flows.some((f) => f.address === "9addr59"));
  const omitted = r.json.flowsOmitted as { addresses: number; ergNano: string };
  assert.equal(omitted.addresses, 51);
  const shown = flows.reduce((sum, f) => sum + BigInt(f.ergNano), 0n);
  assert.equal(shown + BigInt(omitted.ergNano), -1_000_000n, "shown + omitted = minus the fee-less remainder");
});

test("rich_list: share of the total supply and the owner's kind", async () => {
  const s = hosted(() => ({
    body: {
      ergUsd: 0.14,
      shareOf: "total supply",
      items: [{ rank: 1, address: ADDR, balanceNano: 2_586_651_261_150_540, sharePct: 2.64, isContract: false, label: "KuCoin main 1eHxWs", labelCategory: "exchange" }],
    },
  }));
  const r = await result(s, "rich_list", { limit: 1 });
  const a = (r.json.addresses as Record<string, unknown>[])[0]!;
  assert.equal(a.label, "KuCoin main 1eHxWs");
  assert.equal(a.labelKind, "exchange");
  assert.equal(a.sharePct, 2.64);
  assert.equal(r.json.shareOf, "total supply");
});
