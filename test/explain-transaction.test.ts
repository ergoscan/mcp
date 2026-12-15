// Offline tests on real /v1/transactions/{id} responses saved in test/fixtures-explain (no network).
// Ported from skills/ergoscan-transaction/tests/test_explain_tx.py; expected lines come from that script.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import { Api, ApiError } from "../src/api.js";
import type { FetchLike } from "../src/api.js";
import { TokenBook, explainSaved, explainTransaction, meaningLine } from "../src/tools/explain-transaction.js";

type Obj = Record<string, any>;

const DIR = new URL("../../test/fixtures-explain/", import.meta.url);
const FIXTURES = readdirSync(DIR).filter((n) => /^tx-.*\.json$/.test(n)).sort();

function load(name: string): Obj {
  return JSON.parse(readFileSync(new URL(name, DIR), "utf8"));
}

async function offline(tx: unknown): Promise<Obj> {
  return explainSaved(tx, null);
}

/** An Api whose fetch answers from a path → body table (404 for anything else) and logs every URL. */
function fakeApi(routes: Record<string, unknown>): { api: Api; log: string[] } {
  const log: string[] = [];
  const fetch: FetchLike = async (url) => {
    log.push(url);
    const path = url.replace("https://api.ergoscan.me", "");
    const found = Object.hasOwn(routes, path);
    const status = found ? 200 : 404;
    const body = JSON.stringify(found ? routes[path] : { error: "not_found" });
    return { status, ok: found, headers: { get: () => null }, text: async () => body };
  };
  return { api: new Api({ fetch, minIntervalMs: 0, sleep: async () => {} }), log };
}

test("every fixture balances: ERG changes plus the fee sum to zero, tokens to minted minus burned", async () => {
  assert.ok(FIXTURES.length >= 5);
  for (const name of FIXTURES) {
    const r = await offline(load(name));
    let total = BigInt(r.fee.nanoErg);
    for (const row of r.flows) total += BigInt(row.ergNano);
    assert.equal(total, 0n, name);
    const perToken = new Map<string, bigint>();
    const add = (id: string, n: bigint) => perToken.set(id, (perToken.get(id) ?? 0n) + n);
    for (const row of r.flows) for (const t of row.tokens) add(t.tokenId, BigInt(t.amount));
    for (const m of r.minted) add(m.tokenId, -BigInt(m.amount));
    for (const b of r.burned) add(b.tokenId, BigInt(b.amount));
    assert.ok([...perToken.values()].every((v) => v === 0n), name);
  }
});

