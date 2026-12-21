// Offline tests for describeAddress (no network).
// 1. Real responses recorded from api.ergoscan.me in test/fixtures-address, trimmed; `expected` in each
//    file is what address_report.py printed for exactly those responses: same keys, order and values.
// 2. Cases ported from the skill's tests/test_address_report.py, plus input and option edge cases.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import { Api, ApiError } from "../src/api.js";
import type { FetchLike } from "../src/api.js";
import { describeAddress as describeAddressNow, type DescribeAddressOptions } from "../src/tools/describe-address.js";

// These tests hold the report to address_report.py, which has no first-funder lookup (0.6.0 adds it; see fixes-0.6).
const describeAddress = (api: Api, address: string, opts: DescribeAddressOptions = {}) => describeAddressNow(api, address, { additions: false, ...opts });

type Reply = { status?: number; body: unknown };
type Routes = Record<string, Reply>;

const BASE = "https://api.ergoscan.me";

/** Api over a fake fetch: answers from `routes` by path+query, 404 otherwise; logs every request. */
function fakeApi(routes: Routes | ((path: string) => Reply | undefined)): { api: Api; log: string[] } {
  const log: string[] = [];
  const fetch: FetchLike = async (input) => {
    const path = input.slice(BASE.length);
    log.push(path);
    const reply = typeof routes === "function" ? routes(path) : routes[path];
    const status = reply?.status ?? (reply ? 200 : 404);
    const text = JSON.stringify(reply ? reply.body : { error: "not_found" });
    return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: async () => text };
  };
  return { api: new Api({ baseUrl: BASE, fetch, minIntervalMs: 0, sleep: async () => {} }), log };
}

// ── 1. Recorded responses ──

interface Fixture {
  about: string;
  address: string;
  options: { txs: number; tokenLookups: number };
  responses: Routes;
  expected?: Record<string, unknown>;
  expectedError?: { error: string; status: number; url: string };
}

const DIR = new URL("../../test/fixtures-address/", import.meta.url);
const FIXTURES = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();

test("fixtures are present", () => {
  assert.ok(FIXTURES.length >= 5, `found ${FIXTURES.length} fixtures in ${DIR.pathname}`);
});

for (const file of FIXTURES) {
  const fx = JSON.parse(readFileSync(new URL(file, DIR), "utf8")) as Fixture;
  test(`recorded ${file}: same JSON as address_report.py (${fx.about})`, async () => {
    const { api, log } = fakeApi(fx.responses);
    if (fx.expectedError) {
      await assert.rejects(describeAddress(api, fx.address, fx.options), (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.deepEqual(error.asJson(), fx.expectedError);
        return true;
      });
      return;
    }
    const out = await describeAddress(api, fx.address, fx.options);
    assert.deepEqual(out, fx.expected);
    // Key order too (Python dicts keep insertion order).
    assert.equal(JSON.stringify(out), JSON.stringify(fx.expected));
    // Calls in the script's order, each recorded answer used once.
    assert.deepEqual(log, Object.keys(fx.responses));
  });
}

test("recorded: exact amounts above 2^53 and from token decimals", async () => {
  const big = JSON.parse(readFileSync(new URL("big-balance.json", DIR), "utf8")) as Fixture;
  const out = (await describeAddress(fakeApi(big.responses).api, big.address, big.options)) as any;
  assert.equal(out.balance.confirmedNanoErg, "12986574336000000");
  assert.equal(out.balance.confirmedErg, "12986574.336");

  const w = JSON.parse(readFileSync(new URL("wallet-tokens.json", DIR), "utf8")) as Fixture;
  const r = (await describeAddress(fakeApi(w.responses).api, w.address, w.options)) as any;
  const byName = (name: string) => r.tokens.find((t: any) => t.name === name);
  assert.equal(byName("Singleton Tracking Token").display, "0.000000001");
  assert.equal(byName("EGIO").display, "0.7198");
  // Named first (case-insensitive, by code point: emoji after letters), unnamed last.
  assert.equal(r.tokens[0].name, "$Lambo");
  assert.equal(r.tokens.at(-1).name, null);
  assert.deepEqual(r.tokens.slice(-3, -1).map((t: any) => t.name), ["🍆💦", "🚬"]);
});

