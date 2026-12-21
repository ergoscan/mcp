import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { Api, ApiError, erg, parseJson, units, usd, type FetchLike } from "../src/api.js";
import { McpServer, PROTOCOL_VERSIONS, serveStdio } from "../src/server.js";
import { addressDelta, ergToNano, formatHashrate } from "../src/tools/chain.js";
import { TOOLS, type Tool } from "../src/tools/index.js";
import { VERSION } from "../src/version.js";

type Route = (url: URL) => { status?: number; body: unknown; headers?: Record<string, string> };

/** A fetch that answers from a function of the URL, and records the URLs asked. */
export function fakeFetch(route: Route, seen: string[] = []): FetchLike {
  return async (input) => {
    seen.push(input);
    const r = route(new URL(input));
    const status = r.status ?? 200;
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null },
      text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body)),
    };
  };
}

function quietApi(route: Route, seen?: string[]): Api {
  return new Api({ fetch: fakeFetch(route, seen), minIntervalMs: 0, sleep: async () => {} });
}

function server(route: Route = () => ({ status: 404, body: { error: "not_found" } }), tools?: readonly Tool[]) {
  return new McpServer({ api: quietApi(route), tools, log: () => {} });
}

/** The `error` text of a tool result (tool results carry JSON text). */
function errorOf(r: { result?: { content: { text: string }[] } }): string {
  return String((JSON.parse(r.result!.content[0]!.text) as { error?: unknown }).error);
}

async function call(s: McpServer, name: string, args: unknown) {
  const r = (await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as {
    result?: { content: { text: string }[]; isError?: boolean };
    error?: { code: number; message: string };
  };
  return r;
}

test("package.json version matches the code", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(pkg.version, VERSION);
});

test("initialize echoes a known protocol version, else offers the newest", async () => {
  const s = server();
  const a = (await s.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } })) as { result: { protocolVersion: string; capabilities: unknown; serverInfo: { name: string; version: string }; instructions: string } };
  assert.equal(a.result.protocolVersion, "2025-03-26");
  assert.deepEqual(a.result.capabilities, { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { listChanged: false } });
  assert.equal(a.result.serverInfo.name, "ergoscan-mcp");
  assert.equal(a.result.serverInfo.version, VERSION);
  assert.match(a.result.instructions, /read-only/);
  const b = (await s.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } })) as { result: { protocolVersion: string } };
  assert.equal(b.result.protocolVersion, PROTOCOL_VERSIONS[0]);
});

test("tools/list: every tool but report_problem is read-only, with an object schema and a description", async () => {
  const r = (await server().handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: { name: string; description: string; inputSchema: { type: string; properties: object }; annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean } }[] } };
  assert.equal(r.result.tools.length, TOOLS.length);
  const names = new Set<string>();
  for (const t of r.result.tools) {
    assert.match(t.name, /^[a-z_]{3,40}$/);
    assert.ok(!names.has(t.name), `duplicate ${t.name}`);
    names.add(t.name);
    assert.ok(t.description.length > 40, t.name);
    assert.equal(t.inputSchema.type, "object");
    assert.equal(t.annotations.destructiveHint, false, t.name);
    if (t.name === "report_problem") {
      assert.equal(t.annotations.readOnlyHint, false);
      assert.equal(t.annotations.idempotentHint, false);
    } else assert.equal(t.annotations.readOnlyHint, true, t.name);
  }
  assert.ok(names.has("report_problem"));
});

test("JSON-RPC errors: unknown method, unknown tool, bad request; notifications get no answer", async () => {
  const s = server();
  const m = (await s.handle({ jsonrpc: "2.0", id: 1, method: "nope" })) as { error: { code: number } };
  assert.equal(m.error.code, -32601);
  const t = await call(s, "nope", {});
  assert.equal(t.error?.code, -32602);
  const bad = (await s.handle({ id: 3, method: "ping" })) as { error: { code: number } };
  assert.equal(bad.error.code, -32600);
  assert.equal(await s.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(await s.handle({ jsonrpc: "2.0", id: 9, result: {} }), null);
  const p = (await s.handle({ jsonrpc: "2.0", id: "x", method: "ping" })) as { id: string; result: unknown };
  assert.deepEqual(p, { jsonrpc: "2.0", id: "x", result: {} });
  const batch = (await s.handle([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }])) as unknown[];
  assert.equal(batch.length, 1);
});

