// 0.6.0 (comparison with other explorers' MCP servers, 17 Dec 2026): structured results with output
// schemas, MCP Apps cards, resources, new tools, block by date, first funder, no self-imposed gaps on
// the hosted server (a concurrency cap instead), report_problem, api_call's allowlist and budget.

import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Api, FEE_TREE, type FetchLike } from "../src/api.js";
import { CARD_MIME, CARD_URIS, SKYBRIDGE_MIME, SKYBRIDGE_URIS, TOOL_CARDS, cardHtml } from "../src/card.js";
import { Gate, serveHttp } from "../src/http.js";
import { REFERENCES } from "../src/references.js";
import { McpServer } from "../src/server.js";
import { blockAtTime, utcMs } from "../src/tools/chain.js";
import { describeAddress } from "../src/tools/describe-address.js";
import { addressTree, apiPathRefusal, blocksToWait } from "../src/tools/extra.js";
import { TOOLS } from "../src/tools/index.js";
import { OUTPUT_SCHEMAS } from "../src/tools/schemas.js";

type Route = (url: URL, init?: { method?: string; body?: string }) => { status?: number; body: unknown };

function fakeFetch(route: Route, seen: string[] = []): FetchLike {
  return async (input, init) => {
    seen.push(`${init?.method ?? "GET"} ${input}`);
    const r = route(new URL(input), init);
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: async () => JSON.stringify(r.body) };
  };
}

function api(route: Route, seen?: string[]) {
  return new Api({ baseUrl: "http://127.0.0.1:4401", publicUrl: "https://api.ergoscan.me", fetch: fakeFetch(route, seen), minIntervalMs: 0, sleep: async () => {} });
}

function server(route: Route, extra: Partial<ConstructorParameters<typeof McpServer>[0]> = {}) {
  return new McpServer({ api: api(route), log: () => {}, ...extra });
}

type CallResult = { content: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

async function call(s: McpServer, name: string, args: unknown, params: Record<string, unknown> = {}): Promise<CallResult> {
  const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, ...params } })) as { result: CallResult };
  return r.result;
}

const ADDR = "9fRAWhdxEsTcdb8PhGNrZfwqa65zfkuYHAMmkQLcic1gdLSV5vA";
const FEE_ADDRESS =
  "2iHkR7CWvD1R4j1yZg5bkeDRQavjAaVPeTDFGGLZduHyfWMuYpmhHocX8GJoaieTx78FntzJbCBVL6rf96ocJoZdmWBL2fci7NqWgAirppPQmZ7fN9V6z13Ay6brPriBKYqLp1bT2Fk4FkFLCfdPpe";
const TOKEN = "03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04";

// ── Structured results ──

test("every tool lists an output schema that no real answer can fail; cards on three tools", async () => {
  const s = server(() => ({ body: {} }));
  const list = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: Record<string, any>[] } };
  assert.equal(list.result.tools.length, TOOLS.length);
  for (const t of list.result.tools) {
    assert.equal(t.outputSchema.type, "object", t.name);
    assert.equal(t.outputSchema.additionalProperties, true, t.name);
    assert.equal(t.outputSchema.required, undefined, `${t.name}: nothing required`);
    for (const [k, p] of Object.entries(t.outputSchema.properties as Record<string, Record<string, unknown>>)) {
      assert.deepEqual(Object.keys(p), ["description"], `${t.name}.${k}: no fixed type`);
    }
    assert.ok(OUTPUT_SCHEMAS[t.name], `${t.name} has a schema of its own`);
    const card = TOOL_CARDS[t.name];
    if (card) {
      assert.equal(t._meta.ui.resourceUri, CARD_URIS[card]);
      assert.equal(t._meta["openai/outputTemplate"], SKYBRIDGE_URIS[card]);
    } else assert.equal(t._meta, undefined, t.name);
  }
  assert.deepEqual(Object.keys(TOOL_CARDS).sort(), ["describe_address", "explain_transaction", "get_token"]);
});