// ── 2. Ported from tests/test_address_report.py ──

const ADDR = "9hY16vzHmmfyVBwKeFGHvb2bMFsG94A1u7To1QWtUokACyFVENQ";
const SIGUSD = "03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04";
const UNNAMED = "ab".repeat(32);

function answers(txs = 3): Routes {
  return {
    [`/v1/addresses/${ADDR}/balance/total`]: {
      body: {
        confirmed: {
          nanoErgs: "1234500000",
          tokens: [
            { tokenId: UNNAMED, amount: "7", decimals: null, name: null },
            { tokenId: SIGUSD, amount: "1050", decimals: 2, name: "SigUSD" },
          ],
        },
        unconfirmed: { nanoErgs: "0", tokens: [] },
        truncated: false,
      },
    },
    [`/v1/addresses/${ADDR}?activity=0`]: {
      body: { name: null, firstTs: 1642130814000, lastTs: 1692896144000, mempoolTxs: [], pagination: { txs: { total: 419 } } },
    },
    [`/v1/addresses/${ADDR}/transactions?limit=${txs}`]: {
      body: {
        items: [
          { id: "11".repeat(32), inclusionHeight: 1, timestamp: 1692896144000, meaning: { action: "send", conf: "flow" } },
          { id: "22".repeat(32), inclusionHeight: 1, timestamp: 1692894435000, meaning: { action: "swap", protocol: "ergodex" } },
          { id: "33".repeat(32), inclusionHeight: 1, timestamp: 1692894435000 },
        ],
        truncated: true,
      },
    },
    [`/v1/addresses/${ADDR}/rent-due`]: { body: { blocksUntilRent: 1440 } },
    [`/v1/tokens/${UNNAMED}?market=0`]: { body: { name: "Mystery", decimals: 1 } },
  };
}

async function report(routes: Routes, opts: { txs?: number; tokenLookups?: number } = { txs: 3 }, address = ADDR) {
  return (await describeAddress(fakeApi(routes).api, address, opts)) as any;
}

test("balance is exact", async () => {
  const r = await report(answers());
  assert.equal(r.balance.confirmedErg, "1.2345");
  assert.equal(r.balance.confirmedNanoErg, "1234500000");
  assert.equal(r.balance.tokenCount, 2);
});

test("tokens named and formatted", async () => {
  const r = await report(answers());
  const byId = Object.fromEntries(r.tokens.map((t: any) => [t.tokenId, t]));
  assert.equal(byId[SIGUSD].display, "10.5");
  assert.equal(byId[UNNAMED].name, "Mystery");
  assert.equal(byId[UNNAMED].display, "0.7");
  assert.equal(r.tokenLookups, 1);
  assert.equal(r.apiCalls, 5);
});

test("no lookups keeps raw units", async () => {
  const r = await report(answers(), { txs: 3, tokenLookups: 0 });
  const unnamed = r.tokens.find((t: any) => t.tokenId === UNNAMED);
  assert.equal(unnamed.name, null);
  assert.equal(unnamed.display, "7");
  assert.deepEqual(r.notes, [
    "1 more token(s) without a name were not looked up.",
    "1 token(s) with unknown decimals are shown in raw units.",
  ]);
  assert.equal(r.apiCalls, 4);
});

test("history truncated flag is not a warning", async () => {
  assert.deepEqual((await report(answers())).notes, []);
});

test("actions and rent", async () => {
  const r = await report(answers());
  assert.deepEqual(r.activity.recentActions, { send: 1, swap: 1 });
  assert.equal(r.activity.txCount, 419);
  assert.equal(r.activity.firstSeen, "2022-01-14T03:26:54Z");
  assert.equal(r.storageRent.daysUntilRent, 2);
  assert.equal(r.storageRent.meaning, "due within 90 days");
  assert.equal(r.recent[0].confidence, "flow");
  assert.equal(r.recent[1].confidence, "exact");
  assert.equal(r.recent[1].protocol, "ergodex");
  assert.equal(r.recent[2].action, null);
  assert.equal(r.recent[2].confidence, null);
  assert.equal(r.recent[0].time, "2023-08-24T16:55:44Z");
});