test("tool arguments are checked before the tool runs", async () => {
  const s = server();
  const missing = await call(s, "get_block", {});
  assert.equal(missing.result?.isError, true);
  assert.match(errorOf(missing), /Give block \(a height or id\) or at/);
  const both = await call(s, "get_block", { block: "1", at: "2025-01-01" });
  assert.match(errorOf(both), /one of them/);
  const required = await call(s, "get_token", {});
  assert.match(errorOf(required), /"token" is required/);
  const extra = await call(s, "get_block", { block: "1", color: "red" });
  assert.match(errorOf(extra), /unknown argument "color"/);
  const range = await call(s, "rich_list", { limit: 1000 });
  assert.match(errorOf(range), /at most 100/);
  const type = await call(s, "mempool", { limit: "5" });
  assert.match(errorOf(type), /must be an integer/);
  const proto = await call(s, "rich_list", { limit: 1, constructor: 1 });
  assert.match(errorOf(proto), /unknown argument "constructor"/);
  const blank = await call(s, "search", { query: "   " });
  assert.match(errorOf(blank), /"query" is required/);
});

test("API errors come back as tool errors the model can read", async () => {
  const s = server((u) => (u.pathname.startsWith("/v1/boxes/") ? { status: 404, body: { error: "not_found" } } : { status: 429, body: { error: "rate_limited", retryAfterSec: 7 } }));
  const nf = await call(s, "get_box", { box_id: "a".repeat(64) });
  assert.equal(nf.result?.isError, true);
  assert.match(nf.result!.content[0]!.text, /Not found on ErgoScan/);
  const rl = await call(s, "rich_list", {});
  assert.match(rl.result!.content[0]!.text, /rate limit reached; try again in 7 s/);
});

test("notifications/cancelled aborts the running call", async () => {
  const slow: Tool = {
    name: "slow",
    title: "slow",
    description: "waits for its signal ".repeat(4),
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (_a, { signal }) => new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
  };
  const s = server(undefined, [slow]);
  const pending = s.handle({ jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "slow", arguments: {} } });
  await s.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 42, reason: "user" } });
  // MCP: the receiver of a cancellation should not answer the cancelled request.
  assert.equal(await pending, null);
});

test("a tool call stops at its time limit; trace-like tools get ApiError time_limit", async () => {
  let clock = 0;
  const api = new Api({
    minIntervalMs: 1000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetch: fakeFetch(() => ({ body: { ok: true } })),
  });
  const limited = api.withTimeLimit(2500);
  await limited.get("/v1/a");
  await limited.get("/v1/b");
  await limited.get("/v1/c");
  await assert.rejects(limited.get("/v1/d"), (e: unknown) => e instanceof ApiError && e.code === "time_limit");
  assert.equal(api.calls, 3, "the limited view shares the counter");
  await api.get("/v1/e");
  const s = new McpServer({ api, log: () => {}, timeLimitMs: 0 });
  const r = await call(s, "rich_list", {});
  assert.match(errorOf(r), /time limit of 45 s/);
});

test("a 429 holds back every queued call, not only the one that got it", async () => {
  let clock = 0;
  const starts: number[] = [];
  let n = 0;
  const api = new Api({
    minIntervalMs: 0,
    slowIntervalMs: 3000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetch: async (input) => {
      starts.push(clock);
      n++;
      return fakeFetch(() => (n === 1 ? { status: 429, body: { error: "rate_limited", retryAfterSec: 10 } } : { body: {} }))(input, { headers: {} });
    },
  });
  await api.get("/v1/a");
  await api.get("/v1/b");
  assert.ok(starts[1]! >= 10_000 && starts[2]! >= starts[1]! + 3000, JSON.stringify(starts));
});

test("stdio: one JSON message per line, parse errors answered, ends when input ends", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on("data", (c: Buffer) => lines.push(...c.toString("utf8").split("\n").filter(Boolean)));
  const done = serveStdio(server(), input, output);
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","id":2,"meth');
  input.write('od":"ping"}\n\nnot json\n');
  input.end('{"jsonrpc":"2.0","id":3,"method":"tools/list"}');
  await done;
  const msgs = lines.map((l) => JSON.parse(l) as { id: unknown; error?: { code: number } });
  assert.deepEqual(msgs.map((m) => m.id).sort(), [1, 2, 3, null].sort());
  assert.equal(msgs.find((m) => m.id === null)?.error?.code, -32700);
});

