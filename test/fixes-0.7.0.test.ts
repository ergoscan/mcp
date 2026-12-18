// 0.7.0 (18 Dec 2026): what a long investigation of Rosen bridge watcher boxes through this server was
// missing — a transaction box by box (get_transaction), the history of one contract box (trace_box), a
// register filter in find_boxes, a height/time window in address_transactions, and api_call answers that
// drop decompiled scripts and stay valid JSON when cut.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Api, FEE_TREE, type FetchLike } from "../src/api.js";
import { McpServer } from "../src/server.js";
import { boxChanges, pickNext } from "../src/tools/boxes.js";
import { boxMatches, fitJson, withoutScripts } from "../src/tools/extra.js";
import { TOOLS } from "../src/tools/index.js";

type Route = (url: URL) => { status?: number; body: unknown };
type Obj = Record<string, unknown>;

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
  return new McpServer({ api, log: () => {} });
}

async function call(s: McpServer, name: string, args: unknown) {
  const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  return { isError: r.result.isError === true, json: JSON.parse(r.result.content[0]!.text) as Obj };
}

const hex = (c: string, n = 64) => c.repeat(n).slice(0, n);
const WALLET_TREE = `0008cd02${hex("a")}`;
const WALLET = `9f${hex("W", 49)}`;
const CONTRACT_TREE = `1004${hex("c", 400)}`;
const CONTRACT = `2E${hex("x", 698)}`; // a long P2S address, as contracts have
const OTHER_TREE = `1005${hex("d", 300)}`;
const OTHER = `NY${hex("y", 498)}`;
const FEE_ADDRESS = `2iHkR7${hex("f", 144)}`;
const TOKEN = hex("1");
const NFT = hex("2");
const TX = hex("7");

const reg = (type: string, value: string) => ({ serializedValue: `0e20${value}`, sigmaType: type, renderedValue: value });

function box(id: string, o: Partial<Obj> = {}): Obj {
  return {
    boxId: id,
    transactionId: TX,
    value: "1000000000",
    creationHeight: 100,
    ergoTree: CONTRACT_TREE,
    address: CONTRACT,
    assets: [],
    additionalRegisters: {},
    ergoTreeScript: "{ sigmaProp(HEIGHT > 100) }".repeat(50),
    ergoTreeConstants: "0: SInt = 100",
    ...o,
  };
}

// ── get_transaction ──

function sampleTx(): Obj {
  return {
    id: TX,
    inclusionHeight: 1940936,
    numConfirmations: 3,
    timestamp: 1797602360899,
    size: 2326,
    meaning: { action: "service", protocol: "rosen", conf: "exact", actor: WALLET, gave: [], got: [] },
    inputs: [
      box(hex("a"), { outputTransactionId: hex("3"), assets: [{ tokenId: TOKEN, amount: "3000", name: "RWT", decimals: 3 }], additionalRegisters: { R4: reg("Coll[SByte]", hex("e")), R5: reg("Coll[Coll[SByte]]", `[${"ab".repeat(400)}]`) } }),
      box(hex("b"), { outputTransactionId: hex("4") }),
      box(hex("c"), { outputTransactionId: hex("5"), ergoTree: WALLET_TREE, address: WALLET, value: "5000000" }),
    ],
    dataInputs: [box(hex("d"), { ergoTree: OTHER_TREE, address: OTHER, outputTransactionId: hex("6") })],
    outputs: [
      box(hex("e"), { ergoTree: OTHER_TREE, address: OTHER, spentTransactionId: hex("8"), additionalRegisters: { R4: reg("Coll[SByte]", hex("f")) } }),
      box(hex("f"), { ergoTree: FEE_TREE, address: FEE_ADDRESS, value: "2000000" }),
    ],
  };
}

function txRoute(url: URL) {
  if (url.pathname === `/v1/transactions/${TX}`) return { body: sampleTx() };
  if (url.pathname === `/v1/transactions/${TX}/names`) return { body: { names: { [CONTRACT]: { name: "Rosen Commitment", category: "bridge", current: true }, [FEE_ADDRESS]: { name: "Miner fee", category: "protocol" } } } };
  return { status: 404, body: { error: "not_found" } };
}

