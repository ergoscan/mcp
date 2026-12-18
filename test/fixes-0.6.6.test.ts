// 0.6.6 (18 Dec 2026): network_status says how soon a fee confirms; ChatGPT listing needs (the cards' own
// domain and link targets, the domain-check token at /.well-known/openai-apps-challenge).

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Api, type FetchLike } from "../src/api.js";
import { CARD_URIS, SKYBRIDGE_URIS } from "../src/card.js";
import { CHALLENGE_PATH, challengeToken, serveHttp } from "../src/http.js";
import { McpServer } from "../src/server.js";
import { feeEstimate } from "../src/tools/chain.js";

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
  return new McpServer({ api, log: () => {} });
}

async function call(s: McpServer, name: string, args: unknown) {
  const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  return { isError: r.result.isError === true, json: JSON.parse(r.result.content[0]!.text) as Record<string, unknown> };
}

function get(port: number, path: string, host: string): Promise<{ status: number; type: string; text: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: "127.0.0.1", port, method: "GET", path, headers: { host } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), text: data }));
    });
    r.on("error", reject);
    r.end();
  });
}

// The mempool of 18 Dec 2026 11:4x UTC, in the API's 12 buckets (only the filled ones matter here).
const BUCKETS = [
  { feeRate: 235, count: 3, size: 52044 },
  { feeRate: 705, count: 3, size: 7228 },
  { feeRate: 2116, count: 1, size: 680 },
  { feeRate: 5409, count: 1, size: 1063 },
];
const BASE = { buckets: BUCKETS, mempoolBytes: 61015, mempoolTxs: 8, blockBytes: 1_271_009, nextBlockEtaSec: 80, averageBlockTimeSec: 120 };

test("fee estimate: below the nodes' 0.001 ERG floor says so and gives no blocks", () => {
  const r = feeEstimate({ ...BASE, feeNano: 500_000, txBytes: null });
  assert.equal(r.belowNodeMinimum, true);
  assert.equal(r.minimumFeeErg, 0.001);
  assert.equal(r.blocksToWait, undefined);
  assert.match(String(r.meaning), /below 0\.001 ERG/);
});

test("fee estimate: without a size the whole mempool counts as ahead; it fits one block", () => {
  const r = feeEstimate({ ...BASE, feeNano: 1_100_000, txBytes: null });
  assert.equal(r.feeErg, 0.0011);
  assert.equal(r.mempoolBytesAhead, 61015);
  assert.equal(r.mempoolTransactionsAhead, 8);
  assert.equal(r.aheadIsUpperBound, true);
  assert.equal(r.blocksToWait, 1);
  assert.equal(r.etaSec, 80);
  assert.match(String(r.meaning), /next block, in about 80 s/);
});

test("fee estimate: with a size only the buckets paying more per byte are ahead", () => {
  // 0.0011 ERG over 500 bytes = 2,200 n/B: the 2,116 bucket (upper edge above it) and 5,409 are ahead.
  const r = feeEstimate({ ...BASE, feeNano: 1_100_000, txBytes: 500 });
  assert.equal(r.feeRateNanoErgPerByte, 2200);
  assert.equal(r.mempoolBytesAhead, 680 + 1063);
  assert.equal(r.mempoolTransactionsAhead, 2);
  assert.equal(r.aheadIsUpperBound, undefined);
  assert.equal(r.blocksToWait, 1);
});

test("fee estimate: a mempool bigger than blocks waits blocks, and time follows the block time", () => {
  const r = feeEstimate({ ...BASE, feeNano: 1_000_000, txBytes: null, mempoolBytes: 3_000_000, mempoolTxs: 900 });
  assert.equal(r.blocksToWait, 3);
  assert.equal(r.etaSec, 80 + 2 * 120);
  assert.match(String(r.meaning), /about 3 blocks, roughly 5 min/);
});

test("fee estimate: a block past the average interval is 'due any moment', not 'in 0 s'", () => {
  const r = feeEstimate({ ...BASE, feeNano: 1_100_000, txBytes: null, nextBlockEtaSec: 0 });
  assert.equal(r.etaSec, 0);
  assert.match(String(r.meaning), /next block \(due any moment, blocks come about every 2 min on average\)/);
  assert.doesNotMatch(String(r.meaning), /in about 0 s/);
});