test("recent rows carry the protocol's name only when the API gives one (0.8.1)", async () => {
  const routes = answers();
  const items = (routes[`/v1/addresses/${ADDR}/transactions?limit=3`]!.body as { items: { meaning?: unknown }[] }).items;
  items[1]!.meaning = { action: "swap", protocol: "ergodex", protocolName: "ErgoDex" };
  const r = await report(routes);
  assert.deepEqual(Object.keys(r.recent[1]), ["id", "height", "time", "action", "protocol", "protocolName", "confidence", "link"]);
  assert.equal(r.recent[1].protocolName, "ErgoDex");
  assert.equal(Object.hasOwn(r.recent[0], "protocolName"), false);
});

test("wallet kind and links", async () => {
  const r = await report(answers());
  assert.equal(r.kind, "wallet");
  assert.equal(r.links.address, `https://ergoscan.me/address/${ADDR}`);
  assert.equal(r.links.api, `${BASE}/v1/addresses/${ADDR}`);
});

test("exchange category and historical tag", async () => {
  const routes = answers();
  routes[`/v1/addresses/${ADDR}?activity=0`] = {
    body: {
      ...(routes[`/v1/addresses/${ADDR}?activity=0`]!.body as object),
      name: {
        name: "Old Ex hot",
        kind: "wallet",
        project: { name: "Old Ex", category: "exchange" },
        current: false,
        until: "2024-01-01",
        fileUrl: "https://example.org/labels.json",
      },
    },
  };
  const r = await report(routes);
  assert.deepEqual(r.tag, {
    name: "Old Ex hot",
    kind: "wallet",
    project: "Old Ex",
    category: "exchange",
    current: false,
    until: "2024-01-01",
    source: "https://example.org/labels.json",
  });
  assert.deepEqual(r.notes, [`The tag 'Old Ex hot' is historical (until 2024-01-01): say "was tagged as".`]);
});

test("never used address", async () => {
  const empty = "9g2GcDempty";
  const r = await report(
    {
      [`/v1/addresses/${empty}/balance/total`]: {
        body: { confirmed: { nanoErgs: "0", tokens: [] }, unconfirmed: { nanoErgs: "0", tokens: [] } },
      },
      [`/v1/addresses/${empty}?activity=0`]: { body: { name: null, firstTs: null, lastTs: null, pagination: { txs: { total: 0 } } } },
      [`/v1/addresses/${empty}/transactions?limit=3`]: { body: { items: [] } },
      [`/v1/addresses/${empty}/rent-due`]: { body: { blocksUntilRent: null } },
    },
    { txs: 3 },
    empty,
  );
  assert.ok(r.notes.some((n: string) => n.includes("never appeared")));
  assert.equal(r.kind, "contract or script address");
  assert.equal(r.activity.firstSeen, null);
  assert.equal(r.storageRent.meaning, "nothing due within 90 days");
});

// ── 3. Inputs, options and Python details ──

test("bad text throws before any call; spaces around an address are dropped", async () => {
  for (const bad of ["abc-def", "", "   ", "9hY16v zHm", "café"]) {
    const { api, log } = fakeApi(answers());
    await assert.rejects(describeAddress(api, bad), /an Ergo address is base58 text/);
    assert.deepEqual(log, []);
  }
  const { api } = fakeApi(answers(10));
  const r = (await describeAddress(api, `  ${ADDR}\n`)) as any;
  assert.equal(r.address, ADDR);
});

test("defaults and limits: txs 10 by default, clamped to 0..100; tokenLookups at least 0", async () => {
  const seen = async (opts: { txs?: number; tokenLookups?: number }) => {
    const { api, log } = fakeApi((path) => answers(10)[path.replace(/limit=\d+/, "limit=10")]);
    const r = (await describeAddress(api, ADDR, opts)) as any;
    return { log, r };
  };
  assert.ok((await seen({})).log.includes(`/v1/addresses/${ADDR}/transactions?limit=10`));
  assert.ok((await seen({ txs: 500 })).log.includes(`/v1/addresses/${ADDR}/transactions?limit=100`));
  const none = await seen({ txs: -3, tokenLookups: -1 });
  assert.equal(none.log.length, 3);
  assert.ok(!none.log.some((p) => p.includes("/transactions") || p.startsWith("/v1/tokens/")));
  assert.deepEqual(none.r.recent, []);
  assert.deepEqual(none.r.activity.recentActions, {});
  assert.equal(none.r.tokenLookups, 0);
  await assert.rejects(describeAddress(fakeApi(answers()).api, ADDR, { txs: 2.5 }), /txs must be an integer/);
});