test("get_transaction: every box in order, addresses written once by key, registers typed, created and spent by", async () => {
  const { isError, json } = await call(server(txRoute), "get_transaction", { tx_id: `https://ergoscan.me/tx/${TX}` });
  assert.equal(isError, false);
  assert.equal(json.status, "confirmed");
  assert.deepEqual(json.counts, { inputs: 3, dataInputs: 1, outputs: 2 });
  const addresses = json.addresses as Obj[];
  assert.deepEqual(
    addresses.map((a) => [a.key, a.kind, a.name ?? null, a.boxes]),
    [
      ["A1", "contract", "Rosen Commitment", 2],
      ["A2", "wallet", null, 1],
      ["A3", "contract", null, 2],
      ["A4", "miner fee", "Miner fee", 1],
    ],
  );
  // A long contract address is written once and carries no link (the link would repeat it); a wallet keeps its link.
  assert.equal(addresses[0]!.address, CONTRACT);
  assert.equal(addresses[0]!.link, undefined);
  assert.match(String(addresses[1]!.link), /\/address\/9f/);
  const boxes = json.boxes as Obj[];
  assert.deepEqual(
    boxes.map((b) => [b.side, b.index, b.owner]),
    [
      ["input", 0, "A1"],
      ["input", 1, "A1"],
      ["input", 2, "A2"],
      ["data input", 0, "A3"],
      ["output", 0, "A3"],
      ["output", 1, "A4"],
    ],
  );
  const first = boxes[0]!;
  assert.equal(first.createdBy, hex("3"));
  assert.deepEqual(first.tokens, [{ tokenId: TOKEN, name: "RWT", amount: "3" }]);
  const regs = first.registers as Record<string, Obj>;
  assert.deepEqual(regs.R4, { type: "Coll[SByte]", value: hex("e") });
  assert.match(String(regs.R5!.value), /more characters\)$/);
  assert.equal(boxes[4]!.spentBy, hex("8"));
  assert.equal(boxes[5]!.unspent, true);
  // No scripts unless asked, and nowhere near the size of the API answer.
  const text = JSON.stringify(json);
  assert.equal(text.includes("sigmaProp"), false);
  assert.ok(text.length < JSON.stringify(sampleTx()).length / 2);
  assert.equal(json.nextCall, undefined);
});

test("get_transaction: scripts once per contract on request, raw register hex, one side, pages", async () => {
  const s = server(txRoute);
  const withScripts = (await call(s, "get_transaction", { tx_id: TX, include_scripts: true, raw_registers: true })).json;
  const addresses = withScripts.addresses as Obj[];
  assert.ok(String(addresses[0]!.script).startsWith("{ sigmaProp"));
  assert.equal(addresses[1]!.script, undefined); // a wallet has no script
  assert.equal(addresses[3]!.script, undefined); // nor the miner fee
  const regs = (withScripts.boxes as Obj[])[0]!.registers as Record<string, Obj>;
  assert.equal(regs.R4!.hex, `0e20${hex("e")}`);

  const outputs = (await call(s, "get_transaction", { tx_id: TX, side: "outputs" })).json;
  assert.deepEqual((outputs.boxes as Obj[]).map((b) => b.side), ["output", "output"]);

  const page1 = (await call(s, "get_transaction", { tx_id: TX, limit: 2 })).json;
  assert.equal((page1.boxes as Obj[]).length, 2);
  assert.equal(page1.shown, "2 of 6 boxes from 0");
  const next = page1.nextCall as { tool: string; arguments: Obj };
  assert.deepEqual(next, { tool: "get_transaction", arguments: { tx_id: TX, side: "all", limit: 2, offset: 2 } });
  const page2 = (await call(s, "get_transaction", next.arguments)).json;
  assert.deepEqual((page2.boxes as Obj[]).map((b) => [b.side, b.index]), [["input", 2], ["data input", 0]]);

  const missing = (await call(s, "get_transaction", { tx_id: hex("9") })).json;
  assert.equal(missing.found, false);
});

// ── api_call ──