test("status, links, time and call count of every fixture", async () => {
  for (const name of FIXTURES) {
    const tx = load(name);
    const r = await offline(tx);
    assert.equal(r.status, "confirmed", name);
    assert.equal(r.links.tx, `https://ergoscan.me/tx/${tx.id}`);
    assert.equal(r.links.block, `https://ergoscan.me/block/${tx.inclusionHeight}`);
    assert.equal(r.links.api, `https://api.ergoscan.me/v1/transactions/${tx.id}`);
    assert.match(r.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(r.tokenLookups, 0);
    assert.equal(r.apiCalls, 0);
    assert.deepEqual(Object.keys(r), [
      "id", "status", "height", "blockId", "time", "confirmations", "counts", "fee", "meaning", "inputWallets",
      "flows", "minted", "burned", "priceThen", "links", "tokenLookups", "notes", "apiCalls",
    ]);
    // Rows go from the biggest ERG loss to the biggest gain.
    const nanos = r.flows.map((row: Obj) => BigInt(row.ergNano));
    assert.deepEqual(nanos, [...nanos].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  }
});

test("send: the sender pays the amount and the fee", async () => {
  const r = await offline(load("tx-send.json"));
  assert.deepEqual(r.fee, { nanoErg: "1100000", erg: "0.0011", usdThen: "0.00" });
  const sender = r.flows[0];
  const receiver = r.flows[r.flows.length - 1];
  assert.equal(BigInt(sender.ergNano), -(BigInt(receiver.ergNano) + 1100000n));
  assert.equal(r.meaning.action, "send");
  assert.equal(r.meaning.confidence, "flow");
  assert.equal(r.meaning.confidenceText, "from the money flow: no known contract, the label follows who paid whom");
  assert.equal(r.meaning.line, "Transfer by 9iKfA5…ih1c to KuCoin: gave 0.960197523 ERG");
  assert.equal(r.meaning.feePayer, "actor");
  assert.deepEqual(r.notes, []);
});

test("swap: the meaning line uses token decimals, the trader row is exact", async () => {
  const r = await offline(load("tx-swap.json"));
  assert.equal(r.meaning.line, "Swap (ergodex) by 9ginYt…bgiv: gave 0.52 SigUSD; got 3.244312508 ERG");
  assert.deepEqual(r.meaning.gave, [
    { tokenId: "03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04", name: "SigUSD", decimals: 2, amount: "52", display: "0.52" },
  ]);
  assert.deepEqual(r.meaning.got, [{ tokenId: null, name: "ERG", decimals: 9, amount: "3244312508", display: "3.244312508" }]);
  assert.deepEqual(r.meaning.venues, ["ErgoDex"]);
  const trader = r.flows.find((row: Obj) => row.address.startsWith("9ginYt"));
  const sig = trader.tokens.find((t: Obj) => t.name === "SigUSD");
  assert.equal(sig.amount, "-52");
  assert.equal(sig.display, "-0.52");
  assert.equal(trader.isWallet, true);
  assert.equal(trader.usdThen, "0.54");
  assert.equal(r.flows[0].isWallet, false);
  assert.equal(r.flows[0].usdThen, "-0.54");
});

test("mint: the minted token is the first input box; offline its name stays unknown", async () => {
  const tx = load("tx-service-mint.json");
  const r = await offline(tx);
  assert.deepEqual(r.minted.map((m: Obj) => m.tokenId), [tx.inputs[0].boxId]);
  assert.equal(r.minted[0].amount, "1");
  assert.equal(r.minted[0].name, null);
  assert.equal(r.minted[0].display, "1");
  assert.equal(r.meaning.line, "Protocol upkeep (lithos), Lithos collateral. Also: NFT minted");
  assert.equal(r.meaning.stepLabel, "Lithos collateral");
  assert.deepEqual(r.meaning.secondary, ["nft-mint"]);
  assert.equal(r.tokenLookups, 0);
  assert.ok(r.notes.some((n: string) => n.startsWith("1 token(s) without a known name")));
});

test("mint online: one token card names it, and the call is counted", async () => {
  const tx = load("tx-service-mint.json");
  const id = tx.inputs[0].boxId;
  const { api, log } = fakeApi({ [`/v1/tokens/${id}?market=0`]: { id, name: "Collateral NFT", decimals: 0 } });
  const r: Obj = await explainSaved(tx, api);
  assert.deepEqual(log, [`https://api.ergoscan.me/v1/tokens/${id}?market=0`]);
  assert.equal(r.minted[0].name, "Collateral NFT");
  assert.equal(r.tokenLookups, 1);
  assert.equal(r.apiCalls, 1);
  assert.ok(!r.notes.some((n: string) => n.includes("without a known name")));
  // lookups: false keeps it offline even with an api.
  const off = await explainSaved(tx, api, { lookups: false });
  assert.equal(off.tokenLookups, 0);
  assert.equal(log.length, 1);
});

test("a failed token lookup leaves the token in raw units with a note", async () => {
  const { api } = fakeApi({});
  const r: Obj = await explainSaved(load("tx-service-mint.json"), api);
  assert.equal(r.tokenLookups, 1);
  assert.equal(r.minted[0].name, null);
  assert.ok(r.notes.some((n: string) => n.startsWith("1 token(s) without a known name")));
});

test("token lookups stop at 10", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => i.toString(16).padStart(64, "a"));
  const tx = {
    id: "f".repeat(64),
    inclusionHeight: 1,
    timestamp: 1700000000000,
    inputs: [{ boxId: "b".repeat(64), address: "9in", ergoTree: "0008cd" + "02" + "ab".repeat(32), value: "1000", assets: ids.map((tokenId) => ({ tokenId, amount: "5" })) }],
    outputs: [{ address: "9out", ergoTree: "0008cd" + "03" + "cd".repeat(32), value: "1000", assets: ids.map((tokenId) => ({ tokenId, amount: "5" })).slice(1) }],
  };
  const { api, log } = fakeApi({});
  const r: Obj = await explainSaved(tx, api);
  assert.equal(r.tokenLookups, 10);
  assert.equal(log.length, 10);
  assert.deepEqual(r.burned, [{ tokenId: ids[0], name: null, decimals: null, amount: "5", display: "5" }]);
  assert.ok(r.notes.some((n: string) => n.startsWith("12 token(s) without a known name")));
});