test("a success carries structuredContent equal to the text; errors carry none", async () => {
  const s = server((u) =>
    u.pathname === "/v1/rent/at-risk" ? { body: { tipHeight: 10, dueCount: 1, soonCount: 2, items: [{ boxId: "b".repeat(64), value: 5, rent: { blocksUntilRent: 3 } }] } } : { status: 404, body: { error: "not_found" } },
  );
  const ok = await call(s, "storage_rent", {});
  assert.equal(ok.isError, undefined);
  assert.deepEqual(ok.structuredContent, JSON.parse(ok.content[0]!.text));
  assert.equal((ok.structuredContent!.soonest as any[])[0].dueIn, "about 6 minutes");
  const bad = await call(s, "get_box", { box_id: "a".repeat(64) });
  assert.equal(bad.isError, true);
  assert.equal(bad.structuredContent, undefined);
});

test("every client gets the same object as JSON text and as structuredContent (some hand the model only the text)", async () => {
  const route: Route = () => ({ body: { tipHeight: 1, dueCount: 0, soonCount: 4, items: [] } });
  const s = server(route);
  await s.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "openai-mcp", version: "1" } } });
  const r = await call(s, "storage_rent", {});
  assert.deepEqual(JSON.parse(r.content[0]!.text), r.structuredContent);
  assert.equal(r.structuredContent!.tipHeight, 1);
  assert.equal(r.structuredContent!.dueWithin30Days, 4, "the API's soonCount is the next 30 days");

  const modern = server(route);
  const m = await call(modern, "storage_rent", {}, { _meta: { "io.modelcontextprotocol/clientInfo": { name: "ChatGPT", version: "1" } } });
  assert.deepEqual(JSON.parse(m.content[0]!.text), m.structuredContent);
  const claude = server(route, { clientInfo: { name: "claude-ai", version: "1" } });
  const c = await call(claude, "storage_rent", {});
  assert.deepEqual(JSON.parse(c.content[0]!.text), c.structuredContent);
});

// ── Resources and cards ──

test("resources: guide, reference pages and cards; unknown URI is -32002", async () => {
  const s = server(() => ({ body: {} }));
  const init = (await s.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } })) as { result: { capabilities: Record<string, unknown> } };
  assert.deepEqual(init.result.capabilities.resources, { listChanged: false });
  const list = (await s.handle({ jsonrpc: "2.0", id: 1, method: "resources/list" })) as { result: { resources: { uri: string; mimeType: string }[] } };
  const uris = list.result.resources.map((r) => r.uri);
  assert.ok(uris.includes("ergoscan://guide"));
  for (const r of REFERENCES) assert.ok(uris.includes(`ergoscan://reference/${r.id}`));
  for (const u of Object.values(CARD_URIS)) assert.ok(uris.includes(u));

  const read = async (uri: string) => (await s.handle({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri } })) as any;
  const guide = await read("ergoscan://guide");
  for (const t of TOOLS) assert.ok(guide.result.contents[0].text.includes(`**${t.name}**`), t.name);
  const card = await read(CARD_URIS.tx);
  assert.equal(card.result.contents[0].mimeType, CARD_MIME);
  assert.deepEqual(card.result.contents[0]._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
  const sky = await read(SKYBRIDGE_URIS.token);
  assert.equal(sky.result.contents[0].mimeType, SKYBRIDGE_MIME);
  const none = await read("ui://ergoscan/nope.html");
  assert.equal(none.error.code, -32002);
});