test("api_call: decompiled scripts are left out by default and kept on request", async () => {
  const s = server(txRoute);
  const plain = (await call(s, "api_call", { path: `/v1/transactions/${TX}` })).json;
  const data = plain.data as Obj;
  assert.equal(JSON.stringify(data).includes("ergoTreeScript"), false);
  assert.equal(JSON.stringify(data).includes("ergoTreeConstants"), false);
  assert.equal((data.inputs as Obj[])[0]!.ergoTree, CONTRACT_TREE); // the tree itself stays
  assert.match(String(plain.note), /left out/);
  const full = (await call(s, "api_call", { path: `/v1/transactions/${TX}`, include_scripts: true })).json;
  assert.ok(JSON.stringify(full.data).includes("ergoTreeScript"));
  assert.equal(full.note, undefined);
});

test("api_call: a very long answer stays valid JSON, its longest list cut to whole items, with what was cut", async () => {
  const many = Array.from({ length: 120 }, (_, i) => box(hex(String(i % 10)), { additionalRegisters: { R4: reg("Coll[SByte]", hex("e")) } }));
  const s = server((url) => (url.pathname.startsWith("/v1/transactions/") ? { body: { ...sampleTx(), inputs: many } } : { body: { items: many, total: 120 } }));
  const tx = (await call(s, "api_call", { path: `/v1/transactions/${TX}` })).json;
  assert.equal(tx.truncated, true);
  assert.equal(tx.partial, undefined);
  const kept = ((tx.data as Obj).inputs as Obj[]).length;
  assert.ok(kept > 0 && kept < 120);
  assert.deepEqual(tx.cut, { inputs: `${kept} of 120` });
  assert.equal(((tx.data as Obj).outputs as Obj[]).length, 2); // the short list is whole
  assert.match(String(tx.hint), /get_transaction/);
  assert.ok(JSON.stringify(tx).length < 64_000);

  const list = (await call(s, "api_call", { path: "/v1/boxes/unspent/byTokenId/" + TOKEN, query: "limit=100" })).json;
  assert.match(String((list.cut as Obj).items), /of 120$/);
  assert.match(String(list.hint), /smaller limit/);
});

test("api_call: an answer with no list to shorten falls back to the first characters", async () => {
  const s = server(() => ({ body: { text: "x".repeat(80_000) } }));
  const r = (await call(s, "api_call", { path: "/v1/info" })).json;
  assert.equal(r.truncated, true);
  assert.equal(String(r.partial).length, 60_000);
});

test("withoutScripts and fitJson", () => {
  const dropped = { n: 0 };
  const out = withoutScripts({ a: [{ ergoTreeScript: "s", b: 1, c: { ergoTreeConstants: "k" } }], ergoTreeScript: "t" }, dropped);
  assert.deepEqual(out, { a: [{ b: 1, c: {} }] });
  assert.equal(dropped.n, 3);
  const data = { inputs: Array.from({ length: 50 }, (_, i) => ({ i, pad: "p".repeat(100) })), small: [1, 2] };
  const fit = fitJson(data, 2000)!;
  assert.ok(JSON.stringify(fit.data).length <= 2000);
  assert.deepEqual(Object.keys(fit.cut), ["inputs"]);
  assert.deepEqual((fit.data as typeof data).small, [1, 2]);
  assert.equal(fitJson({ s: "x".repeat(5000) }, 100), null);
});

// ── find_boxes filters ──

const PERMIT = `2Eit${hex("P", 700)}`;
function permitBoxes(n: number, wid = (i: number) => hex(String(i % 7))) {
  return Array.from({ length: n }, (_, i) =>
    box(hex(String.fromCharCode(97 + (i % 6))) .slice(0, 60) + String(i).padStart(4, "0"), {
      address: PERMIT,
      assets: i % 50 === 0 ? [{ tokenId: NFT, amount: "1", name: "WID", decimals: 0 }] : [],
      additionalRegisters: { R4: reg("Coll[SByte]", wid(i)) },
    }),
  );
}

