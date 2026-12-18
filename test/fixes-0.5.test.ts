// 0.5.0 (audit of 16 Dec 2026, round 2): MCP 2026-07-28 next to the session versions, Host/Origin
// guard on loopback, prompts, new tools, never caching "not ready" answers, MCP words in trace_funds.

import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Api, type FetchLike } from "../src/api.js";
import { ResponseCache } from "../src/cache.js";
import { refuseHost, serveHttp } from "../src/http.js";
import { McpServer, SUPPORTED_VERSIONS } from "../src/server.js";
import { traceInMcpWords } from "../src/tools/deep.js";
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

const MODERN = "2026-07-28";
const meta = (extra: Record<string, unknown> = {}) => ({
  _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" } },
  ...extra,
});

test("2026-07-28: discover, stateless lists with resultType and cache hints, errors of the new era", async () => {
  const s = server(() => ({ body: {} }));
  const d = (await s.handle({ jsonrpc: "2.0", id: 1, method: "server/discover", params: meta() })) as { result: Record<string, unknown> };
  assert.deepEqual(d.result.supportedVersions, SUPPORTED_VERSIONS);
  assert.equal((d.result.supportedVersions as string[])[0], MODERN);
  assert.equal(d.result.resultType, "complete");
  assert.equal(d.result.cacheScope, "public");
  assert.ok((d.result.ttlMs as number) > 0);
  assert.equal((d.result._meta as Record<string, { name: string }>)["io.modelcontextprotocol/serverInfo"]?.name, "ergoscan-mcp");
  assert.ok((d.result.capabilities as Record<string, unknown>).tools);

  const l = (await s.handle({ jsonrpc: "2.0", id: 2, method: "tools/list", params: meta() })) as { result: Record<string, unknown> };
  assert.equal(l.result.resultType, "complete");
  assert.equal(l.result.cacheScope, "public");
  assert.ok(Array.isArray(l.result.tools));

  const bad = (await s.handle({ jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } })) as {
    error: { code: number; data: { supported: string[]; requested: string } };
  };
  assert.equal(bad.error.code, -32022);
  assert.equal(bad.error.data.requested, "2099-01-01");
  assert.ok(bad.error.data.supported.includes(MODERN));

  for (const method of ["ping", "initialize", "logging/setLevel"]) {
    const r = (await s.handle({ jsonrpc: "2.0", id: 4, method, params: meta() })) as { error: { code: number } };
    assert.equal(r.error.code, -32601, method);
  }

  // The session era is untouched: no resultType there.
  const old = (await s.handle({ jsonrpc: "2.0", id: 5, method: "tools/list" })) as { result: Record<string, unknown> };
  assert.equal(old.result.resultType, undefined);
  const init = (await s.handle({ jsonrpc: "2.0", id: 6, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } })) as {
    result: { protocolVersion: string; capabilities: Record<string, unknown> };
  };
  assert.equal(init.result.protocolVersion, "2025-11-25");
  assert.ok(init.result.capabilities.prompts);
});

test("prompts: four ready questions that name the tools, with required arguments checked", async () => {
  const s = server(() => ({ body: {} }));
  const l = (await s.handle({ jsonrpc: "2.0", id: 1, method: "prompts/list" })) as { result: { prompts: { name: string }[] } };
  assert.deepEqual(l.result.prompts.map((p) => p.name), ["explain-transaction", "check-address", "follow-the-money", "ergo-today"]);
  const g = (await s.handle({ jsonrpc: "2.0", id: 2, method: "prompts/get", params: { name: "explain-transaction", arguments: { tx: "abc" } } })) as {
    result: { messages: { role: string; content: { text: string } }[] };
  };
  assert.match(g.result.messages[0]!.content.text, /explain_transaction/);
  assert.match(g.result.messages[0]!.content.text, /abc/);
  const missing = (await s.handle({ jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "check-address", arguments: {} } })) as { error: { code: number } };
  assert.equal(missing.error.code, -32602);
  const names = new Set(TOOLS.map((t) => t.name));
  for (const p of l.result.prompts) {
    const r = (await s.handle({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: p.name, arguments: { tx: "x", address: "y" } } })) as {
      result: { messages: { content: { text: string } }[] };
    };
    for (const m of r.result.messages[0]!.content.text.matchAll(/\b([a-z]+_[a-z_]+)\b/g)) assert.ok(names.has(m[1]!), `${p.name} names ${m[1]}`);
  }
});