test("explainTransaction: one call for the transaction, id cleaned, same result as the saved file", async () => {
  const tx = load("tx-swap.json");
  const { api, log } = fakeApi({ [`/v1/transactions/${tx.id}`]: tx });
  const r: Obj = await explainTransaction(api, `  ${tx.id.toUpperCase()} \n`);
  assert.deepEqual(log, [`https://api.ergoscan.me/v1/transactions/${tx.id}`]);
  assert.equal(r.apiCalls, 1);
  const saved = await offline(tx);
  assert.deepEqual({ ...r, apiCalls: 0 }, saved);
});

test("explainTransaction: a bad id makes no call, an API error is thrown", async () => {
  const { api, log } = fakeApi({});
  await assert.rejects(explainTransaction(api, "abc"), RangeError);
  await assert.rejects(explainTransaction(api, "g".repeat(64)), RangeError);
  assert.equal(log.length, 0);
  await assert.rejects(explainTransaction(api, "0".repeat(64)), (e: unknown) => e instanceof ApiError && e.status === 404);
});

test("payout: the receiver gets LIT, no notes", async () => {
  const r = await offline(load("tx-payout.json"));
  const row = r.flows.find((x: Obj) => x.address.startsWith("9gTjxR"));
  const lit = row.tokens.find((t: Obj) => t.name === "LIT");
  assert.equal(lit.display, "+0.892239376");
  assert.deepEqual(r.notes, []);
  assert.equal(r.meaning.line, "Protocol payout (lithos) to 9gTjxR…ADgk: got 0.010095222 ERG, 0.892239376 LIT");
});

test("without meaning the flows still explain it", async () => {
  const tx = load("tx-swap.json");
  delete tx.meaning;
  const r = await offline(tx);
  assert.equal(r.meaning, null);
  assert.ok(r.notes.some((n: string) => n.startsWith("No plain-words summary")));
  assert.deepEqual(r.inputWallets.map((w: string) => w.slice(0, 6)), ["9ginYt"]);
});

test("pending: status, no time, a note; confirmations pass through", async () => {
  const tx = { ...load("tx-send.json"), inclusionHeight: null, blockId: null, timestamp: null, priceThen: null, numConfirmations: 0 };
  const r = await offline(tx);
  assert.equal(r.status, "pending");
  assert.equal(r.time, null);
  assert.equal(r.height, null);
  assert.equal(r.links.block, null);
  assert.equal(r.confirmations, 0);
  assert.equal(r.fee.usdThen, null);
  assert.ok(r.flows.every((row: Obj) => row.usdThen === null));
  assert.ok(r.notes.some((n: string) => n.startsWith("Pending")));
  assert.ok(r.notes.some((n: string) => n.startsWith("No ERG price")));
  assert.equal((await offline({ ...load("tx-send.json"), numConfirmations: 6 })).confirmations, 6);
});

test("wording: consolidation counts, truncated note, a negative cent is -0.00 as in Python", async () => {
  const r = await offline(load("tx-consolidate.json"));
  assert.equal(r.meaning.line, "Consolidation, 3 boxes into 2 by 9g9Xpg…KovA");
  assert.equal(r.flows[0].usdThen, "-0.00");
  const tx = load("tx-swap.json");
  tx.meaning.truncated = true;
  const t = await offline(tx);
  assert.equal(t.meaning.truncated, true);
  assert.ok(t.notes.some((n: string) => n.includes("too large")));
});