test("card pages: one per kind, MCP Apps handshake, data as text only, links only to ergoscan.me", () => {
  for (const kind of ["tx", "address", "token"] as const) {
    const html = cardHtml(kind);
    assert.match(html, /^<!DOCTYPE html>/);
    assert.ok(html.includes(`data-kind="${kind}"`));
    assert.ok(html.includes('"ui/initialize"') && html.includes('"ui/notifications/initialized"') && html.includes('"ui/notifications/tool-result"'));
    assert.ok(html.includes('"ui/notifications/size-changed"') && html.includes('"ui/open-link"'));
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(html), "no HTML from data");
    assert.ok(!/\s(src|href)=["']?https?:/i.test(html), "nothing loaded from outside");
    assert.ok(html.includes("ev.source!==window.parent"), "messages only from the host");
    assert.ok(/^[\x00-\x7f]*$/.test(html), "ASCII only: no host can mis-decode it");
  }
});

// ── New tools ──

test("api_call: public GET paths only, never ops, streams, media or graphql", () => {
  for (const ok of ["/v1/fees/eta", `/v1/tokens/${TOKEN}/price`, "/v1/boxes/byGlobalIndex/stream", "/api/v1/blocks", `/api/v1/addresses/${ADDR}/balance/confirmed`]) {
    assert.equal(apiPathRefusal(ok), null, ok);
  }
  for (const bad of ["/api/v1/tools/address/x/history.csv", "/api/v1/names/book", "/api/v1/fees/recommend", "/api/v1/boxes/unspent/byLastEpochs/stream", "/v1/ops/health", "/api/v1/ops/health", "/v1/stream", "/v1/graphql", "/v1/media/ipfs/x", "/api/v1/media/x", "/v1/nope", "/v1/../ops/health", "//v1/x", "/v1/fees/eta?x=1", "/v2/x", "/v1/fees/eta/"]) {
    assert.notEqual(apiPathRefusal(bad), null, bad);
  }
});

test("api_call returns the API's JSON with its public URL, and refuses with invalid_arguments", async () => {
  const seen: string[] = [];
  const s = new McpServer({ api: api(() => ({ body: { nextEtaSec: 3 } }), seen), log: () => {} });
  const r = await call(s, "api_call", { path: "/v1/fees/eta", query: "limit=2&x=y" });
  assert.deepEqual(r.structuredContent!.data, { nextEtaSec: 3 });
  assert.equal(r.structuredContent!.url, "https://api.ergoscan.me/v1/fees/eta?limit=2&x=y");
  assert.deepEqual(seen, ["GET http://127.0.0.1:4401/v1/fees/eta?limit=2&x=y"]);
  const no = await call(s, "api_call", { path: "/v1/ops/health" });
  assert.equal(no.isError, true);
  assert.match(no.content[0]!.text, /invalid_arguments/);
  assert.equal(seen.length, 1, "no call made");
});

test("api_call on /api/v1 asks for the Explorer shape, as the public URL it returns answers", async () => {
  const got: Array<{ url: string; shape: string | undefined }> = [];
  const fetch: FetchLike = async (input, init) => {
    got.push({ url: input, shape: init.headers["x-ergoscan-shape"] });
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify({ items: [], total: 0 }) };
  };
  const s = new McpServer({ api: new Api({ baseUrl: "http://127.0.0.1:4401", publicUrl: "https://api.ergoscan.me", fetch, minIntervalMs: 0, sleep: async () => {} }), log: () => {} });
  const r = await call(s, "api_call", { path: `/api/v1/addresses/${ADDR}/balance/confirmed` });
  assert.equal(r.isError, undefined);
  assert.equal(r.structuredContent!.url, `https://api.ergoscan.me/api/v1/addresses/${ADDR}/balance/confirmed`);
  await call(s, "api_call", { path: "/v1/blocks" });
  assert.deepEqual(got.map((g) => g.shape), ["official", undefined]);
});