test("Host/Origin guard: loopback names and the public host pass, rebinding and foreign pages do not", () => {
  const allowed = new Set(["mcp.ergoscan.me"]);
  assert.equal(refuseHost("127.0.0.1:4520", undefined, allowed), null);
  assert.equal(refuseHost("localhost:8080", "http://localhost:3000", allowed), null);
  assert.equal(refuseHost("[::1]:8080", undefined, allowed), null);
  assert.equal(refuseHost("mcp.ergoscan.me", "https://some-inspector.example", allowed), null);
  assert.equal(refuseHost("evil.example:4520", "http://evil.example:4520", allowed), "Host not allowed");
  assert.equal(refuseHost("localhost:8080", "https://evil.example", allowed), "Origin not allowed");
  assert.equal(refuseHost(undefined, undefined, allowed), "Host not allowed");
});

/** A raw POST where the Host header can be set (fetch would not let us). */
function rawPost(port: number, body: unknown, headers: Record<string, string>): Promise<{ status: number; headers: Record<string, unknown>; json: Record<string, unknown> | null }> {
  return new Promise((resolve, reject) => {
    const text = JSON.stringify(body);
    const r = httpRequest(
      { host: "127.0.0.1", port, method: "POST", path: "/", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "content-length": Buffer.byteLength(text), ...headers } },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, json: data ? (JSON.parse(data) as Record<string, unknown>) : null }));
      },
    );
    r.on("error", reject);
    r.end(text);
  });
}

