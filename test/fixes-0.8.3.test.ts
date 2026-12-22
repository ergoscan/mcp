/**
 * 0.8.3: ErgoScan's token marks (lure / caution) as a plain warning on token tools and address tokens;
 * nothing changes for unmarked tokens or an API without marks.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Api, type FetchLike } from "../src/api.js";
import { ResponseCache } from "../src/cache.js";
import { McpServer } from "../src/server.js";
import { markView } from "../src/tools/marks.js";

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

function route(marks: "on" | "off" | "fail"): Route {
  return (url) => {
    const p = url.pathname;
    if (p === "/v1/tokens/marks") {
      if (marks === "fail") return { status: 502, body: { error: "bad_gateway" } };
      return { body: marks === "on" ? { loadedAt: 1797916840628, items: MARKS, lureHolders: 1000 } : { loadedAt: null, items: {}, lureHolders: 1000 } };
    }
    const token = /^\/v1\/tokens\/([0-9a-f]{64})(\/\w+)?$/.exec(p);
    if (token) {
      const id = token[1]!;
      if (token[2] === "/holders") return { body: { name: NAMES[id], decimals: 0, totalAmountRaw: "10", holders: [{ rank: 1, address: ADDR, amountRaw: "5" }], pagination: { total: 1, hasMore: false } } };
      if (token[2] === "/txs") return { body: { items: [], pagination: { total: 0, hasMore: false } } };
      if (token[2] === "/price") return { body: { symbol: NAMES[id], priceErg: null } };
      if (token[2] === "/pools") return { body: { pools: [] } };
      return { body: { tokenId: id, name: NAMES[id], decimals: 0, emissionAmount: "10", holders: 5, ...(marks === "on" && MARKS[id] ? { mark: MARKS[id] } : {}) } };
    }
    if (p === "/v1/search") return { body: { hits: [{ type: "token", id: SIGUSD, label: "SigUSD" }, { type: "token", id: COPY, label: "SigUSD" }] } };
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

/** A result without marks and without what counts them. */
function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter((x) => !(typeof x === "string" && x.includes("have a warning on ErgoScan"))).map(strip);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "mark").map(([k, x]) => [k, strip(x)]));
}

test("reasons in words: the site in the name is never repeated", () => {
  const link = markView(MARKS[LURE])!;
  assert.equal(link.level, "lure");
  assert.match(link.warning, /^warning: name carries a link to an outside site; at least 1,000 addresses hold it\. Do not visit/);
  assert.ok(!/claimrsn/i.test(JSON.stringify(link)));
  assert.match(markView(MARKS[NOTICE])!.warning, /imitates a system notice/);
  assert.match(markView(MARKS[COPY])!.warning, new RegExp(`name copies SigUSD, but this is a different token \\(SigUSD is ${SIGUSD}\\)`));
  assert.match(markView({ level: "caution", reasons: [{ kind: "copy", of: "ERG", ofId: null }] })!.warning, /name copies ERG, Ergo's own coin/);
  for (const v of [undefined, null, {}, { level: "new", reasons: MARKS[LURE]!.reasons }, { level: "lure", reasons: [{ kind: "new" }] }]) assert.equal(markView(v), null);
});

test("the four token tools carry the warning", async () => {
  const { call } = setup("on");
  assert.equal(mark(await call("get_token", { token: LURE }))?.level, "lure");
  for (const tool of ["token_holders", "token_transfers", "token_market"]) {
    const r = await call(tool, { token: LURE });
    assert.match(mark(r.token)?.warning ?? "", /link to an outside site/, tool);
    assert.equal(mark((await call(tool, { token: SIGUSD })).token), undefined, tool);
  }
  const byName = await call("get_token", { token: "SigUSD" });
  assert.equal(mark(byName), undefined);
  assert.equal(mark((byName.otherTokensWithThisName as Obj[])[0])?.level, "caution");
});

test("describe_address: warnings on held and pending tokens, one note, also when the list is cut", async () => {
  const { call, seen } = setup("on");
  const r = await call("describe_address", { address: ADDR });
  const tokens = r.tokens as Obj[];
  assert.deepEqual(tokens.map((t) => [t.tokenId, mark(t)?.level]).filter(([, l]) => l).sort(), [[LURE, "lure"], [COPY, "caution"]].sort());
  assert.equal(mark((r.pendingTokens as Obj[])[0])?.level, "lure");
  assert.ok((r.notes as string[]).some((n) => n.startsWith("2 token(s) held here have a warning on ErgoScan (1 lure, 1 caution)")));
  assert.equal(r.apiCalls, seen.length);
  const cut = await call("describe_address", { address: ADDR, tokens: 0 });
  assert.ok((cut.notes as string[]).some((n) => n.startsWith("2 token(s) held here")));
  // The list is kept: the second report did not ask for it again.
  assert.equal(seen.filter((p) => p === "/v1/tokens/marks").length, 1);
});

test("an API without marks, or a failed read: the same answers without warnings", async () => {
  const on = setup("on");
  const calls: [string, Obj][] = [
    ["get_token", { token: LURE }], ["get_token", { token: "SigUSD" }], ["token_holders", { token: LURE }], ["token_transfers", { token: LURE }],
    ["token_market", { token: LURE }], ["describe_address", { address: ADDR }],
  ];
  const marked = [];
  for (const [tool, args] of calls) marked.push(await on.call(tool, args));
  for (const state of ["off", "fail"] as const) {
    const s = setup(state);
    for (const [i, [tool, args]] of calls.entries()) {
      const plain = await s.call(tool, args);
      assert.ok(!JSON.stringify(plain).includes('"mark"'), tool);
      // `apiCalls` may differ by the one read of the list, kept or not.
      assert.deepEqual({ ...(strip(marked[i]) as Obj), apiCalls: 0 }, { ...plain, apiCalls: 0 }, `${state} ${tool}`);
    }
  }
});

test("the shared cache does not keep an empty list of an API that has just started", () => {
  const cache = new ResponseCache();
  const url = "http://127.0.0.1:4401/v1/tokens/marks";
  cache.store(url, JSON.stringify({ loadedAt: null, items: {}, lureHolders: 1000 }));
  assert.equal(cache.fresh(url), undefined);
  cache.store(url, JSON.stringify({ loadedAt: 1797916840628, items: {}, lureHolders: 1000 }));
  assert.ok(cache.fresh(url));
});
