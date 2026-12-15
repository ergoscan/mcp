// Offline tests of trace_funds (no network).
// 1. The walk on a small made-up graph: port of skills/ergoscan-trace/tests/test_trace.py.
// 2. Real traces recorded from api.ergoscan.me in test/fixtures-trace: the result must equal, value for
//    value and key for key, what trace_funds.py printed for the same responses.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import { Api, ApiError, FEE_TREE } from "../src/api.js";
import type { FetchLike } from "../src/api.js";
import { minErgToNano, traceFunds } from "../src/tools/trace-funds.js";
import type { TraceOptions } from "../src/tools/trace-funds.js";

type Obj = Record<string, any>;
type Reply = { status: number; body: unknown } | undefined;

/** An Api whose fetch answers from `route(pathWithQuery)` (undefined = 404) and logs every path. */
function fakeApi(route: (path: string) => Reply, onFetch?: (path: string) => void): { api: Api; log: string[] } {
  const log: string[] = [];
  const fetch: FetchLike = async (url) => {
    const path = url.replace("https://api.test", "");
    log.push(path);
    onFetch?.(path);
    const reply = route(path) ?? { status: 404, body: { error: "not_found" } };
    const text = JSON.stringify(reply.body);
    return { status: reply.status, ok: reply.status < 300, headers: { get: () => null }, text: async () => text };
  };
  return { api: new Api({ baseUrl: "https://api.test", fetch, minIntervalMs: 0, sleep: async () => {} }), log };
}

// ── 1. The made-up graph ──

const WALLET = "0008cd02" + "11".repeat(32);
const WALLET2 = "0008cd03" + "22".repeat(32);
const EXCHANGE = "0008cd02" + "ee".repeat(32);
const POOL = "1999030f0400"; // any tree that is not a wallet
const TOKEN = "70".repeat(32);

const id = (s: string) => s.padEnd(64, "0");
const addr = (tree: string) => `addr-${tree.slice(6, 14)}`;

function box(boxId: string, value: number, tree: string, o: { spent?: string; madeIn?: string; assets?: Obj[] } = {}): Obj {
  return {
    boxId: id(boxId),
    value: String(value),
    ergoTree: tree,
    address: addr(tree),
    spentTransactionId: o.spent ? id(o.spent) : null,
    outputTransactionId: o.madeIn ? id(o.madeIn) : null,
    assets: o.assets ?? [],
  };
}

function tx(txId: string, inputs: Obj[], outputs: Obj[], height = 100): Obj {
  return { id: id(txId), inclusionHeight: height, timestamp: 1_700_000_000_000, inputs, outputs };
}

const SIG = [{ tokenId: TOKEN, amount: "1050", name: "SigUSD", decimals: 2 }];

// a: wallet pays 5 ERG (+10.50 SigUSD) to wallet2 (spent in b), 1 ERG change back to itself, fee
// b: wallet2 (two inputs: merges) pays 4 ERG into a pool (spent in c), 0.9 ERG to the exchange (spent in d)
// c: the pool box is spent again
// d: the exchange moves it on
const GRAPH: Record<string, Obj> = {
  a: tx("a", [box("i0", 6_002_000_000, WALLET, { assets: SIG })], [
    box("a0", 5_000_000_000, WALLET2, { spent: "b", assets: SIG }),
    box("a1", 1_000_000_000, WALLET),
    box("af", 2_000_000, FEE_TREE, { spent: "z" }),
  ]),
  b: tx("b", [box("a0", 5_000_000_000, WALLET2, { madeIn: "a", assets: SIG }), box("x0", 1, WALLET2, { madeIn: "q" })], [
    box("b0", 4_000_000_000, POOL, { spent: "c", assets: SIG }),
    box("b1", 900_000_000, EXCHANGE, { spent: "d" }),
  ]),
  c: tx("c", [box("b0", 4_000_000_000, POOL, { madeIn: "b" })], [box("c0", 4_000_000_000, POOL)]),
  d: tx("d", [box("b1", 900_000_000, EXCHANGE, { madeIn: "b" })], [box("d0", 900_000_000, WALLET)]),
};
const TAGS: Record<string, Obj> = {
  [addr(EXCHANGE)]: { name: "Big Exchange hot", project: { name: "Big Exchange", category: "exchange" }, current: true },
};