function pagedRoute(all: Obj[], seen: string[] = []) {
  return (url: URL) => {
    seen.push(url.search);
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    const items = all.slice(offset, offset + limit);
    return { body: { items, total: all.length, hasMore: offset + items.length < all.length } };
  };
}

test("find_boxes: register filter scans pages of 100 and returns every match", async () => {
  const all = permitBoxes(230);
  const seen: string[] = [];
  const s = server(pagedRoute(all, seen));
  const want = hex("3");
  const r = (await call(s, "find_boxes", { by: "address", value: PERMIT, register: "R4", register_contains: want.toUpperCase(), limit: 50 })).json;
  const expected = all.filter((b) => JSON.stringify(b.additionalRegisters).includes(want)).map((b) => b.boxId);
  assert.deepEqual((r.boxes as Obj[]).map((b) => b.boxId), expected);
  assert.equal(r.scanned, 230);
  assert.equal(r.total, 230);
  assert.equal(r.nextCall, undefined);
  assert.deepEqual(r.filter, { register: "R4", contains: want });
  assert.deepEqual(seen, ["?limit=100&offset=0", "?limit=100&offset=100", "?limit=100&offset=200"]);
});

test("find_boxes: a filtered call stops at limit inside a page and goes on from the next box", async () => {
  const all = permitBoxes(230);
  const s = server(pagedRoute(all));
  const want = hex("3");
  const first = (await call(s, "find_boxes", { by: "address", value: PERMIT, register: "R4", register_contains: want, limit: 1 })).json;
  const i = all.findIndex((b) => JSON.stringify(b.additionalRegisters).includes(want));
  assert.equal((first.boxes as Obj[])[0]!.boxId, all[i]!.boxId);
  assert.equal(first.scanned, i + 1);
  const next = (first.nextCall as { arguments: Obj }).arguments;
  assert.equal(next.offset, i + 1);
  assert.equal(next.register_contains, want);
  const second = (await call(s, "find_boxes", next)).json;
  const j = all.findIndex((b, k) => k > i && JSON.stringify(b.additionalRegisters).includes(want));
  assert.equal((second.boxes as Obj[])[0]!.boxId, all[j]!.boxId);
});

test("find_boxes: token filter, the 500-box scan cap, nothing found, and argument errors", async () => {
  const all = permitBoxes(800, () => hex("0"));
  const s = server(pagedRoute(all));
  const withNft = (await call(s, "find_boxes", { by: "address", value: PERMIT, token: NFT, limit: 50 })).json;
  assert.equal((withNft.boxes as Obj[]).length, 10); // boxes 0, 50, … 450 within the first 500
  assert.equal(withNft.scanned, 500);
  assert.equal(((withNft.nextCall as { arguments: Obj }).arguments).offset, 500);

  const none = (await call(s, "find_boxes", { by: "address", value: PERMIT, register: "R4", register_contains: "beef" })).json;
  assert.equal((none.boxes as Obj[]).length, 0);
  assert.match(String(none.message), /None of the 500 boxes/);
  assert.ok(none.nextCall);

  assert.equal((await call(s, "find_boxes", { by: "address", value: PERMIT, register: "R4" })).isError, true);
  assert.equal((await call(s, "find_boxes", { by: "token", value: NFT, token: NFT })).isError, true);
  // An address given as an ErgoTree is named as such (a model did that in a test run).
  const asTree = await call(s, "find_boxes", { by: "ergo_tree", value: PERMIT, register: "R4", register_contains: "ab" });
  assert.equal(asTree.isError, true);
  assert.match(String(asTree.json.error), /use by: "address"/);
  // Without filters the call is the plain page, as before.
  const plain = (await call(s, "find_boxes", { by: "address", value: PERMIT, limit: 5 })).json;
  assert.equal((plain.boxes as Obj[]).length, 5);
  assert.equal(plain.scanned, undefined);
});

