import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { FetchLike } from "../src/api.js";
import { maskAddress, serveHttp, type HttpOptions } from "../src/http.js";

type Seen = { url: string; headers: Record<string, string> };

const CHART = {
  id: "hashrate",
  unit: "hs",
  res: "month",
  kind: "line",
  cols: ["t", "v"],
  rows: [[1793000000000, 565000000000]],
};

function upstream(seen: Seen[], hold?: Promise<void>): FetchLike {
  return async (input, init) => {
    seen.push({ url: input, headers: init.headers });
    if (hold) await hold;
    const body = new URL(input).pathname === "/v1/stats/hashrate" ? CHART : { error: "not_found" };
    const status = "error" in body ? 404 : 200;
    return { status, ok: status === 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
}

async function start(options: HttpOptions) {
  const lines: string[] = [];
  const http = await serveHttp({ port: 0, minIntervalMs: 0, log: (l) => lines.push(l), ...options });
  const { port } = http.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  // Node 18 keeps idle keep-alive sockets open on close(); drop them so the test file ends at once.
  const close = () => new Promise<void>((r) => {
    http.closeAllConnections();
    http.close(() => r());
  });
  return { http, base, post, lines, close };
}

const call = (id: number, name: string, args: unknown) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

test("http: initialize, notifications, tools/list, CORS", async () => {
  const s = await start({ fetch: upstream([]) });
  try {
    const init = await s.post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    assert.equal(init.status, 200);
    assert.equal(init.headers.get("access-control-allow-origin"), "*");
    assert.match(init.headers.get("content-type") ?? "", /application\/json/);
    const j = (await init.json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
    assert.equal(j.result.protocolVersion, "2025-06-18");
    assert.equal(j.result.serverInfo.name, "ergoscan-mcp");

    const note = await s.post({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": "2025-06-18" });
    assert.equal(note.status, 202);
    assert.equal(await note.text(), "");

    const list = (await (await s.post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as { result: { tools: unknown[] } };
    assert.equal(list.result.tools.length, 24);

    const pre = await fetch(`${s.base}/mcp`, { method: "OPTIONS" });
    assert.equal(pre.status, 204);
    assert.match(pre.headers.get("access-control-allow-headers") ?? "", /mcp-protocol-version/);
  } finally {
    await s.close();
  }
});

test("http: tool call passes the client address on and links to the public API", async () => {
  const seen: Seen[] = [];
  const s = await start({ fetch: upstream(seen), baseUrl: "http://127.0.0.1:9", publicUrl: "https://api.example", forwardClient: true });
  try {
    const r = await s.post(call(3, "get_chart", { chart: "hashrate", points: 1 }), { "x-forwarded-for": "203.0.113.7, 10.0.0.1" });
    const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    assert.notEqual(j.result.isError, true, j.result.content[0]!.text);
    const out = JSON.parse(j.result.content[0]!.text) as { csv: string; unit: string };
    assert.equal(out.unit, "GH/s");
    assert.match(out.csv, /^https:\/\/api\.example\/v1\/stats\/hashrate/);
    assert.equal(seen[0]!.url.startsWith("http://127.0.0.1:9/v1/stats/hashrate"), true);
    assert.equal(seen[0]!.headers["x-forwarded-for"], "203.0.113.7");
    assert.ok(s.lines.some((l) => l.startsWith("call 203.0.x.x s:- get_chart ")), s.lines.join("\n"));
  } finally {
    await s.close();
  }
});

test("http: without forwardClient the client address stays here", async () => {
  const seen: Seen[] = [];
  const s = await start({ fetch: upstream(seen) });
  try {
    await (await s.post(call(4, "get_chart", { chart: "hashrate", points: 1 }), { "x-forwarded-for": "203.0.113.7" })).json();
    assert.equal(seen[0]!.headers["x-forwarded-for"], undefined);
  } finally {
    await s.close();
  }
});

test("http: GET, errors and limits", async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const s = await start({ fetch: upstream([], hold), perClientInFlight: 1 });
  try {
    const sse = await fetch(`${s.base}/`, { headers: { accept: "text/event-stream" } });
    assert.equal(sse.status, 405);
    const page = await fetch(`${s.base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /https:\/\/mcp\.ergoscan\.me/);
    const html = await fetch(`${s.base}/`, { headers: { accept: "text/html,application/xhtml+xml" } });
    assert.match(html.headers.get("content-type") ?? "", /text\/html/);
    const body = await html.text();
    assert.match(body, /<h1>Ask your AI about the Ergo blockchain<\/h1>/);
    assert.ok(!/official/i.test(body), "never call it official");
    const bot = await fetch(`${s.base}/`, { headers: { accept: "*/*", "user-agent": "Twitterbot/1.0" } });
    assert.match(bot.headers.get("content-type") ?? "", /text\/html/);
    await bot.text();
    assert.equal((await fetch(`${s.base}/other`)).status, 404);
    assert.equal(await (await fetch(`${s.base}/healthz`)).text(), "ok\n");

    const bad = await s.post("{nope");
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: { code: number } }).error.code, -32700);

    const version = await s.post({ jsonrpc: "2.0", id: 5, method: "ping" }, { "mcp-protocol-version": "1999-01-01" });
    assert.equal(version.status, 400);

    // One call held at the API; a second one from the same address is refused, not queued.
    const first = s.post(call(6, "get_chart", { chart: "hashrate", points: 1 }));
    await new Promise((r) => setTimeout(r, 150));
    const second = await s.post(call(7, "get_chart", { chart: "hashrate", points: 1 }));
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("retry-after"), "2");
    release();
    assert.equal((await first).status, 200);
  } finally {
    release();
    await s.close();
  }
});

test("addresses in the log are masked", () => {
  assert.equal(maskAddress("203.0.113.7"), "203.0.x.x");
  assert.equal(maskAddress("::ffff:198.51.100.2"), "198.51.x.x");
  assert.equal(maskAddress("2001:db8:1:2::5"), "2001:db8:x");
});

test("http: sessions get their own queue; answers are shared through the cache", async () => {
  const seen: Seen[] = [];
  const s = await start({ fetch: upstream(seen), forwardClient: true });
  try {
    const init = await s.post(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Grok Bot", version: "1.2" } } },
      { "x-forwarded-for": "198.51.100.9" },
    );
    const sid = init.headers.get("mcp-session-id") ?? "";
    assert.match(sid, /^[0-9a-f-]{36}$/);
    assert.ok(s.lines.some((l) => l === `init 198.51.x.x s:${sid.slice(0, 8)} Grok_Bot/1.2 2025-06-18`), s.lines.join("\n"));

    // Two chats ask the same thing: one call to the API.
    const a = await (await s.post(call(2, "get_chart", { chart: "hashrate", points: 1 }), { "mcp-session-id": sid, "x-forwarded-for": "198.51.100.9" })).json();
    const b = await (await s.post(call(3, "get_chart", { chart: "hashrate", points: 1 }), { "x-forwarded-for": "198.51.100.10" })).json();
    assert.deepEqual((a as { result: unknown }).result, (b as { result: unknown }).result);
    assert.equal(seen.length, 1);
    assert.ok(s.lines.some((l) => l.startsWith(`call 198.51.x.x s:${sid.slice(0, 8)} get_chart `) && l.includes(" 1 api 0 cached")), s.lines.join("\n"));
    assert.ok(s.lines.some((l) => l.startsWith("call 198.51.x.x s:- get_chart ") && l.includes(" 0 api 1 cached")), s.lines.join("\n"));

    // A session id the server does not know (after a restart) is picked up again, not refused.
    const again = await s.post({ jsonrpc: "2.0", id: 4, method: "ping" }, { "mcp-session-id": "restarted-session-0001" });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get("mcp-session-id"), "restarted-session-0001");

    assert.equal((await fetch(`${s.base}/`, { method: "DELETE", headers: { "mcp-session-id": sid } })).status, 204);
    assert.equal((await fetch(`${s.base}/`, { method: "DELETE", headers: { "mcp-session-id": sid } })).status, 404);
  } finally {
    await s.close();
  }
});

test("http: one address cannot open sessions without end", async () => {
  const s = await start({ fetch: upstream([]), newSessionsPerMinute: 2 });
  try {
    const init = () => s.post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    assert.equal((await init()).status, 200);
    assert.equal((await init()).status, 200);
    const third = await init();
    assert.equal(third.status, 429);
    assert.match(((await third.json()) as { error: { message: string } }).error.message, /new sessions/);
  } finally {
    await s.close();
  }
});

test("http: API calls over the address budget wait, the other addresses go on", async () => {
  const seen: Seen[] = [];
  const s = await start({ fetch: upstream(seen), apiPerMinutePerClient: 1, apiPerMinuteTotal: 100, shareAnswers: false, sleep: async () => {} });
  try {
    const ask = (id: number, ip: string) =>
      s.post(call(id, "get_chart", { chart: "hashrate", points: 1 }), { "x-forwarded-for": ip }).then((r) => r.json() as Promise<{ result: { isError?: boolean; content: { text: string }[] } }>);
    assert.ok(!(await ask(1, "198.51.100.1")).result.isError);
    const second = await ask(2, "198.51.100.1");
    assert.equal(second.result.isError, true);
    assert.match(second.result.content[0]?.text ?? "", /429|rate|limit|busy/i);
    assert.ok(!(await ask(3, "198.51.100.2")).result.isError, "another address has its own budget");
    assert.equal(seen.length, 2, "refused calls never reach the API");
  } finally {
    await s.close();
  }
});

const initMsg = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } };

test("http: an ended session answers 404; batches only for clients older than 2025-06-18", async () => {
  const s = await start({ fetch: upstream([]) });
  try {
    const sid = (await s.post(initMsg)).headers.get("mcp-session-id")!;
    assert.ok(sid);
    assert.equal((await fetch(`${s.base}/`, { method: "DELETE", headers: { "mcp-session-id": sid } })).status, 204);
    const after = await s.post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-session-id": sid });
    assert.equal(after.status, 404);
    assert.match(await after.text(), /initialize/);
    assert.equal((await fetch(`${s.base}/`, { method: "DELETE", headers: { "mcp-session-id": sid } })).status, 404);
    const unknown = await s.post({ jsonrpc: "2.0", id: 3, method: "tools/list" }, { "mcp-session-id": "restarted-session-0001" });
    assert.equal(unknown.status, 200, "an id from before a restart is taken up again");
    const batch = [{ jsonrpc: "2.0", id: 4, method: "tools/list" }];
    assert.equal((await s.post(batch, { "mcp-protocol-version": "2025-11-25" })).status, 400);
    assert.equal((await s.post(batch, { "mcp-protocol-version": "2025-03-26" })).status, 200);
  } finally {
    await s.close();
  }
});

test("http: each session has its own API budget; the address and the total cap them all", async () => {
  const seen: Seen[] = [];
  const s = await start({ fetch: upstream(seen), apiPerMinutePerSession: 1, apiPerMinutePerClient: 2, apiPerMinuteTotal: 100, shareAnswers: false, sleep: async () => {} });
  try {
    const ip = { "x-forwarded-for": "198.51.100.7" };
    const open = async () => (await s.post(initMsg, ip)).headers.get("mcp-session-id")!;
    const ask = (id: number, sid: string) =>
      s.post(call(id, "get_chart", { chart: "hashrate", points: 1 }), { ...ip, "mcp-session-id": sid }).then((r) => r.json() as Promise<{ result: { isError?: boolean } }>);
    const a = await open();
    const b = await open();
    const c = await open();
    assert.ok(!(await ask(1, a)).result.isError);
    assert.equal((await ask(2, a)).result.isError, true, "session a used its budget");
    assert.ok(!(await ask(3, b)).result.isError, "session b has its own");
    assert.equal((await ask(4, c)).result.isError, true, "the address budget (2) is used up");
    assert.equal(seen.length, 2);
  } finally {
    await s.close();
  }
});

test("http: notifications/cancelled in its own POST stops the request it names", async () => {
  // An upstream that never answers, but stops when its call is aborted (as fetch does).
  const never: FetchLike = (_input, init) =>
    new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  const s = await start({ fetch: never, shareAnswers: false });
  try {
    const sid = (await s.post(initMsg)).headers.get("mcp-session-id")!;
    const started = Date.now();
    const pending = s.post(call(7, "get_chart", { chart: "hashrate", points: 1 }), { "mcp-session-id": sid });
    await new Promise((r) => setTimeout(r, 100));
    const cancel = await s.post({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7, reason: "user stop" } }, { "mcp-session-id": sid });
    assert.equal(cancel.status, 202);
    const res = await pending;
    assert.equal(res.status, 202, "a cancelled request gets no JSON-RPC answer");
    assert.ok(Date.now() - started < 5_000);
  } finally {
    await s.close();
  }
});