test("wording: a pool payout is by the pool", () => {
  // Live meaning of 46021b01…c77f (14 Dec 2026): 2miners pays its wallet from 195 matured block rewards
  // and the reward locks send 600 ERG to re-emission.
  const meaning = {
    v: 13, action: "miner-payout", protocol: "ergo", sub: "pool",
    actor: "88dhgzEuTXaRQTX5KNdnaWTTX7fEZVEQRn6qP4MJotPuRnS3QpoJxYpSaXoU1y7SHp8ZXMp92TH22DBY",
    actorName: "2miners", count: 1, count2: 195,
    gave: [{ amount: "305694739440" }],
    feePayer: "9hcksqJGwwYP6hwxzs6fAqfu3Qdi7YdHoK9GrUxpYhNDeFCZrPh",
    extra: [{ to: "6KxusedL87PBibr1t1f4ggzAyTAmWEPqSpqXbkdoybNwHVw5Nb7cUESBmQw5XK8TyvbQiueyqkR9XMNaUgpWx3jT54p", asset: { amount: "600000000000" }, role: "reemission" }],
  };
  assert.equal(
    meaningLine(meaning, new TokenBook()),
    "Miner payout by 2miners to 1 miner: gave 305.69473944 ERG, from 195 block rewards; also 600 ERG to re-emission. Fee paid by 9hcksq…ZrPh",
  );
});

test("wording: a miner claim says to; a giver is never to; an executor bot pays", () => {
  const claim = { action: "miner-payout", sub: "claim", actor: "9fClaimMinerAddressXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX", count: 1, count2: 2, got: [{ amount: "6000000000" }] };
  const line = meaningLine(claim) ?? "";
  assert.ok(line.startsWith("Miner payout to 9fClai"), line);
  assert.ok(line.includes("got 6 ERG, from 2 block rewards"), line);
  const giver = { action: "payout", protocol: "lithos", actor: "9fGiverAddressXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX", gave: [{ amount: "1000000000" }] };
  assert.ok((meaningLine(giver) ?? "").includes("(lithos) by 9fGive"));
  assert.ok((meaningLine({ action: "swap", feePayer: null }) ?? "").endsWith(". Fee paid by an executor bot"));
});

test("wording: lists, bridges, unknown tokens and actions", () => {
  const book = new TokenBook();
  assert.equal(
    meaningLine({ action: "multisend", actor: "9abc", count: 3, sub: "nft", each: { token: "ab".repeat(32), amount: "1" } }, book),
    `Multi-send to 3 addresses by 9abc, 1 ${"ab".repeat(3)}…abab (raw units) each`,
  );
  assert.equal(
    meaningLine({ action: "bridge-out", protocol: "rosen", actor: "9abc", chain: "cardano", gave: [{ token: "cd".repeat(32), amount: "150", name: "rsADA", decimals: 6 }] }),
    "Bridge out (rosen) by 9abc (to cardano): gave 0.00015 rsADA",
  );
  assert.equal(meaningLine({ action: "new-thing", secondary: ["burn", "odd"] }), "new-thing. Also: Burn, odd");
  assert.equal(meaningLine({ conf: "guess" }), "Unknown");
  assert.equal(meaningLine(null), null);
  assert.equal(meaningLine({}), null);
  const extras = [1, 2, 3].map((i) => ({ to: `9to${i}`, asset: { amount: "1000000000" } }));
  assert.equal(meaningLine({ action: "send", actor: "9abc", extra: extras }), "Transfer by 9abc; also 1 ERG to 9to1, 1 ERG to 9to2 and 1 more");
});

test("block reward: to the miner, with its re-emission share", async () => {
  const r = await offline(load("tx-block-reward.json"));
  assert.equal(r.meaning.line, "Block reward to 88dhgz…CR9w: got 3 ERG (+6 ERG to re-emission)");
});

test("fee: no fee box is a real zero; a paid fee has no such note; pending without fee may never be mined", async () => {
  const r = await offline(load("tx-block-reward.json"));
  assert.equal(r.fee.nanoErg, "0");
  assert.ok(r.notes.some((n: string) => n.startsWith("No fee: no output pays the miner fee contract")));
  const swap = await offline(load("tx-swap.json"));
  assert.equal(swap.fee.nanoErg, "1100000");
  assert.ok(!swap.notes.some((n: string) => n.startsWith("No fee")));
  const pending = await offline({ ...load("tx-block-reward.json"), inclusionHeight: null, timestamp: null, priceThen: null });
  assert.ok(pending.notes.some((n: string) => n.includes("may never pick it up")));
});

test("explainSaved takes JSON text and refuses a non-object", async () => {
  const text = readFileSync(new URL("tx-send.json", DIR), "utf8");
  assert.deepEqual(await explainSaved(text, null), await offline(load("tx-send.json")));
  await assert.rejects(explainSaved("[1]", null), TypeError);
});
