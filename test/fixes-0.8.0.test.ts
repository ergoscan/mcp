/**
 * 0.8.0: address_counterparties, common_counterparties and the filters of address_transactions, on a
 * fake short address card (/v1/addresses/{a}?txLimit=…&txCursor=…) with keyset pages.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Api, isoTime, type FetchLike } from "../src/api.js";
import { McpServer } from "../src/server.js";
import { aggregate, cursorAtHeight, directLink, scanActivity, type ActRow } from "../src/tools/counterparties.js";
import { TOOLS } from "../src/tools/index.js";

type Obj = Record<string, unknown>;
type Route = (url: URL) => { status?: number; body: unknown };

function fakeFetch(route: Route, seen: string[] = []): FetchLike {
  return async (input) => {
    seen.push(input);
    const r = route(new URL(input));
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: async () => JSON.stringify(r.body) };
  };
}

function server(route: Route, seen?: string[]) {
  const api = new Api({ baseUrl: "http://127.0.0.1:4401", publicUrl: "https://api.ergoscan.me", fetch: fakeFetch(route, seen), minIntervalMs: 0, sleep: async () => {} });
  return { s: new McpServer({ api, log: () => {} }), api };
}

async function call(s: McpServer, name: string, args: unknown) {
  const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  return { isError: r.result.isError === true, json: JSON.parse(r.result.content[0]!.text) as Obj };
}

const pad = (c: string, n: number) => c.repeat(n).slice(0, n);
const ME = `9f${pad("M", 49)}`;
const ALICE = `9g${pad("A", 49)}`;
const BOB = `9h${pad("B", 49)}`;
const CAROL = `9i${pad("C", 49)}`;
const CONTRACT = `2E${pad("x", 698)}`;
const MINER =
  "2iHkR7CWvD1R4j1yZg5bkeDRQavjAaVPeTDFGGLZduHyfWMuYpmhHocX8GJoaieTx78FntzJbCBVL6rf96ocJoZdmWBL2fci7NqWgAirppPQmZ7fN9V6z13Ay6brPriBKYqLp1bT2Fk4FkFLCfdPpe";
const TOKEN = pad("7", 64);

interface FakeTx {
  id: string;
  height: number;
  kind: string;
  erg: string;
  from: string[];
  to: string[];
  tokens?: Obj[];
}

/**
 * History of ME, newest first: 250 transactions, heights 1000 down to 751. As the real card: a
 * received one has the senders in `from` and ME in `to`, a sent one ME in `from`, intra ME on both.
 */
function history(): FakeTx[] {
  const out: FakeTx[] = [];
  for (let i = 0; i < 250; i++) {
    const height = 1000 - i;
    const id = pad(String(i % 10), 60) + String(1000 + i);
    if (i % 5 === 0) out.push({ id, height, kind: "received", erg: "2000000000000", from: [ALICE], to: [ME] }); // 2000 ERG from Alice
    else if (i % 5 === 1) out.push({ id, height, kind: "received", erg: "1000000000", from: [BOB, MINER], to: [ME] }); // 1 ERG from Bob
    else if (i % 5 === 2) out.push({ id, height, kind: "sent", erg: "-500000000000", from: [ME, MINER], to: [CAROL] }); // 500 ERG to Carol
    else if (i % 5 === 3) out.push({ id, height, kind: "intra", erg: "-1000000", from: [ME], to: [ME] });
    else out.push({ id, height, kind: "sent", erg: "-1000000", from: [ME], to: [CONTRACT], tokens: [{ tokenId: TOKEN, amount: "-250", name: "TOK", decimals: 2 }] });
  }
  return out;
}