test("network_status with fee_erg reads the block size and adds feeEstimate; without it nothing changes", async () => {
  const route: Route = (u) => {
    if (u.pathname === "/v1/stats") return { body: { live: { height: 1940900, avgBlockMs: 120_000 } } };
    if (u.pathname === "/v1/fees/histogram") return { body: { buckets: BUCKETS, recommend: { economy: 100, normal: 139, turbo: 2212 }, eta: { nextEtaSec: 80 } } };
    if (u.pathname === "/v1/mempool") return { body: { count: 8, totalSize: 61015, totalFees: 13500000 } };
    if (u.pathname === "/v1/networkState") return { body: { params: { maxBlockSize: 1_271_009 } } };
    return { body: {} };
  };
  const seen: string[] = [];
  const r = await call(server(route, seen), "network_status", { fee_erg: 0.0011 });
  assert.equal(r.isError, false);
  assert.ok(seen.some((u) => new URL(u).pathname === "/v1/networkState"));
  const est = r.json.feeEstimate as Record<string, unknown>;
  assert.equal(est.blocksToWait, 1);
  assert.equal(est.blockCapacityBytes, 1_271_009);
  assert.equal(est.etaSec, 80);

  const plainSeen: string[] = [];
  const plain = await call(server(route, plainSeen), "network_status", {});
  assert.equal(plain.json.feeEstimate, undefined);
  assert.ok(!plainSeen.some((u) => new URL(u).pathname === "/v1/networkState"));

  const bad = await call(server(route), "network_status", { tx_bytes: 500 });
  assert.equal(bad.isError, true);
  const neg = await call(server(route), "network_status", { fee_erg: -1 });
  assert.equal(neg.isError, true);
});

test("cards carry ChatGPT's domain and link targets in openai/* keys only (ui.domain stays unset)", async () => {
  const s = server(() => ({ body: {} }));
  const uris = [...Object.values(CARD_URIS), ...Object.values(SKYBRIDGE_URIS)];
  assert.equal(uris.length, 6);
  for (const uri of uris) {
    const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } })) as { result: { contents: { _meta: Record<string, unknown> }[] } };
    const m = r.result.contents[0]!._meta;
    assert.equal(m["openai/widgetDomain"], "https://ergoscan.me", uri);
    assert.deepEqual(m["openai/widgetCSP"], { connect_domains: [], resource_domains: [], redirect_domains: ["https://ergoscan.me"] });
    assert.equal((m.ui as Record<string, unknown>).domain, undefined);
    assert.deepEqual((m.ui as Record<string, unknown>).csp, { connectDomains: [], resourceDomains: [] });
  }
});

test("the domain-check token: served from the file as plain text, 404 without one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-challenge-"));
  const file = join(dir, "token.txt");
  try {
    assert.equal(await challengeToken(file), null);
    await writeFile(file, "  abc123-XYZ_token \n");
    assert.equal(await challengeToken(file), "abc123-XYZ_token");
    await writeFile(file, "two words");
    assert.equal(await challengeToken(file), null);
    await writeFile(file, "abc123-XYZ_token\n");

    const http = await serveHttp({ port: 0, minIntervalMs: 0, log: () => {}, fetch: fakeFetch(() => ({ body: {} })), openaiChallengeFile: file });
    const { port } = http.address() as AddressInfo;
    const none = await serveHttp({ port: 0, minIntervalMs: 0, log: () => {}, fetch: fakeFetch(() => ({ body: {} })) });
    const nonePort = (none.address() as AddressInfo).port;
    try {
      const ok = await get(port, CHALLENGE_PATH, "mcp.ergoscan.me");
      assert.equal(ok.status, 200);
      assert.match(ok.type, /^text\/plain/);
      assert.equal(ok.text, "abc123-XYZ_token");
      assert.equal((await get(nonePort, CHALLENGE_PATH, "mcp.ergoscan.me")).status, 404);
      assert.equal((await get(port, CHALLENGE_PATH, "evil.example")).status, 403);
    } finally {
      await new Promise((r) => http.close(r));
      await new Promise((r) => none.close(r));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
