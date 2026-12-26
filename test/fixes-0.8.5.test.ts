/**
 * 0.8.5: `network_status` says the fee for a whole transaction (0.001 ERG, the nodes' floor), never a rate
 * per byte. The API answer below is a live one of 26 Dec 2026: its rates made a 300-byte transaction pay
 * 0.0000117 ERG, which nodes refuse.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Api, type FetchLike } from "../src/api.js";
import { McpServer } from "../src/server.js";
import { NODE_MIN_FEE_NANO, feeEstimate, recommendedFee } from "../src/tools/chain.js";

type Obj = Record<string, unknown>;

async function status(mempool: Obj | null): Promise<Obj> {
  const f: FetchLike = async (url) => {
    const p = new URL(String(url)).pathname;
    const body: unknown =
      p === "/v1/stats" ? { live: { height: 1946442, avgBlockMs: 121_000 } }
      : p === "/v1/fees/histogram" ? { buckets: [], recommend: { economy: 39, normal: 39, turbo: 1883 }, eta: { nextEtaSec: 60 } }
      : p === "/v1/mempool" ? mempool
      : {};
    return new Response(JSON.stringify(body ?? { error: "x" }), { status: body ? 200 : 503, headers: { "content-type": "application/json" } });
  };
  const s = new McpServer({ api: new Api({ fetch: f, minIntervalMs: 0, sleep: async () => {} }), log: () => {} });
  const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "network_status", arguments: {} } })) as { result: { isError?: boolean; structuredContent: Obj } };
  assert.ok(!r.result.isError);
  return r.result.structuredContent;
}

test("network_status: 0.001 ERG for the transaction, no rate per byte", async () => {
  const r = await status({ count: 9, totalSize: 4300, totalFees: "9900000" });
  assert.equal(r.recommendedFeeNanoErgPerByte, undefined);
  const fee = r.recommendedFee as Obj;
  assert.equal(fee.erg, 0.001);
  assert.equal(fee.nanoErg, NODE_MIN_FEE_NANO);
  assert.match(String(fee.note), /0\.001 ERG per transaction, whatever its size/);
  assert.match(String(fee.note), /fits in one block/);
  assert.doesNotMatch(JSON.stringify(r), /per byte|1883/);
});

test("network_status: the mempool did not answer: the floor is still said, the queue is not", async () => {
  const fee = (await status(null)).recommendedFee as Obj;
  assert.equal(fee.erg, 0.001);
  assert.doesNotMatch(String(fee.note), /waiting/);
});

test("recommended fee: more than a block waiting says that it can take longer", () => {
  assert.match(String(recommendedFee(3_000_000).note), /More than one block of transactions is waiting now \(3000000 bytes/);
  assert.match(String(recommendedFee(0).note), /fits in one block/);
});

test("the advised fee is never one that feeEstimate calls too low", () => {
  const r = feeEstimate({ feeNano: recommendedFee(4300).nanoErg as number, txBytes: 300, buckets: [], mempoolBytes: 4300, mempoolTxs: 9, blockBytes: null, nextBlockEtaSec: 60, averageBlockTimeSec: 121 });
  assert.equal(r.belowNodeMinimum, undefined);
  assert.equal(r.blocksToWait, 1);
});