test("inspect_contract: address types from base58; P2S decompiled through POST /v1/ergotree/convert", async () => {
  assert.deepEqual(addressTree(FEE_ADDRESS), { type: "P2S", mainnet: true, ergoTree: FEE_TREE });
  const w = addressTree(ADDR);
  assert.equal(w.type, "P2PK");
  assert.match(w.ergoTree!, /^0008cd0[23][0-9a-f]{64}$/);
  assert.equal(addressTree("0OIl").type, null);

  const seen: string[] = [];
  let posted = "";
  const s = new McpServer({
    api: api((u, init) => {
      if (init?.method === "POST") {
        posted = init.body ?? "";
        return { body: { constants: "[0: SInt = 1]", script: "sigmaProp(HEIGHT > placeholder(0))" } };
      }
      if (u.pathname.startsWith("/v1/boxes/unspent/byAddress/")) return { body: { items: [{ boxId: "c".repeat(64), value: "1000000", assets: [] }], total: 7 } };
      if (u.pathname.startsWith("/v1/addresses/")) return { body: { name: { name: "Fee contract", kind: "system" }, pagination: { txs: { total: 99 } } } };
      return { status: 404, body: { error: "not_found" } };
    }, seen),
    log: () => {},
  });
  const r = (await call(s, "inspect_contract", { address: FEE_ADDRESS })).structuredContent!;
  assert.equal(JSON.parse(posted).hashed, FEE_TREE);
  assert.equal(r.type, "P2S");
  assert.equal(r.name, "Fee contract");
  assert.equal(r.unspentBoxes, 7);
  assert.equal(r.txCount, 99);
  assert.equal(r.script, "sigmaProp(HEIGHT > placeholder(0))");
  const wallet = (await call(s, "inspect_contract", { address: ADDR })).structuredContent!;
  assert.equal(wallet.kind, "wallet");
  const two = await call(s, "inspect_contract", { address: ADDR, box_id: "d".repeat(64) });
  assert.equal(two.isError, true);

  // A typo in an address decodes as base58 but fails the checksum: the API says 400.
  const strict = server((u) => (u.pathname.startsWith("/v1/addresses/") ? { status: 400, body: { error: "bad_address", reason: "checksum" } } : { body: {} }));
  assert.equal((await call(strict, "inspect_contract", { address: ADDR })).structuredContent!.found, false);
  assert.equal((await call(strict, "inspect_contract", { address: FEE_ADDRESS })).structuredContent!.found, false);
  // The boxes could not be read: unknown, not 0.
  const busy = server((u, init) => {
    if (init?.method === "POST") return { body: { script: "x", constants: "" } };
    if (u.pathname.startsWith("/v1/boxes/")) return { status: 503, body: { error: "busy" } };
    return { body: {} };
  });
  const b = (await call(busy, "inspect_contract", { address: FEE_ADDRESS })).structuredContent!;
  assert.equal(b.unspentBoxes, undefined);
  assert.match(String((b.notes as string[])[0]), /could not be read/);
});

test("token_transfers scales amounts, shortens contract addresses and gives the next call", async () => {
  const long = `N${"x".repeat(300)}`;
  const s = server((u) => {
    if (u.pathname === `/v1/tokens/${TOKEN}`) return { body: { name: "SigUSD", decimals: 2 } };
    if (u.pathname === `/v1/tokens/${TOKEN}/txs`) {
      assert.equal(u.searchParams.get("flow"), "all");
      return {
        body: {
          items: [
            { id: "e".repeat(64), timestamp: 1, inclusionHeight: 5, kind: "transfer", moved: "1050", net: "0", from: [long], to: [ADDR] },
            { id: "f".repeat(64), timestamp: 2, inclusionHeight: 6, kind: "burn", net: "-30", from: [ADDR], to: [] },
          ],
          pagination: { hasMore: true, nextCursor: "6:ff", total: 0 },
        },
      };
    }
    return { status: 404, body: { error: "not_found" } };
  });
  const r = (await call(s, "token_transfers", { token: TOKEN, limit: 2 })).structuredContent!;
  const rows = r.transfers as Record<string, unknown>[];
  assert.equal(rows[0]!.amount, "10.5");
  assert.match((rows[0]!.from as string[])[0]!, /^Nxxxxxxxxx…xxxxxx \(contract\)$/);
  assert.equal(rows[1]!.amount, "0.3");
  assert.equal(r.total, undefined, "a total of 0 next to rows is the API not counting: left out");
  assert.deepEqual(r.nextCall, { tool: "token_transfers", arguments: { token: TOKEN, flow: "transfers", limit: 2, cursor: "6:ff" } });
});