test("a failed token lookup is skipped; a failed main call throws", async () => {
  const routes = answers();
  delete routes[`/v1/tokens/${UNNAMED}?market=0`];
  const r = await report(routes);
  assert.equal(r.tokenLookups, 1);
  assert.equal(r.tokens.find((t: any) => t.tokenId === UNNAMED).name, null);
  assert.deepEqual(r.notes, ["1 token(s) with unknown decimals are shown in raw units."]);

  const noRent = answers();
  delete noRent[`/v1/addresses/${ADDR}/rent-due`];
  await assert.rejects(report(noRent), (e: unknown) => e instanceof ApiError && e.status === 404);
});

test("an aborted call rejects with the abort reason", async () => {
  const { api, log } = fakeApi(answers());
  const controller = new AbortController();
  controller.abort(new Error("stop"));
  await assert.rejects(describeAddress(api, ADDR, { signal: controller.signal }), /stop/);
  assert.deepEqual(log, []);
});

test("rent days: round(x, 1) as Python, exact ties to even", async () => {
  const days = async (blocks: unknown) => {
    const routes = answers();
    routes[`/v1/addresses/${ADDR}/rent-due`] = { body: { blocksUntilRent: blocks } };
    return (await report(routes)).storageRent;
  };
  assert.equal((await days(180)).daysUntilRent, 0.2); // 0.25
  assert.equal((await days(540)).daysUntilRent, 0.8); // 0.75
  assert.equal((await days(36)).daysUntilRent, 0.1); // 0.05 is slightly above the tie
  assert.equal((await days(108)).daysUntilRent, 0.1); // 0.15 is slightly below
  assert.equal((await days(16520)).daysUntilRent, 22.9);
  assert.deepEqual(await days(0), { blocksUntilRent: 0, daysUntilRent: 0, meaning: "the oldest box is already due" });
});

test("recent actions by count, ties in first-seen order; tag name quoted like Python repr", async () => {
  const routes = answers(5);
  const meaning = (action: string) => ({ id: action.padEnd(64, "0"), meaning: { action } });
  routes[`/v1/addresses/${ADDR}/transactions?limit=5`] = {
    body: { items: [meaning("b"), meaning("a"), meaning("c"), meaning("a"), meaning("c")] },
  };
  routes[`/v1/addresses/${ADDR}?activity=0`] = {
    body: { name: { name: "O'Brien\npool", current: false, until: null }, pagination: { txs: { total: 5 } } },
  };
  const r = await report(routes, { txs: 5 });
  assert.equal(JSON.stringify(r.activity.recentActions), '{"a":2,"c":2,"b":1}');
  assert.equal(r.recent[0].confidence, "exact");
  assert.equal(r.tag.project, null);
  assert.deepEqual(r.notes, [`The tag "O'Brien\\npool" is historical (until None): say "was tagged as".`]);
});

test("pending tokens use the names looked up for confirmed ones", async () => {
  const routes = answers();
  const balance = routes[`/v1/addresses/${ADDR}/balance/total`]!.body as any;
  balance.unconfirmed = { nanoErgs: "-2500000", tokens: [{ tokenId: UNNAMED, amount: "-3" }] };
  balance.truncated = true;
  const r = await report(routes);
  assert.equal(r.balance.pendingErg, "-0.0025");
  assert.deepEqual(r.pendingTokens, [
    { tokenId: UNNAMED, name: "Mystery", decimals: 1, amount: "-3", display: "-0.3", link: `https://ergoscan.me/token/${UNNAMED}` },
  ]);
  assert.deepEqual(r.notes, ["The token list of this address was cut by the API: the token count may be higher."]);
});

test("apiCalls counts this report's requests only, also when the Api is shared", async () => {
  const { api, log } = fakeApi(answers());
  const [a, b] = (await Promise.all([describeAddress(api, ADDR, { txs: 3 }), describeAddress(api, ADDR, { txs: 3 })])) as any[];
  assert.equal(a.apiCalls, 5);
  assert.equal(b.apiCalls, 5);
  assert.equal(log.length, 10);
});
