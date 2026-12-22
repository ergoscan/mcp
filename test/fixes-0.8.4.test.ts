/**
 * 0.8.4: the same token warnings in `search` and `explain_transaction`.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Api, type FetchLike } from "../src/api.js";
import { ResponseCache } from "../src/cache.js";
import { McpServer } from "../src/server.js";

type Obj = Record<string, unknown>;
type Route = (url: URL) => { status?: number; body: unknown };

// Live marks, 22 Dec 2026.
const LURE = "31ac0f72b036502a17e27ff3bc9eb1b3ae4eef9aa4a3c3bd818475d6326cbd9f";
const NOTICE = "c9eb821881cae4bd95e5be33d682007eee32672bae65a29b61dcbd6e06264c20";
const COPY = "96c402c0e658909aa03f534006124f0e43725c467dbc8dea39680d0861892de5";
const SIGUSD = "03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04";
const MARKS: Record<string, Obj> = {
  [LURE]: { level: "lure", reasons: [{ kind: "link", host: "claimrsn.tech" }], holders: 27847 },
  [NOTICE]: { level: "lure", reasons: [{ kind: "notice", text: "notice" }], holders: 13549 },
  [COPY]: { level: "caution", reasons: [{ kind: "copy", of: "SigUSD", ofId: SIGUSD }], holders: 18 },
};
const NAMES: Record<string, string> = { [LURE]: "ClaimRSN.tech", [NOTICE]: "$ NOTICE: storage rent due", [COPY]: "SigUSD", [SIGUSD]: "SigUSD" };
const ADDR = "9hY16vzHmmfyVBwKeFGHvb2bMFsG94A1u7To1QWtUokACyFVENQ";

const TX = "ab".repeat(32);
const tree = (n: string) => `0008cd02${n.repeat(64)}`;
const box = (n: string, address: string, value: number, ids: string[]) => ({
  boxId: n.repeat(64), value: String(value), ergoTree: tree(n), address, assets: ids.map((tokenId) => ({ tokenId, amount: "1", name: NAMES[tokenId], decimals: 0 })),
});
/** 30 receivers of 1 ERG; the lure goes to the one with the smallest change, which the cut drops. */
const tx: Obj = {
  id: TX, inclusionHeight: 1, timestamp: 1700000000000, numConfirmations: 5, dataInputs: [],
  inputs: [box("1", ADDR, 40_000_000_000, [LURE, SIGUSD])],
  outputs: [...Array.from({ length: 30 }, (_, i) => box("2", `9receiver${i}`, 1_000_000_000, [])), box("3", "9last", 1_000_000, [LURE]), box("4", "9sig", 9_999_000_000, [SIGUSD])],
};

function route(marks: "on" | "off" | "fail"): Route {
  return (url) => {
    const p = url.pathname;
    if (p === "/v1/tokens/marks") {
      if (marks === "fail") return { status: 502, body: { error: "bad_gateway" } };
      return { body: marks === "on" ? { loadedAt: 1797916840628, items: MARKS, lureHolders: 1000 } : { loadedAt: null, items: {}, lureHolders: 1000 } };
    }
    if (p === `/v1/transactions/${TX}`) return { body: tx };
    if (p.endsWith("/names")) return { body: { names: {} } };
    const token = /^\/v1\/tokens\/([0-9a-f]{64})(\/\w+)?$/.exec(p);
    if (token) {
      const id = token[1]!;
      if (token[2] === "/holders") return { body: { name: NAMES[id], decimals: 0, totalAmountRaw: "10", holders: [{ rank: 1, address: ADDR, amountRaw: "5" }], pagination: { total: 1, hasMore: false } } };
      if (token[2] === "/txs") return { body: { items: [], pagination: { total: 0, hasMore: false } } };
      if (token[2] === "/price") return { body: { symbol: NAMES[id], priceErg: null } };
      if (token[2] === "/pools") return { body: { pools: [] } };
      return { body: { tokenId: id, name: NAMES[id], decimals: 0, emissionAmount: "10", holders: 5, ...(marks === "on" && MARKS[id] ? { mark: MARKS[id] } : {}) } };
    }
    if (p === "/v1/search") return { body: { hits: [{ type: "token", id: SIGUSD, label: "SigUSD" }, { type: "token", id: COPY, label: "SigUSD" }, { type: "address", id: ADDR, label: ADDR }] } };
    if (p.endsWith("/balance/total")) {
      const row = (id: string) => ({ tokenId: id, name: NAMES[id], decimals: 0, amount: "1" });
      return { body: { confirmed: { nanoErgs: "1000000000", tokens: [LURE, COPY, SIGUSD].map(row) }, unconfirmed: { nanoErgs: "0", tokens: [row(NOTICE)] } } };
    }
    if (p.endsWith("/transactions")) return { body: { items: [] } };
    if (p.endsWith("/rent-due")) return { body: { blocksUntilRent: null } };
    if (p.startsWith("/v1/addresses/")) return { body: { firstTs: 1700000000000, pagination: { txs: { total: 0 } } } };
    return { status: 404, body: { error: "not_found" } };
  };
}