test("token_market: deepest pools first; no pool means no price, said in words", async () => {
  const s = server((u) => {
    if (u.pathname.endsWith("/price")) return { body: { symbol: "T", priceErg: 2, priceUsd: 0.3, ergUsd: 0.15, pool: { venueName: "ErgoDex", id: "p2" } } };
    if (u.pathname.endsWith("/pools")) return { body: { pools: [{ id: "p1", tvlErg: 5, baseSymbol: "ERG", quoteSymbol: "T" }, { id: "p2", tvlErg: 50, baseSymbol: "ERG", quoteSymbol: "T", baseReserve: 25, quoteReserve: 12.5 }] } };
    return { status: 404, body: { error: "not_found" } };
  });
  const r = (await call(s, "token_market", { token: TOKEN })).structuredContent!;
  assert.deepEqual((r.pools as Record<string, unknown>[]).map((p) => p.id), ["p2", "p1"]);
  assert.deepEqual((r.pools as Record<string, unknown>[])[0]!.reserves, { ERG: 25, T: 12.5 });
  assert.equal(r.poolsTotal, 2);

  const asked: string[] = [];
  const many = server((u) => {
    asked.push(u.search);
    if (u.pathname.endsWith("/price")) return { body: { priceErg: 1e-12, priceUsd: 1.234567e-10 } };
    const pools = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, tvlErg: 40 - i, baseSymbol: "?", quoteSymbol: "?", baseReserve: 1, quoteReserve: 2 }));
    return { body: { pools } };
  });
  const m = (await call(many, "token_market", { token: TOKEN, pools: 40 })).structuredContent!;
  assert.ok(asked.includes("?limit=40"), "asks the API for its 40 deepest pools");
  assert.equal((m.pools as unknown[]).length, 40);
  assert.equal(m.poolsTotal, undefined, "40 listed may not be all: no total claimed");
  assert.deepEqual((m.pools as Record<string, unknown>[])[0]!.reserves, { "? (base)": 1, "? (quote)": 2 });
  assert.equal((m.price as Record<string, unknown>).usd, 1.23457e-10, "a tiny price keeps its digits");
  const none = (await call(server(() => ({ status: 404, body: { error: "not_found" } })), "token_market", { token: TOKEN })).structuredContent!;
  assert.equal(none.found, false);
});