function graphRoute(path: string): Reply {
  const key = path.replace(/\?.*$/, "").split("/").pop() ?? "";
  if (path.startsWith("/v1/transactions/")) {
    const t = GRAPH[key.replace(/0+$/, "")];
    return t ? { status: 200, body: t } : undefined;
  }
  if (path.startsWith("/v1/addresses/")) return { status: 200, body: { name: TAGS[key] ?? null } };
  if (path.startsWith("/v1/boxes/")) {
    for (const t of Object.values(GRAPH)) {
      for (const b of t.outputs) if (b.boxId === key) return { status: 200, body: { ...b, transactionId: t.id } };
    }
  }
  return undefined;
}

async function walk(opts: Partial<TraceOptions> = {}): Promise<Obj> {
  const { api } = fakeApi(graphRoute);
  return traceFunds(api, { tx: id("a"), ...opts });
}

const reasons = (r: Obj): Record<string, string> => Object.fromEntries(r.ends.map((e: Obj) => [e.boxId.slice(0, 2), e.reason]));
const edgeBoxes = (r: Obj): string[] => r.edges.map((e: Obj) => e.boxId.slice(0, 2));
const has = (r: Obj, text: string) => r.limits.some((x: string) => x.includes(text));

test("the fee box is never followed", async () => {
  assert.ok(!edgeBoxes(await walk()).includes("af"));
});

test("change is not followed by default", async () => {
  const r = await walk();
  assert.equal(reasons(r).a1, "change back to the sender (not followed)");
  assert.ok(!edgeBoxes(r).includes("a1"));
  assert.equal(reasons(await walk({ followChange: true })).a1, "unspent");
});

test("an exchange tag stops the walk; without tags it goes on", async () => {
  const r = await walk();
  assert.ok(reasons(r).b1?.startsWith("exchange: Big Exchange hot"));
  assert.ok(!(id("d") in r.txs));
  assert.ok(id("d") in (await walk({ tags: false })).txs);
});

test("a contract stops the walk unless asked", async () => {
  assert.equal(reasons(await walk()).b0, "contract (not followed)");
  assert.ok(id("c") in (await walk({ throughContracts: true })).txs);
});

test("a merge marks edges mixed", async () => {
  const r = await walk();
  const byBox = Object.fromEntries(r.edges.map((e: Obj) => [e.boxId.slice(0, 2), e]));
  assert.equal(byBox.a0.mixed, false);
  assert.equal(byBox.b0.mixed, true);
  assert.ok(has(r, "mixed"));
});

test("the depth limit is reported", async () => {
  const r = await walk({ depth: 1 });
  assert.ok(has(r, "depth limit"));
  assert.deepEqual(Object.keys(r.txs), [id("a")]);
});

test("the call budget is reported only when spent", async () => {
  assert.ok(has(await walk({ maxCalls: 1 }), "call budget"));
  assert.ok(!has(await walk(), "call budget"));
});

test("a start that cannot be read is an error, not a partial trace", async () => {
  await assert.rejects(walk({ tx: id("f") }), (e: unknown) => e instanceof ApiError && e.status === 404);
  await assert.rejects(walk({ tx: undefined, box: id("f") }), (e: unknown) => e instanceof ApiError && e.status === 404);
});

test("per-tx keeps the largest boxes", async () => {
  const r = await walk({ perTx: 1, depth: 1, followChange: true });
  assert.deepEqual(edgeBoxes(r), ["a0"]);
  assert.ok(has(r, "not followed (--per-tx 1)"));
});