test("HTTP: 2026-07-28 requests are checked against their headers, get no session, and errors carry their status", async () => {
  const http = await serveHttp({ port: 0, minIntervalMs: 0, log: () => {}, fetch: fakeFetch(() => ({ body: {} })) });
  const { port } = http.address() as AddressInfo;
  try {
    const base = { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" };
    const ok = await rawPost(port, { jsonrpc: "2.0", id: 1, method: "tools/list", params: meta() }, base);
    assert.equal(ok.status, 200);
    assert.equal((ok.json!.result as Record<string, unknown>).resultType, "complete");
    assert.equal(ok.headers["mcp-session-id"], undefined);

    const noMethod = await rawPost(port, { jsonrpc: "2.0", id: 2, method: "tools/list", params: meta() }, { "mcp-protocol-version": MODERN });
    assert.equal(noMethod.status, 400);
    assert.equal((noMethod.json!.error as { code: number }).code, -32020);
    assert.equal(noMethod.json!.id, 2);

    const wrongName = await rawPost(port, { jsonrpc: "2.0", id: 3, method: "tools/call", params: meta({ name: "mempool", arguments: {} }) }, { "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": "search" });
    assert.equal(wrongName.status, 400);
    const b64 = await rawPost(port, { jsonrpc: "2.0", id: 4, method: "tools/call", params: meta({ name: "mempool", arguments: {} }) }, {
      "mcp-protocol-version": MODERN,
      "mcp-method": "tools/call",
      "mcp-name": `=?base64?${Buffer.from("mempool").toString("base64")}?=`,
    });
    assert.equal(b64.status, 200);

    const unknown = await rawPost(port, { jsonrpc: "2.0", id: 5, method: "completion/complete", params: meta({ ref: { type: "ref/prompt", name: "x" } }) }, { "mcp-protocol-version": MODERN, "mcp-method": "completion/complete" });
    assert.equal(unknown.status, 404);
    assert.equal((unknown.json!.error as { code: number }).code, -32601);
    // resources/read exists since 0.6.0: an unknown URI is "resource not found" (MCP -32002).
    const noSuch = await rawPost(port, { jsonrpc: "2.0", id: 7, method: "resources/read", params: meta({ uri: "x" }) }, { "mcp-protocol-version": MODERN, "mcp-method": "resources/read", "mcp-name": "x" });
    assert.equal((noSuch.json!.error as { code: number }).code, -32002);

    const future = await rawPost(port, { jsonrpc: "2.0", id: 6, method: "tools/list", params: {} }, { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" });
    assert.equal(future.status, 400);
    assert.equal((future.json!.error as { code: number; data: { supported: string[] } }).code, -32022);
    assert.ok((future.json!.error as { data: { supported: string[] } }).data.supported.includes("2025-11-25"));

    // Session clients go on as before.
    const init = await rawPost(port, { jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, {});
    assert.equal(init.status, 200);
    assert.ok(init.headers["mcp-session-id"]);

    // DNS rebinding: a foreign Host, or a foreign page calling localhost.
    const evil = await rawPost(port, { jsonrpc: "2.0", id: 8, method: "tools/list" }, { host: "evil.example", origin: "http://evil.example" });
    assert.equal(evil.status, 403);
    const page = await rawPost(port, { jsonrpc: "2.0", id: 9, method: "tools/list" }, { host: `localhost:${port}`, origin: "https://evil.example" });
    assert.equal(page.status, 403);
    const hosted = await rawPost(port, { jsonrpc: "2.0", id: 10, method: "tools/list" }, { host: "mcp.ergoscan.me", origin: "https://inspector.example" });
    assert.equal(hosted.status, 200);
  } finally {
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("a 'not ready' answer is never cached; rosen_transfers says so instead of 'no transfers'", async () => {
  const cache = new ResponseCache();
  cache.store("http://x/v1/rosen/events?limit=5", JSON.stringify({ items: [], ready: false }));
  assert.equal(cache.fresh("http://x/v1/rosen/events?limit=5"), undefined);
  cache.store("http://x/v1/rosen/events?limit=6", JSON.stringify({ items: [{ id: 1 }], ready: true }));
  assert.ok(cache.fresh("http://x/v1/rosen/events?limit=6"));

  const r = await call(server(() => ({ body: { items: [], ready: false } })), "rosen_transfers", {});
  assert.equal(r.isError, true);
  assert.equal(r.json.retryable, true);
});

test("rosen_transfers with an address asks for it and says what the wallet search covered (0.6.4)", async () => {
  const seen: string[] = [];
  const stake = "stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw";
  const s = server(
    () => ({ body: { items: [], ready: true, hasMore: false, match: { address: stake, kind: "cardano", stakeAddress: stake, addresses: 3 } } }),
    seen,
  );
  const r = await call(s, "rosen_transfers", { address: ` ${stake} `, limit: 5 });
  assert.equal(r.isError, false);
  const u = new URL(seen[0]!);
  assert.equal(u.pathname, "/v1/rosen/events");
  assert.equal(u.searchParams.get("address"), stake);
  assert.match(String(r.json.summary), /No Rosen transfers from or to the addresses of Cardano wallet stake1/);
  const one = server(() => ({
    body: { items: [{ eventId: "e" }], ready: true, hasMore: false, match: { address: stake, kind: "cardano", stakeAddress: stake, addresses: 3 } },
  }));
  assert.match(String((await call(one, "rosen_transfers", { address: stake })).json.summary), /from or to the 3 addresses of Cardano wallet stake1/);
  assert.deepEqual(r.json.match, { address: stake, stakeAddress: stake, walletAddresses: 3 });
  assert.equal(r.json.link, `https://ergoscan.me/rosen?address=${stake}`);
  const plain = await call(server(() => ({ body: { items: [], ready: true } }), (seen.length = 0, seen)), "rosen_transfers", {});
  assert.equal(new URL(seen[0]!).searchParams.has("address"), false);
  assert.equal(plain.json.match, undefined);
});

test("trace_funds speaks in tool arguments, not the CLI's flags", () => {
  const r = traceInMcpWords({
    params: { perTx: 5, minErg: "0", maxCalls: 40, followChange: false, throughContracts: false, token: null, tags: true, depth: 3 },
    limits: ["tx abc: 2 smaller box(es) not followed (--per-tx 5)", "tx abc: 1 box(es) under --min-erg not followed", "call budget 40 reached before tx abc", "tx abc: 1 change box(es) back to the sender not followed"],
  });
  const text = JSON.stringify(r);
  assert.doesNotMatch(text, /--per-tx|--min-erg|"perTx"|"maxCalls"|"tags"/);
  assert.match(text, /per_tx: 5; ask again with a larger per_tx/);
  assert.match(text, /max_calls: 40/);
  assert.match(text, /follow_change: true/);
  assert.deepEqual(Object.keys(r.params as object), ["per_tx", "min_erg", "max_calls", "follow_change", "through_contracts", "token_id", "depth"]);
});

test("new tools: holders with names and exact small shares, DeFi, oracles, Rosen", async () => {
  const TOKEN = "e".repeat(64);
  const route: Route = (u) => {
    if (u.pathname === `/v1/tokens/${TOKEN}/holders`)
      return {
        body: {
          name: "rsADA",
          decimals: 6,
          totalAmountRaw: "45000000000000000",
          pagination: { total: 185, hasMore: true },
          holders: [
            { rank: 1, address: "HNJi", label: "Rosen Cold", labelCategory: "bridge", amountRaw: "44999483329825700", sharePct: 99.99, nanoerg: "1" },
            { rank: 2, address: "9abc", label: null, labelCategory: null, amountRaw: "22712480468", sharePct: 0, nanoerg: null },
          ],
        },
      };
    if (u.pathname === "/v1/defi/board") return { body: { ergUsd: 0.2, byVenue: { ergodex_v2: { pools: 2, tvlErg: 1000, vol24hErg: 5, vol7dErg: 20 } }, rows: [{ pair: "ERG/SigUSD", venue: "ergodex_v2", tvlErg: 600, tvlUsd: 120, vol24hErg: 5, feePct: 0.3, id: "p" }] } };
    if (u.pathname === "/v1/defi/protocols") return { body: { protocols: [{ id: "duckpools", tvlErg: 100, status: "windingDown", lastTs: 1797000000000 }] } };
    if (u.pathname === "/v1/defi/ageusd") return { body: { reserveRatio: 156.3, minReserveRatio: 400, maxReserveRatio: 800, reserveNano: "1000000000", mintUsd: false, redeemUsd: true, mintRsv: true, redeemRsv: false } };
    if (u.pathname === "/v1/oracles/health") return { body: { feeds: [{ slug: "erg-usd" }, { slug: "xau-erg" }] } };
    if (u.pathname === "/v1/oracles/erg-usd") return { body: { pair: "ERG/USD", quote: 0.1417, epoch: 38825, height: 100, tipHeight: 104, live: 9, total: 18, issued: 30, operators: [] } };
    if (u.pathname === "/v1/oracles/xau-erg") return { body: { pair: "XAU/ERG", quote: 1.2279e-6, epoch: 26860, height: 90, tipHeight: 104, live: 9, total: 20, issued: 32, operators: [] } };
    return { status: 404, body: { error: "not_found" } };
  };
  const s = server(route);
  const h = await call(s, "token_holders", { token: TOKEN, limit: 2 });
  const rows = h.json.holders as Record<string, unknown>[];
  assert.equal(rows[0]!.name, "Rosen Cold");
  assert.equal(rows[0]!.nameKind, "bridge");
  assert.ok((rows[1]!.sharePct as number) > 0 && (rows[1]!.sharePct as number) < 0.001);
  assert.match(String(h.json.next), /offset: 2/);

  const d = await call(s, "defi_overview", { pools: 1 });
  assert.equal((d.json.dex as Record<string, unknown>[])[0]!.venue, "ErgoDEX V2");
  assert.equal((d.json.protocols as Record<string, unknown>[])[0]!.status, "winding down");
  assert.equal((d.json.sigmausd as Record<string, unknown>).canMintSigUsd, false);

  const o = await call(s, "oracle_pools", {});
  const pools = o.json.pools as Record<string, unknown>[];
  assert.equal(pools[0]!.usdPerErg, 0.1417);
  assert.equal(pools[0]!.blocksAgo, 4);
  assert.ok((pools[1]!.ergPerTroyOz as number) > 20000 && (pools[1]!.ergPerTroyOz as number) < 30000);
  const order = TOOLS.map((t) => t.name);
  for (const n of ["token_holders", "defi_overview", "oracle_pools", "rosen_transfers"]) assert.ok(order.includes(n), n);
});