/** The short card with keyset pages; `toOther` gives other addresses' histories. */
function cardRoute(byAddress: Record<string, FakeTx[]>, pages: { n: number }) {
  return (url: URL) => {
    const m = /^\/v1\/addresses\/([^/]+)$/.exec(url.pathname);
    if (url.pathname === "/v1/names/book") return { body: { items: [{ address: ALICE, name: "Alice exchange", project: { name: "AliceEx" } }] } };
    if (!m) return { status: 404, body: { error: "not found" } };
    pages.n++;
    const all = byAddress[decodeURIComponent(m[1]!)] ?? [];
    const limit = Number(url.searchParams.get("txLimit") ?? 25);
    const cur = url.searchParams.get("txCursor");
    let start = 0;
    if (cur) {
      const [h, id] = cur.split(":");
      start = all.findIndex((t) => t.height < Number(h) || (t.height === Number(h) && t.id < id!));
      if (start < 0) start = all.length;
    }
    const slice = all.slice(start, start + limit);
    const more = start + limit < all.length;
    const last = slice[slice.length - 1];
    return {
      body: {
        address: decodeURIComponent(m[1]!),
        recentTxs: slice.map((t) => ({ id: t.id, inclusionHeight: t.height, timestamp: 1_700_000_000_000 + t.height * 120_000, numConfirmations: 1001 - t.height, fee: "1100000", meaning: null, priceThen: { ergUsd: 0.5 } })),
        activity: Object.fromEntries(slice.map((t) => [t.id, { kind: t.kind, erg: t.erg, from: t.from, to: t.to, tokens: t.tokens ?? [] }])),
        pagination: { txs: { total: all.length, hasMore: more, nextCursor: more && last ? `${last.height}:${last.id}` : null } },
      },
    };
  };
}

test("28 tools; the 0.8.0 ones are read-only, after trace_funds, with output schemas", async () => {
  assert.equal(TOOLS.length, 28);
  const names = TOOLS.map((t) => t.name);
  assert.equal(names.indexOf("address_counterparties"), names.indexOf("trace_funds") + 1);
  const { s } = server(() => ({ body: {} }));
  const list = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: Obj[] } };
  for (const name of ["address_counterparties", "common_counterparties"]) {
    const t = list.result.tools.find((x) => x.name === name)!;
    assert.ok(t, name);
    assert.equal((t.annotations as Obj).readOnlyHint, true);
    assert.ok(Object.keys((t.outputSchema as { properties: Obj }).properties).length >= 6);
  }
});

test("a cursor at a height starts at that height or below", () => {
  assert.equal(cursorAtHeight(1939094), `1939095:${"0".repeat(64)}`);
});

test("scanActivity: pages of 100, stops at the limit, the window start or the end", async () => {
  const pages = { n: 0 };
  const { api } = server(cardRoute({ [ME]: history() }, pages));
  const signal = new AbortController().signal;
  const far = Date.now() + 60_000;
  const a = await scanActivity(api, ME, { fromHeight: null, toHeight: null, maxTx: 150, deadline: far, signal });
  assert.equal(a.scanned, 150);
  assert.equal(a.stoppedBy, "limit");
  assert.equal(pages.n, 2); // 100 + 50
  pages.n = 0;
  const b = await scanActivity(api, ME, { fromHeight: 900, toHeight: 950, maxTx: 1000, deadline: far, signal });
  assert.equal(b.rows[0]!.height, 950);
  assert.equal(b.rows[b.rows.length - 1]!.height, 900);
  assert.equal(b.scanned, 51);
  assert.equal(b.complete, true);
  const c = await scanActivity(api, ME, { fromHeight: null, toHeight: null, maxTx: 1000, deadline: far, signal });
  assert.equal(c.scanned, 250);
  assert.equal(c.stoppedBy, "end");
  assert.equal(c.complete, true);
  // Miner fee address is never a counterparty.
  assert.ok(c.rows.every((r) => !r.from.includes(MINER) && !r.to.includes(MINER)));
});

test("scanActivity keeps what it read when the API fails mid-scan", async () => {
  let n = 0;
  const base = cardRoute({ [ME]: history() }, { n: 0 });
  const { api } = server((url) => (url.pathname.startsWith("/v1/addresses/") && ++n >= 2 ? { status: 500, body: { error: "down" } } : base(url)));
  const r = await scanActivity(api, ME, { fromHeight: null, toHeight: null, maxTx: 1000, deadline: Date.now() + 60_000, signal: new AbortController().signal });
  assert.equal(r.scanned, 100);
  assert.equal(r.stoppedBy, "error");
  assert.equal(r.complete, false);
  assert.ok(r.resume);
});