test("backward links each input to the transaction that made it", async () => {
  const r = await walk({ tx: id("b"), direction: "backward", depth: 2 });
  const first = r.edges.find((e: Obj) => e.boxId.startsWith("a0"));
  assert.deepEqual([first.from, first.to], [id("a"), id("b")]);
  assert.ok(has(r, "backward: each input box"));
});

test("min-erg skips small boxes", async () => {
  const r = await walk({ minErg: "2", depth: 1, followChange: true });
  assert.deepEqual(edgeBoxes(r), ["a0"]);
});

test("a token trace uses token units", async () => {
  const r = await walk({ token: TOKEN, throughContracts: true });
  const a0 = r.edges.find((e: Obj) => e.boxId.startsWith("a0"));
  assert.equal(a0.amount, "10.5 SigUSD");
  assert.equal(a0.tokenAmount, "1050");
  assert.ok(!edgeBoxes(r).includes("b1")); // holds no SigUSD
  assert.equal(r.params.tokenName, "SigUSD");
  assert.equal(r.params.tokenDecimals, 2);
});

test("forward from a box starts at its spender", async () => {
  const r = await walk({ tx: undefined, box: id("a0"), depth: 1 });
  assert.deepEqual(Object.keys(r.txs), [id("b")]);
  assert.ok(r.edges.length > 0 && r.edges.every((e: Obj) => e.mixed));
});

test("a box already on an exchange ends at once", async () => {
  const r = await walk({ tx: undefined, box: id("b1") });
  assert.deepEqual(r.txs, {});
  assert.ok(reasons(r).b1?.startsWith("exchange:"));
});

test("a transaction that fails mid-walk is a limit, not an error", async () => {
  const { api } = fakeApi((p) => (p.startsWith(`/v1/transactions/${id("c")}`) ? { status: 500, body: {} } : graphRoute(p)));
  const r = await traceFunds(api, { tx: id("a"), throughContracts: true });
  assert.ok(has(r, `tx c00000…0000 could not be read: 500`));
});

test("results: key order, ends tagged after the walk, calls counted", async () => {
  const { api, log } = fakeApi(graphRoute);
  const r = await traceFunds(api, { tx: id("a") });
  assert.deepEqual(Object.keys(r), ["start", "params", "txs", "edges", "ends", "limits", "apiCalls"]);
  assert.deepEqual(r.params, {
    direction: "forward", depth: 3, perTx: 3, minErg: "0", token: null, tokenName: null, tokenDecimals: null,
    followChange: false, throughContracts: false, tags: true, maxCalls: 60,
  });
  const info = (r.txs as Obj)[id("a")];
  assert.deepEqual(info, {
    id: id("a"), height: 100, time: "2023-11-14T22:13:20Z", inputs: 1, inputOwners: 1, action: null, protocol: null,
    actorName: null, counterpartyName: null, link: `https://ergoscan.me/tx/${id("a")}`,
  });
  const ex = (r.ends as Obj[]).find((e) => e.boxId.startsWith("b1"));
  assert.deepEqual(Object.keys(ex ?? {}), ["boxId", "address", "reason", "valueNano", "amount", "boxTokens", "link", "tag"]);
  assert.equal(r.apiCalls, log.length);
});

test("an abort stops the walk (it is not swallowed as a failed tag lookup)", async () => {
  const controller = new AbortController();
  const { api } = fakeApi(graphRoute, (p) => {
    if (p.startsWith("/v1/transactions/")) controller.abort(new Error("stop"));
  });
  await assert.rejects(traceFunds(api, { tx: id("a"), signal: controller.signal }), /stop/);
});

// ── Inputs ──