test("boxMatches reads rendered and serialized register values, case ignored", () => {
  const b = box("x", { additionalRegisters: { R4: reg("Coll[SByte]", "abcdef"), R5: "0e03ffeedd" }, assets: [{ tokenId: TOKEN, amount: "1" }] });
  assert.equal(boxMatches(b, "R4", "cdef", undefined), true);
  assert.equal(boxMatches(b, "R4", "0e20ab", undefined), true); // the serialized form
  assert.equal(boxMatches(b, "R5", "eedd", undefined), true); // a plain hex register
  assert.equal(boxMatches(b, "R6", "ab", undefined), false);
  assert.equal(boxMatches(b, undefined, undefined, TOKEN), true);
  assert.equal(boxMatches(b, undefined, undefined, NFT), false);
});

// ── trace_box ──

// A collateral box B0 → (T1) → B1 → (T2) → B2, then T3 spends B2 and creates no box of the contract.
const COLL_TREE = `1006${hex("e", 300)}`;
const COLL = `SiDF${hex("C", 596)}`;
const AWC = hex("5");
function coll(id: string, o: Partial<Obj> = {}): Obj {
  return box(id, { ergoTree: COLL_TREE, address: COLL, value: "800000000000", assets: [{ tokenId: AWC, amount: "1", name: "AWC", decimals: 0 }], additionalRegisters: { R4: reg("Coll[SByte]", hex("9")), R5: { serializedValue: "05", sigmaType: "SLong", renderedValue: "9001001" } }, ...o });
}
const [B0, B1, B2] = [hex("0"), hex("1"), hex("2")];
const [T0, T1, T2, T3] = [hex("a"), hex("b"), hex("c"), hex("d")];

function chainRoute(endSpent = true) {
  const b0 = coll(B0, { transactionId: T0, spentTransactionId: T1 });
  const b1 = coll(B1, { transactionId: T1, spentTransactionId: T2, additionalRegisters: { R4: reg("Coll[SByte]", hex("9")), R5: { renderedValue: "12001001", sigmaType: "SLong" } } });
  const b2 = coll(B2, { transactionId: T2, spentTransactionId: endSpent ? T3 : null, value: "900000000000", additionalRegisters: b1.additionalRegisters });
  // Another box of the same contract in T2 (a different watcher): not the successor.
  const stranger = coll(hex("6"), { transactionId: T2, assets: [{ tokenId: hex("8"), amount: "1" }], additionalRegisters: { R4: reg("Coll[SByte]", hex("4")) } });
  const asInput = (b: Obj, created: string) => ({ ...b, outputTransactionId: created });
  const txs: Record<string, Obj> = {
    [T0]: { id: T0, inclusionHeight: 10, timestamp: 1, inputs: [box(hex("e"), { ergoTree: WALLET_TREE, address: WALLET, outputTransactionId: hex("f") })], outputs: [b0], meaning: { action: "service", protocol: "rosen", conf: "exact" } },
    [T1]: { id: T1, inclusionHeight: 11, timestamp: 2, inputs: [asInput(b0, T0)], outputs: [b1], meaning: { action: "service", protocol: "rosen", conf: "exact" } },
    [T2]: { id: T2, inclusionHeight: 12, timestamp: 3, inputs: [asInput(b1, T1)], outputs: [stranger, b2], meaning: { action: "service", protocol: "rosen", conf: "exact" } },
    [T3]: {
      id: T3,
      inclusionHeight: 13,
      timestamp: 4,
      inputs: [asInput(b2, T2)],
      outputs: [
        box(hex("7"), { ergoTree: WALLET_TREE, address: WALLET, value: "899000000000" }),
        box(hex("8"), { ergoTree: OTHER_TREE, address: OTHER, value: "2000000", assets: [{ tokenId: AWC, amount: "1", name: "AWC" }] }),
        box(hex("9"), { ergoTree: FEE_TREE, address: FEE_ADDRESS, value: "1000000" }),
      ],
      meaning: { action: "service", protocol: "rosen", conf: "exact" },
    },
  };
  const boxes: Record<string, Obj> = { [B0]: b0, [B1]: b1, [B2]: b2 };
  return (url: URL) => {
    const m = /^\/v1\/(boxes|transactions)\/([0-9a-f]{64})(\/names)?$/.exec(url.pathname);
    if (!m) return { status: 404, body: { error: "not_found" } };
    if (m[3]) return { body: { names: { [OTHER]: { name: "Rosen RWT Repo", category: "bridge", current: true } } } };
    const hit = m[1] === "boxes" ? boxes[m[2]!] : txs[m[2]!];
    return hit ? { body: hit } : { status: 404, body: { error: "not_found" } };
  };
}