test("find_boxes: unspent by default, the right path per kind, next page; a huge token says so", async () => {
  const seen: string[] = [];
  const s = new McpServer({
    api: api((u) => {
      if (u.pathname.startsWith("/v1/boxes/unspent/byTokenId/")) return { status: 503, body: { error: "index_unavailable" } };
      return { body: { items: [{ boxId: "a".repeat(64), value: "2000000000", assets: [{ tokenId: TOKEN, amount: "150", decimals: 2, name: "SigUSD" }], additionalRegisters: { R4: { renderedValue: "7", sigmaType: "SInt" } } }], total: 3 } };
    }, seen),
    log: () => {},
  });
  const r = (await call(s, "find_boxes", { by: "template_hash", value: "A".repeat(64), limit: 1 })).structuredContent!;
  assert.equal(seen.at(-1), `GET http://127.0.0.1:4401/v1/boxes/unspent/byErgoTreeTemplateHash/${"a".repeat(64)}?limit=1&offset=0`);
  const box = (r.boxes as Record<string, any>[])[0]!;
  assert.equal(box.valueErg, "2");
  assert.equal(box.tokens[0].amount, "1.5");
  assert.deepEqual(box.registers.R4, { value: "7", type: "SInt" });
  assert.deepEqual(r.nextCall, { tool: "find_boxes", arguments: { by: "template_hash", value: "A".repeat(64), unspent: true, limit: 1, offset: 1 } });
  await call(s, "find_boxes", { by: "address", value: ADDR, unspent: false });
  assert.match(seen.at(-1)!, /\/v1\/boxes\/byAddress\//);
  const big = (await call(s, "find_boxes", { by: "token", value: TOKEN })).structuredContent!;
  assert.equal(big.found, false);
  assert.match(String(big.hint), /token_holders/);
  const bad = await call(s, "find_boxes", { by: "token", value: "xyz" });
  assert.equal(bad.isError, true);
});

test("report_problem: a GitHub link on a local server; on the hosted one it is passed on, then limited", async () => {
  const local = (await call(server(() => ({ body: {} })), "report_problem", { problem: "get_token picked the wrong SigUSD", tool: "get_token" })).structuredContent!;
  assert.equal(local.sent, false);
  assert.match(String(local.reportAt), /^https:\/\/github\.com\/ergoscan\/mcp\/issues\/new\?title=%5Bget_token%5D/);
  const got: unknown[] = [];
  let n = 0;
  const hosted = server(() => ({ body: {} }), { report: (r) => (got.push(r), ++n <= 1 ? "sent" : "limited") });
  assert.equal((await call(hosted, "report_problem", { problem: "a wrong answer here" })).structuredContent!.sent, true);
  assert.deepEqual(got[0], { problem: "a wrong answer here", tool: null, example: null });
  assert.equal((await call(hosted, "report_problem", { problem: "a wrong answer here" })).structuredContent!.sent, false);
});

// ── Block by date, first funder ──

test("get_block at: the first block at or after a UTC time, in a few window reads", async () => {
  const G = 1561978977137;
  const TIP = 200_000;
  const ts = (h: number) => G + (h - 1) * 118_000 + (h % 7) * 1000; // a little faster than 2 minutes, a little jitter
  const seen: string[] = [];
  const a = api((u) => {
    if (u.pathname === "/v1/blocks") return { body: { items: [{ height: TIP, timestamp: ts(TIP) }] } };
    if (u.pathname === "/v1/blocks/byGlobalIndex/stream") {
      const from = Number(u.searchParams.get("minGix")) + 1;
      const rows = [];
      for (let h = from; h < from + 500 && h <= TIP; h++) rows.push({ height: h, timestamp: ts(h) });
      return { body: rows };
    }
    return { status: 404, body: {} };
  }, seen);
  const signal = new AbortController().signal;
  for (const h of [2, 600, 77_777, 150_001, TIP - 3, TIP]) {
    seen.length = 0;
    assert.equal(await blockAtTime(a, ts(h) - 1, signal), h, `block ${h}`);
    assert.ok(seen.length <= 6, `${seen.length} calls for ${h}`);
  }
  assert.equal(await blockAtTime(a, G - 5, signal), 1);
  assert.equal(await blockAtTime(a, ts(TIP) + 1, signal), null);
  assert.equal(utcMs("2025-01-01"), Date.UTC(2025, 0, 1));
  assert.equal(utcMs("2025-01-01 12:30"), Date.UTC(2025, 0, 1, 12, 30));
  assert.equal(utcMs("2025-01-01T12:30:00+02:00"), Date.UTC(2025, 0, 1, 10, 30));
  assert.equal(utcMs("soon"), null);
  assert.equal(utcMs("2025-02-30"), null, "an impossible day is refused, not rolled forward");
  assert.equal(utcMs("2024-02-29"), Date.UTC(2024, 1, 29));
});

test("get_block at: right on a chain whose block time swings between 40 s and 6 min", async () => {
  const G = 1561978977137;
  const TIP = 400_000;
  const times = [G];
  let x = 7;
  for (let h = 2; h <= TIP; h++) {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    const stretch = Math.floor(h / 20_000) % 4; // long stretches: normal, slow, fast, very slow
    const base = [120_000, 180_000, 80_000, 300_000][stretch]!;
    times.push(times[h - 2]! + base / 3 + (x % base) * 1.3);
  }
  const ts = (h: number) => times[h - 1]!;
  const seen: string[] = [];
  const a = api((u) => {
    if (u.pathname === "/v1/blocks") return { body: { items: [{ height: TIP, timestamp: ts(TIP) }] } };
    const from = Number(u.searchParams.get("minGix")) + 1;
    const rows = [];
    for (let h = from; h < from + 500 && h <= TIP; h++) rows.push({ height: h, timestamp: ts(h) });
    return { body: rows };
  }, seen);
  const signal = new AbortController().signal;
  let most = 0;
  for (let k = 0; k < 400; k++) {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    const h = 2 + (x % (TIP - 1));
    seen.length = 0;
    assert.equal(await blockAtTime(a, ts(h) - 1, signal), h, `block ${h}`);
    most = Math.max(most, seen.length);
  }
  assert.ok(most <= 25, `at most ${most} calls`);
});

test("describe_address: four reads at once, the first funder of a small address, pending ids", async () => {
  let running = 0;
  let most = 0;
  const route = async (u: URL) => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    if (u.pathname.endsWith("/balance/total")) return { confirmed: { nanoErgs: "1000000000", tokens: [] }, unconfirmed: { nanoErgs: "0", tokens: [] } };
    if (u.pathname.endsWith("/transactions")) {
      if (u.searchParams.get("offset") === "2") return { items: [{ id: "1".repeat(64), timestamp: 1, inputs: [{ address: "9hFunder" }, { address: ADDR }] }] };
      return { items: [] };
    }
    if (u.pathname.endsWith("/rent-due")) return { blocksUntilRent: null };
    return { pagination: { txs: { total: 3 } }, mempoolTxs: [{ id: "2".repeat(64), meaning: { action: "send" } }] };
  };
  const fetch: FetchLike = async (input) => {
    const body = await route(new URL(input));
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
  const a = new Api({ baseUrl: "http://x", fetch, minIntervalMs: 0, sleep: async () => {} });
  const r = (await describeAddress(a, ADDR)) as Record<string, any>;
  assert.equal(most, 4, "the four reads overlap");
  assert.deepEqual(r.firstFunder.from, ["9hFunder"]);
  assert.equal(r.firstFunder.tx, "1".repeat(64));
  assert.deepEqual(r.pending, [{ id: "2".repeat(64), action: "send", link: `https://ergoscan.me/tx/${"2".repeat(64)}` }]);
  const plain = (await describeAddress(a, ADDR, { additions: false })) as Record<string, any>;
  assert.equal("firstFunder" in plain || "pending" in plain, false);

  // The API left the inputs out: the senders are unknown, not "none".
  const bare: FetchLike = async (input) => {
    const u = new URL(input);
    const body = u.pathname.endsWith("/transactions") && u.searchParams.get("offset") === "2" ? { items: [{ id: "1".repeat(64), timestamp: 1 }] } : await route(u);
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
  const u = (await describeAddress(new Api({ baseUrl: "http://x", fetch: bare, minIntervalMs: 0, sleep: async () => {} }), ADDR)) as Record<string, any>;
  assert.equal(u.firstFunder.selfStarted, undefined);
  assert.equal(u.firstFunder.from, undefined);
  assert.match(u.firstFunder.note, /not in the answer/);
});

test("small helpers: rent wait in words", () => {
  assert.equal(blocksToWait(0), "now");
  assert.equal(blocksToWait(30), "about 60 minutes");
  assert.equal(blocksToWait(300), "about 10 hours");
  assert.equal(blocksToWait(7200), "about 10 days");
});

// ── Hosted server ──

test("Gate: never more than its size at once, all tasks done in order", async () => {
  const g = new Gate(2);
  let running = 0;
  let most = 0;
  const done: number[] = [];
  await Promise.all(
    Array.from({ length: 7 }, (_, i) =>
      g.run(async () => {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 3));
        running--;
        done.push(i);
      }),
    ),
  );
  assert.equal(most, 2);
  assert.deepEqual(done.sort(), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(g.load, { running: 0, waiting: 0 });
});

test("Gate: a waiting task whose signal aborts leaves the line; a freed slot goes to the next in line, not a newcomer", async () => {
  const g = new Gate(1);
  let release!: () => void;
  const first = g.run(() => new Promise<void>((r) => (release = r)));
  const ac = new AbortController();
  const waiting = g.run(async () => "never", ac.signal);
  assert.deepEqual(g.load, { running: 1, waiting: 1 });
  ac.abort(new Error("gone"));
  await assert.rejects(waiting, /gone/);
  assert.deepEqual(g.load, { running: 1, waiting: 0 });

  let running = 0;
  let most = 0;
  const task = async () => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 2));
    running--;
  };
  const next = g.run(task);
  release();
  await Promise.resolve();
  const newcomer = g.run(task); // arrives while the slot passes from first to next
  await Promise.all([first, next, newcomer]);
  assert.equal(most, 1);
  assert.deepEqual(g.load, { running: 0, waiting: 0 });
});