const row = (id: string, kind: string, nano: bigint, from: string[], to: string[], ts = 5): ActRow => ({ id, height: 1, ts, confirmations: 1, kind, nano, tokens: [], from, to, meaning: null, fee: null, ergUsd: null });

test("aggregate: senders on received, receivers on sent, nothing from intra", () => {
  const m = aggregate([row("1", "received", 10n, [ALICE], [ME]), row("2", "sent", -4n, [ME], [CAROL]), row("3", "received", 3n, [ALICE, BOB], [ME]), row("4", "intra", -1n, [ME], [ME])]);
  assert.equal(m.get(ALICE)!.txsIn, 2);
  assert.equal(m.get(ALICE)!.ergIn, 13n);
  assert.equal(m.get(CAROL)!.txsOut, 1);
  assert.equal(m.get(CAROL)!.ergOut, 4n);
  assert.equal(m.get(BOB)!.txs, 1);
});

test("directLink counts each transfer once from both histories, by direction", () => {
  // ME paid BOB in tx p (seen from both sides), BOB paid ME in q (only BOB read it), r is ME's only.
  const mine = [row("p", "sent", -5n, [ME], [BOB], 10), row("r", "sent", -1n, [ME], [BOB], 30)];
  const bobs = [row("p", "received", 5n, [ME], [BOB], 10), row("q", "sent", -2n, [BOB], [ME], 20)];
  assert.deepEqual(directLink(ME, mine, BOB, bobs), { txs: 3, aSentToB: 2, bSentToA: 1, first: isoTime(10), last: isoTime(30) });
  assert.equal(directLink(ME, mine, CAROL, []), null);
});

test("address_counterparties: profile of the newest transactions with names, recurring and nextCall", async () => {
  const { s } = server(cardRoute({ [ME]: history() }, { n: 0 }));
  const r = (await call(s, "address_counterparties", { address: ME, max_transactions: 100 })).json;
  const scanned = r.scanned as Obj;
  assert.equal(scanned.transactions, 100);
  assert.equal(scanned.complete, false);
  const sum = r.summary as Obj;
  assert.equal(sum.received, 40);
  assert.equal(sum.sent, 40);
  assert.equal(sum.self, 20);
  assert.equal(sum.ergReceived, "40020");
  const senders = r.senders as Obj[];
  assert.equal(senders[0]!.address, ALICE);
  assert.equal(senders[0]!.name, "Alice exchange");
  assert.equal(senders[0]!.owner, "AliceEx");
  assert.equal(senders[0]!.txs, 20);
  assert.equal(senders[0]!.erg, "40000");
  const receivers = r.receivers as Obj[];
  assert.equal(receivers[0]!.address, CAROL);
  assert.equal(receivers[0]!.erg, "10000");
  const contract = receivers.find((x) => x.addressCut === true)!;
  assert.ok(String(contract.address).includes("…"));
  assert.equal(contract.kind, "contract");
  assert.ok(![...senders, ...receivers].some((x) => x.address === ME));
  const recurring = (r.recurring as Obj[]).map((x) => x.address);
  assert.deepEqual(recurring.sort(), [ALICE, BOB, CAROL, CONTRACT].map((a) => (a.length > 120 ? `${a.slice(0, 24)}…${a.slice(-8)}` : a)).sort());
  const next = r.nextCall as { arguments: Obj };
  assert.equal(next.arguments.to_height, 900); // oldest read 901
  const end = (await call(s, "address_counterparties", { address: ME, max_transactions: 1000 })).json;
  assert.equal((end.scanned as Obj).complete, true);
  assert.equal(end.nextCall, undefined);
});