test("trace_box forward: each spending transaction and the box it made, what changed, then where it ended", async () => {
  const { json } = await call(server(chainRoute()), "trace_box", { box_id: B0 });
  const hops = json.hops as Obj[];
  assert.deepEqual(hops.map((h) => [h.hop, h.txId, h.boxId]), [[1, T1, B1], [2, T2, B2]]);
  assert.deepEqual(hops[0]!.changes, { registers: { R5: { from: "9001001", to: "12001001" } } });
  assert.deepEqual(hops[1]!.changes, { erg: "+100" });
  assert.equal(hops[1]!.otherCandidates, 1); // the other watcher's box in T2
  const end = json.end as Obj;
  assert.equal(end.reason, "ended");
  assert.equal(end.txId, T3);
  const went = end.wentTo as Obj[];
  // The output that got the box's token comes first, then by ERG; the miner fee is left out.
  assert.deepEqual(went.map((w) => [w.address, w.name ?? null, w.kind]), [[OTHER, "Rosen RWT Repo", "contract"], [WALLET, null, "wallet"]]);
  assert.equal(json.nextCall, undefined);
  assert.equal((json.start as Obj).boxId, B0);
});

test("trace_box: unspent end, backward walk, follow a token, max_hops with nextCall, errors", async () => {
  const live = (await call(server(chainRoute(false)), "trace_box", { box_id: B0 })).json;
  assert.equal((live.end as Obj).reason, "unspent");

  const back = (await call(server(chainRoute()), "trace_box", { box_id: B2, direction: "backward" })).json;
  assert.deepEqual((back.hops as Obj[]).map((h) => [h.hop, h.txId, h.boxId]), [[-1, T2, B1], [-2, T1, B0]]);
  assert.deepEqual((back.hops as Obj[])[0]!.changes, { erg: "+100" }); // B1 → B2, in time order
  const began = back.end as Obj;
  assert.equal(began.reason, "began");
  assert.equal(began.txId, T0);
  assert.equal((began.cameFrom as Obj[])[0]!.address, WALLET);

  const byToken = (await call(server(chainRoute()), "trace_box", { box_id: B0, follow: "token", token_id: AWC })).json;
  // Following the token goes one step further than the contract: into the RWT repo in T3.
  assert.deepEqual((byToken.hops as Obj[]).map((h) => h.boxId), [B1, B2, hex("8")]);
  assert.match(String(((byToken.hops as Obj[])[2]!.changes as Obj).owner), /^NY/);

  const short = (await call(server(chainRoute()), "trace_box", { box_id: B0, max_hops: 1 })).json;
  assert.equal((short.hops as Obj[]).length, 1);
  assert.deepEqual((short.nextCall as { arguments: Obj }).arguments, { box_id: B1, direction: "forward", follow: "contract", max_hops: 1 });

  assert.equal((await call(server(chainRoute()), "trace_box", { box_id: B0, follow: "token" })).isError, true);
  assert.equal(((await call(server(chainRoute()), "trace_box", { box_id: B0, follow: "token", token_id: NFT })).json).found, false);
  assert.equal(((await call(server(chainRoute()), "trace_box", { box_id: hex("3") })).json).found, false);
});

test("pickNext prefers shared tokens, then the same R4; boxChanges lists only what changed", () => {
  const from = coll("a");
  const sameR4 = coll("b", { assets: [] });
  const sameToken = coll("c", { additionalRegisters: {} });
  assert.equal(pickNext(from, [sameR4, sameToken])!.boxId, "c");
  assert.equal(pickNext(from, [coll("d", { assets: [], additionalRegisters: {} }), sameR4])!.boxId, "b");
  assert.equal(pickNext(from, []), null);
  assert.equal(boxChanges(from, coll("e")), null);
  assert.deepEqual(boxChanges(from, coll("f", { value: "700000000000", assets: [{ tokenId: AWC, amount: "2", decimals: 0 }] })), {
    erg: "-100",
    tokens: [{ tokenId: AWC, from: "1", to: "2" }],
  });
});