test("amounts stay exact", () => {
  assert.equal(erg("1"), "0.000000001");
  assert.equal(erg("-1500000000"), "-1.5");
  assert.equal(erg("97739924000000000"), "97739924");
  assert.equal(units("100000000000001", 2), "1000000000000.01");
  assert.equal(units("5", 0), "5");
  assert.equal(usd("1000000000", 0.1491766387489176), "0.15");
  assert.equal(usd("-382028567120", 0.148011), "-56.54");
  assert.equal(usd("5000000000", 0.001), "0.00");
  assert.equal(usd("-1100000", 0.148011), "-0.00");
  assert.equal(usd("1", null), null);
  assert.equal(ergToNano("+382.02856712"), "382028567120");
  assert.equal(ergToNano("-0.000000001"), "-1");
  assert.equal(formatHashrate(598825675434), "599 GH/s");
  assert.equal(formatHashrate(86_000_000_000_000), "86.0 TH/s");
});

test("Api paces calls, retries a 429 once, and names the failure", async () => {
  let clock = 0;
  const waits: number[] = [];
  let n = 0;
  const api = new Api({
    minIntervalMs: 500,
    now: () => clock,
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    fetch: fakeFetch(() => (++n === 2 ? { status: 429, body: { error: "rate_limited", retryAfterSec: 3 } } : { body: { ok: n } })),
  });
  await api.get("/v1/a");
  await api.get("/v1/b");
  assert.deepEqual(waits, [500, 3000]);
  assert.equal(api.calls, 3);
  const dead = new Api({ minIntervalMs: 0, sleep: async () => {}, fetch: async () => { throw new Error("ECONNREFUSED"); } });
  await assert.rejects(dead.get("/v1/x"), (e: unknown) => e instanceof ApiError && e.status === 0 && e.code === "network");
  const html = new Api({ minIntervalMs: 0, fetch: fakeFetch(() => ({ body: "<html>" })) });
  await assert.rejects(html.get("/v1/x"), (e: unknown) => e instanceof ApiError && e.code === "bad_json");
});

test("addressDelta: outputs to the address minus inputs from it, tokens scaled", () => {
  const A = "9fA";
  const tx = {
    inputs: [
      { address: A, value: "5000000000", assets: [{ tokenId: "t1", amount: "250", name: "T", decimals: 2 }] },
      { address: "9fB", value: "1000000000", assets: [] },
    ],
    outputs: [
      { address: "9fB", value: "2000000000", assets: [{ tokenId: "t1", amount: "200", name: "T", decimals: 2 }] },
      { address: A, value: "3998900000", assets: [{ tokenId: "t1", amount: "50", name: "T", decimals: 2 }, { tokenId: "t2", amount: "7" }] },
    ],
  };
  const d = addressDelta(tx, A);
  assert.equal(d.erg, "-1.0011");
  assert.deepEqual(d.tokens, [
    { tokenId: "t1", name: "T", amount: "-2" },
    { tokenId: "t2", amount: "+7", rawUnits: true },
  ]);
});

test("get_token by name lists the other tokens with that name", async () => {
  const seen: string[] = [];
  const s = new McpServer({
    log: () => {},
    api: quietApi((u) => {
      if (u.pathname === "/v1/search") return { body: { hits: [{ type: "token", id: "a".repeat(64), label: "USD" }, { type: "token", id: "b".repeat(64), label: "USD" }, { type: "address", id: "9x" }] } };
      if (u.pathname.endsWith("/holders")) return { body: { holders: [{ rank: 1, address: "9h", amountRaw: "12345", sharePct: 50.12345 }] } };
      return { body: { tokenId: "a".repeat(64), name: "USD", decimals: 2, emissionAmount: "100000", holders: 3 } };
    }, seen),
  });
  const r = await call(s, "get_token", { token: "USD", holders: 1 });
  const out = JSON.parse(r.result!.content[0]!.text) as Record<string, unknown>;
  assert.equal(out.emission, "1000");
  assert.deepEqual(out.topHolders, [{ rank: 1, address: "9h", amount: "123.45", sharePct: 50.123, link: "https://ergoscan.me/address/9h" }]);
  assert.equal((out.otherTokensWithThisName as unknown[]).length, 1);
  assert.match(String(out.note), /same name/);
  assert.ok(seen.some((u) => u.includes("/v1/search?q=USD")));
});