function setup(marks: "on" | "off" | "fail") {
  const seen: string[] = [];
  const answer = route(marks);
  const fetch: FetchLike = async (input) => {
    seen.push(new URL(input).pathname);
    const r = answer(new URL(input));
    const status = r.status ?? 200;
    return { status, ok: status < 300, headers: { get: () => null }, text: async () => JSON.stringify(r.body) };
  };
  const api = new Api({ fetch, minIntervalMs: 0, sleep: async () => {} });
  const server = new McpServer({ api, log: () => {} });
  const call = async (name: string, args: Obj): Promise<Obj> => {
    const r = (await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: { content: { text: string }[] } };
    return JSON.parse(r.result.content[0]!.text) as Obj;
  };
  return { call, seen };
}

const mark = (o: unknown) => (o as { mark?: { level: string; warning: string } }).mark;


test("search: a warning on marked token hits only, and one note", async () => {
  const { call } = setup("on");
  const r = await call("search", { query: "sigusd" });
  const hits = r.hits as Obj[];
  assert.deepEqual(hits.map((h) => mark(h)?.level), [undefined, "caution", undefined]);
  assert.match(String(r.note), /^1 of the 2 token\(s\) found have a warning/);
  for (const state of ["off", "fail"] as const) {
    const plain = await setup(state).call("search", { query: "sigusd" });
    assert.ok(!JSON.stringify(plain).includes('"mark"'));
    assert.equal(plain.note, undefined);
  }
});

test("explain_transaction: a warning on moved tokens, counted also when its address is cut", async () => {
  const { call, seen } = setup("on");
  const r = await call("explain_transaction", { tx_id: TX, flows: 5 });
  const flows = r.flows as Obj[];
  assert.equal(flows.length, 5);
  const sender = flows.find((f) => f.address === ADDR)!;
  const byId = new Map((sender.tokens as Obj[]).map((t) => [t.tokenId, t]));
  assert.equal(mark(byId.get(LURE))?.level, "lure");
  assert.equal(mark(byId.get(SIGUSD)), undefined);
  assert.ok((r.notes as string[]).some((n) => n.startsWith("1 token(s) in this transaction have a warning on ErgoScan (1 lure, 0 caution)")));
  // `apiCalls` leaves out the names of the addresses, as before.
  assert.equal(r.apiCalls, seen.filter((p) => !p.endsWith("/names")).length);
  for (const state of ["off", "fail"] as const) {
    const plain = await setup(state).call("explain_transaction", { tx_id: TX, flows: 5 });
    assert.ok(!JSON.stringify(plain).includes('"mark"'));
    assert.ok(!((plain.notes as string[] | undefined) ?? []).some((n) => n.includes("warning on ErgoScan")));
  }
});