function post(port: number, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, unknown>; json: any }> {
  return new Promise((resolve, reject) => {
    const text = JSON.stringify(body);
    const r = httpRequest(
      { host: "127.0.0.1", port, method: "POST", path: "/", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "content-length": Buffer.byteLength(text), "mcp-protocol-version": "2025-06-18", ...headers } },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, json: data ? JSON.parse(data) : null }));
      },
    );
    r.on("error", reject);
    r.end(text);
  });
}

test("HTTP: the session remembers its client, the API concurrency cap holds, reports become log lines, api_call has a budget", async () => {
  let running = 0;
  let most = 0;
  const lines: string[] = [];
  const fetch: FetchLike = async (input) => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    const u = new URL(input);
    const body = u.pathname === "/v1/rent/at-risk" ? { tipHeight: 1, items: [] } : {};
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
  const http = await serveHttp({ port: 0, log: (l) => lines.push(l), fetch, sessionIntervalMs: 0, minIntervalMs: 0, apiConcurrency: 2, acceptReports: true, apiCallPerMinute: 2 });
  const { port } = http.address() as AddressInfo;
  try {
    const init = await post(port, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "openai-mcp", version: "1.0" } } });
    const sid = String(init.headers["mcp-session-id"]);
    const h = { "mcp-session-id": sid };
    const r = await post(port, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "storage_rent", arguments: {} } }, h);
    assert.deepEqual(JSON.parse(r.json.result.content[0].text), r.json.result.structuredContent);
    assert.equal(r.json.result.structuredContent.tipHeight, 1);

    // network_status makes 5 API calls at once; the gate lets 2 run.
    await post(port, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "network_status", arguments: {} } }, h);
    assert.equal(most, 2);

    for (let i = 0; i < 4; i++) await post(port, { jsonrpc: "2.0", id: 10 + i, method: "tools/call", params: { name: "report_problem", arguments: { problem: `wrong answer\nnumber ${i}` } } }, h);
    const reports = lines.filter((l) => l.startsWith("report "));
    assert.equal(reports.length, 3, "three an hour per chat");
    assert.match(reports[0]!, /^report 127\.0\.x\.x s:[0-9a-f]{8} \{"tool":null,"problem":"wrong answer\\nnumber 0","example":null\}$/);

    const a1 = await post(port, { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "api_call", arguments: { path: "/v1/fees/eta" } } }, h);
    const a2 = await post(port, { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "api_call", arguments: { path: "/v1/fees/eta" } } }, h);
    const a3 = await post(port, { jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "api_call", arguments: { path: "/v1/fees/eta" } } }, h);
    assert.equal(a1.json.result.isError, undefined);
    assert.equal(a2.json.result.isError, undefined);
    assert.equal(a3.json.result.isError, true);
    assert.match(a3.json.result.content[0].text, /rate_limited/);

    // Another chat from the same address (AI platforms share a few) has budgets of its own.
    const init2 = await post(port, { jsonrpc: "2.0", id: 30, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1.0" } } });
    const h2 = { "mcp-session-id": String(init2.headers["mcp-session-id"]) };
    const b1 = await post(port, { jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "api_call", arguments: { path: "/v1/fees/eta" } } }, h2);
    assert.equal(b1.json.result.isError, undefined);
    await post(port, { jsonrpc: "2.0", id: 32, method: "tools/call", params: { name: "report_problem", arguments: { problem: "another chat, same address" } } }, h2);
    assert.equal(lines.filter((l) => l.startsWith("report ")).length, 4);
  } finally {
    http.close();
  }
});