test("get_token says the protocol's name from /v1/platforms, and the id when that fails", async () => {
  const token = (platform: string) => ({ body: { tokenId: "a".repeat(64), name: "SigUSD", decimals: 2, emissionAmount: "100", holders: 5, platform } });
  const named = new McpServer({
    log: () => {},
    api: quietApi((u) => {
      if (u.pathname === "/v1/platforms") return { body: { platforms: [{ id: "sigmausd", name: "SigmaUSD", category: "stable" }] } };
      return token("sigmausd");
    }),
  });
  const out = JSON.parse((await call(named, "get_token", { token: "a".repeat(64), holders: 0 })).result!.content[0]!.text) as Record<string, unknown>;
  assert.equal(out.protocol, "sigmausd");
  assert.equal(out.protocolName, "SigmaUSD");
  const bare = new McpServer({
    log: () => {},
    api: quietApi((u) => (u.pathname === "/v1/platforms" ? { status: 503, body: {} } : token("sigmausd"))),
  });
  const out2 = JSON.parse((await call(bare, "get_token", { token: "a".repeat(64), holders: 0 })).result!.content[0]!.text) as Record<string, unknown>;
  assert.equal(out2.protocol, "sigmausd");
  assert.equal(out2.protocolName, undefined);
});

test("server.json matches package.json for the MCP Registry", () => {
  const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8")) as Record<string, unknown>;
  const pkg = read("../../package.json");
  const srv = read("../../server.json") as { name: string; version: string; description: string; packages: { identifier: string; version: string }[] };
  assert.equal(srv.name, pkg.mcpName);
  assert.equal(srv.version, pkg.version);
  assert.equal(srv.packages[0]!.identifier, pkg.name);
  assert.equal(srv.packages[0]!.version, pkg.version);
  assert.ok(srv.description.length <= 100, "registry limit: 100 characters");
});

test("big integers in API JSON stay exact; strings and small numbers are untouched", () => {
  const j = parseJson('{"a":9223372036854774807,"b":[12986574336000000, 5],"c":"x:1234567890123456789,","d":1797369037867,"e":1.5e300,"f":-12345678901234567}') as Record<string, unknown>;
  assert.equal(j.a, "9223372036854774807");
  assert.deepEqual(j.b, ["12986574336000000", 5]);
  assert.equal(j.c, "x:1234567890123456789,");
  assert.equal(j.d, 1797369037867);
  assert.equal(j.e, 1.5e300);
  assert.equal(j.f, "-12345678901234567");
  assert.equal(units("5", 1000), "5e-1000");
});

test("get_chart returns values in the unit it names (hashrate scaled, shares as percent)", async () => {
  const { chartScale } = await import("../src/tools/chain.js");
  assert.deepEqual(chartScale("hs", [801e9, 565e9]), { unit: "GH/s", factor: 1e-9 });
  assert.deepEqual(chartScale("hs", [1.2e12]), { unit: "TH/s", factor: 1e-12 });
  assert.deepEqual(chartScale("pct", [0.48]), { unit: "percent", factor: 100 });
  assert.deepEqual(chartScale("erg", [5]), { unit: "ERG", factor: 1 });
  const s = server((u) =>
    u.pathname === "/v1/stats/hashrate"
      ? { body: { id: "hashrate", unit: "hs", res: "month", kind: "line", cols: ["t", "v"], rows: [[1790000000000, 801234567890], [1793000000000, 565000000000]], partialAfter: 1793000000000 } }
      : { status: 404, body: {} },
  );
  const r = await call(s, "get_chart", { chart: "hashrate", points: 2 });
  const out = JSON.parse(r.result!.content[0]!.text) as { unit: string; points: { v: number; partial?: boolean }[] };
  assert.equal(out.unit, "GH/s");
  assert.deepEqual(out.points.map((p) => p.v), [801.2346, 565]);
  assert.equal(out.points[1]!.partial, true);
});

test("hex ids are lower-cased before they reach the API", async () => {
  const seen: string[] = [];
  const s = new McpServer({ log: () => {}, api: quietApi(() => ({ body: { tokenId: "c".repeat(64), name: "X", decimals: 0 } }), seen) });
  await call(s, "get_token", { token: "C".repeat(64), holders: 0 });
  await call(s, "get_box", { box_id: "D".repeat(64) });
  assert.ok(seen.every((u) => !/[A-F]{64}/.test(u)), seen.join(" "));
});