test("bad input throws a clear error", async () => {
  const { api, log } = fakeApi(graphRoute);
  const bad: Array<[Obj, RegExp]> = [
    [{}, /exactly one of tx or box/],
    [{ tx: id("a"), box: id("a0") }, /exactly one of tx or box/],
    [{ tx: "abc" }, /tx: not a 64-hex id/],
    [{ tx: "" }, /tx: not a 64-hex id/],
    [{ box: "z".repeat(64) }, /box: not a 64-hex id/],
    [{ tx: id("a"), token: "70" }, /token: not a 64-hex id/],
    [{ tx: id("a"), direction: "sideways" }, /direction must be/],
    [{ tx: id("a"), depth: 2.5 }, /depth must be an integer/],
    [{ tx: id("a"), perTx: "many" }, /perTx must be an integer/],
    [{ tx: id("a"), minErg: "-1" }, /non-negative number of ERG/],
    [{ tx: id("a"), minErg: "lots" }, /non-negative number of ERG/],
    [{ tx: id("a"), followChange: "yes" }, /followChange must be true or false/],
  ];
  for (const [opts, message] of bad) await assert.rejects(traceFunds(api, opts as TraceOptions), message, JSON.stringify(opts));
  assert.equal(log.length, 0);
});

test("counts are clamped like the Python CLI; ids are trimmed and lower-cased", async () => {
  const { api } = fakeApi(graphRoute);
  const r = await traceFunds(api, { tx: `  ${id("A")} `, depth: 99, perTx: 0, maxCalls: 1000 });
  assert.equal(r.start, id("a"));
  const p = r.params as Obj;
  assert.deepEqual([p.depth, p.perTx, p.maxCalls], [8, 1, 100]);
  const low = await traceFunds(api, { tx: id("a"), depth: -5, perTx: 50, maxCalls: 0 });
  assert.deepEqual([(low.params as Obj).depth, (low.params as Obj).perTx, (low.params as Obj).maxCalls], [1, 20, 1]);
});

test("minErg is read like Python's Decimal and truncated to nanoERG", () => {
  // Values checked against int(Decimal(x) * 10**9).
  const cases: Array<[string, bigint]> = [
    ["0", 0n], ["-0", 0n], ["1_000", 1_000_000_000_000n], [" 0.5 ", 500_000_000n], ["1.", 1_000_000_000n],
    [".5", 500_000_000n], ["+.5", 500_000_000n], ["1e-3", 1_000_000n], ["1_0.5_0", 10_500_000_000n],
    ["1E+2", 100_000_000_000n], ["\t2\n", 2_000_000_000n], ["0.0000000019", 1n], ["0.00000000099", 0n],
    ["1.2345678901", 1_234_567_890n], ["0.05", 50_000_000n],
  ];
  for (const [text, nano] of cases) assert.equal(minErgToNano(text), nano, JSON.stringify(text));
  for (const text of ["0x1", ".", "e5", "-1", "-0.1", "NaN", "Infinity", ""]) {
    assert.throws(() => minErgToNano(text), /non-negative number of ERG/, JSON.stringify(text));
  }
});

// ── 2. Recorded real traces ──

const DIR = new URL("../../test/fixtures-trace/", import.meta.url);
const FIXTURES = readdirSync(DIR).filter((n) => /^trace-.*\.json$/.test(n)).sort();

test("recorded traces give exactly what trace_funds.py gave", async () => {
  assert.ok(FIXTURES.length >= 4);
  for (const name of FIXTURES) {
    const doc = JSON.parse(readFileSync(new URL(name, DIR), "utf8")) as Obj;
    const routes = doc.responses as Obj;
    const { api, log } = fakeApi((p) => (Object.hasOwn(routes, p) ? { status: 200, body: routes[p] } : undefined));
    const r = await traceFunds(api, doc.opts as TraceOptions);
    assert.equal(JSON.stringify(r, null, 1), JSON.stringify(doc.expected, null, 1), name);
    assert.deepEqual(log, Object.keys(routes), `${name}: same calls in the same order`);
  }
});