test("common_counterparties: direct links, shared counterparties and list matches", async () => {
  const other: FakeTx[] = [
    { id: pad("e", 64), height: 990, kind: "received", erg: "5000000000", from: [ALICE], to: [BOB] },
    { id: pad("d", 64), height: 980, kind: "sent", erg: "-7000000000", from: [BOB], to: [ME] },
  ];
  const { s } = server(cardRoute({ [ME]: history(), [BOB]: other }, { n: 0 }));
  const r = (await call(s, "common_counterparties", { addresses: `${ME}, ${BOB}`, match: `${ALICE} ${CAROL}` })).json;
  const direct = r.direct as Obj[];
  assert.equal(direct.length, 1);
  // ME received from BOB in 40 of its 200 newest rows; BOB's own history adds one more transfer to ME.
  assert.equal(direct[0]!.txs, 41);
  assert.equal(direct[0]!.bSentToA, 41);
  assert.equal(direct[0]!.aSentToB, undefined);
  const shared = (r.shared as Obj[]).map((x) => x.address);
  assert.deepEqual(shared, [ALICE]);
  // Carol is a counterparty of one of them only: still a match, with one address.
  const match = r.match as { found: number; matches: Obj[] };
  assert.equal(match.found, 2);
  assert.equal((match.matches.find((x) => x.address === ALICE)!.with as Obj[]).length, 2);
  assert.equal((match.matches.find((x) => x.address === CAROL)!.with as Obj[]).length, 1);
  const bad = await call(s, "common_counterparties", { addresses: ME });
  assert.equal(bad.isError, true);
  const notAddress = await call(s, "common_counterparties", { addresses: `${ME}, hello` });
  assert.equal(notAddress.isError, true);
});

test("address_transactions filters: direction, min_erg, counterparty, token_id; nextCall goes on", async () => {
  const pages = { n: 0 };
  const { s } = server(cardRoute({ [ME]: history() }, pages));
  const big = (await call(s, "address_transactions", { address: ME, direction: "in", min_erg: 1000, limit: 3 })).json;
  const txs = big.transactions as Obj[];
  assert.equal(txs.length, 3);
  for (const t of txs) assert.equal((t.change as Obj).erg, "+2000");
  assert.deepEqual(big.filter, { direction: "in", min_erg: 1000 });
  assert.equal((big.scanned as Obj).transactions, 11); // stops once 3 are found
  const next = big.nextCall as { arguments: Obj };
  assert.equal(next.arguments.direction, "in");
  assert.ok(String(next.arguments.cursor).includes(":"));
  const more = (await call(s, "address_transactions", next.arguments)).json;
  assert.ok(((more.transactions as Obj[])[0]!.height as number) < (txs[2]!.height as number));

  const carol = (await call(s, "address_transactions", { address: ME, counterparty: CAROL, limit: 50 })).json;
  assert.equal((carol.transactions as Obj[]).length, 50);
  assert.ok((carol.transactions as Obj[]).every((t) => (t.to as string[]).includes(CAROL)));

  const tok = (await call(s, "address_transactions", { address: ME, token_id: TOKEN.toUpperCase(), limit: 2 })).json;
  const t0 = (tok.transactions as Obj[])[0]!;
  assert.deepEqual((t0.change as { tokens: Obj[] }).tokens[0], { tokenId: TOKEN, name: "TOK", amount: "-2.5" });

  const none = (await call(s, "address_transactions", { address: ME, direction: "in", min_erg: 5000 })).json;
  assert.equal((none.transactions as Obj[]).length, 0);
  assert.match(String(none.message), /among the transactions read|No transaction/);
  const window = (await call(s, "address_transactions", { address: ME, direction: "out", from_height: 990, to_height: 995 })).json;
  assert.ok((window.transactions as Obj[]).every((t) => (t.height as number) >= 990 && (t.height as number) <= 995));
  assert.equal((window.scanned as Obj).complete, true);
});

test("address_transactions without a filter still reads the transactions list", async () => {
  const seen: string[] = [];
  const { s } = server((url) => (url.pathname.endsWith("/transactions") ? { body: { items: [], total: 0 } } : { status: 404, body: {} }), seen);
  await call(s, "address_transactions", { address: ME });
  assert.ok(seen.some((u) => u.includes(`/v1/addresses/${ME}/transactions`)));
});