// ── address_transactions window ──

const KUCOIN = "9how9k2dp67jXDnCM6TeRPKtQrToCs5MYL2JoSgyGHLXm1eHxWs";
const GENESIS_MS = 1561978977137;
const tsOf = (h: number) => GENESIS_MS + h * 120_000;

function historyRoute(seen: URL[]) {
  return (url: URL) => {
    seen.push(url);
    if (url.pathname === "/v1/blocks") return { body: { items: [{ height: 1000, timestamp: tsOf(1000) }] } };
    if (url.pathname === "/v1/blocks/byGlobalIndex/stream") {
      const from = Number(url.searchParams.get("minGix")) + 1;
      const limit = Number(url.searchParams.get("limit"));
      return { body: { items: Array.from({ length: limit }, (_, i) => ({ height: from + i, timestamp: tsOf(from + i) })).filter((r) => r.height <= 1000) } };
    }
    return { body: { items: [{ id: hex("1"), inclusionHeight: 600, timestamp: tsOf(600), inputs: [], outputs: [] }], total: 463171, hasMore: true, nextCursor: "600:abc" } };
  };
}

test("address_transactions: a height window goes to the API, hides the whole-history total, pages with nextCall", async () => {
  const seen: URL[] = [];
  const { json } = await call(server(historyRoute(seen)), "address_transactions", { address: KUCOIN, from_height: 500, to_height: 700, limit: 5 });
  const q = seen.at(-1)!.searchParams;
  assert.equal(q.get("fromHeight"), "500");
  assert.equal(q.get("toHeight"), "700");
  assert.equal(json.total, undefined);
  assert.deepEqual(json.window, { fromHeight: 500, toHeight: 700 });
  assert.deepEqual((json.nextCall as { arguments: Obj }).arguments, { address: KUCOIN, limit: 5, cursor: "600:abc", from_height: 500, to_height: 700 });
  // Without a window: as before.
  const plain = (await call(server(historyRoute([])), "address_transactions", { address: KUCOIN })).json;
  assert.equal(plain.total, 463171);
  assert.equal(plain.window, undefined);
  assert.equal(plain.nextCall, undefined);
});

test("address_transactions: a UTC time window becomes block heights; bad, future and mixed arguments", async () => {
  const seen: URL[] = [];
  const s = server(historyRoute(seen));
  const { json } = await call(s, "address_transactions", { address: KUCOIN, from_time: new Date(tsOf(500)).toISOString(), to_time: new Date(tsOf(600) + 5_000).toISOString() });
  assert.deepEqual(json.window, { fromHeight: 500, toHeight: 600 });
  const q = seen.at(-1)!.searchParams;
  assert.equal(q.get("fromHeight"), "500");
  assert.equal(q.get("toHeight"), "600");

  assert.equal((await call(s, "address_transactions", { address: KUCOIN, from_time: "2026-02-30" })).isError, true);
  assert.equal((await call(s, "address_transactions", { address: KUCOIN, from_height: 1, from_time: "2026-01-01" })).isError, true);
  const future = (await call(s, "address_transactions", { address: KUCOIN, from_time: new Date(tsOf(2000)).toISOString() })).json;
  assert.match(String(future.message), /later than the newest block/);
  const empty = (await call(s, "address_transactions", { address: KUCOIN, from_height: 700, to_height: 500 })).json;
  assert.match(String(empty.message), /empty/);
});

test("26 tools; the new ones are read-only and listed with output schemas", async () => {
  assert.equal(TOOLS.length, 26);
  const s = server(() => ({ body: {} }));
  const list = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: Obj[] } };
  for (const name of ["get_transaction", "trace_box"]) {
    const t = list.result.tools.find((x) => x.name === name)!;
    assert.ok(t, name);
    assert.equal((t.annotations as Obj).readOnlyHint, true);
    assert.ok(Object.keys((t.outputSchema as { properties: Obj }).properties).length > 5);
  }
});
