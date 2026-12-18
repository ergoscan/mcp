import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheTtlMs, memoryBytes, ResponseCache } from "../src/cache.js";

test("cache: fresh answers are served until they expire; the oldest goes first when full", async () => {
  let now = 0;
  const c = new ResponseCache({ maxBytes: 80, now: () => now });
  c.store("https://a/v1/tokens/x", "0123456789", 1000);
  assert.equal(c.fresh("https://a/v1/tokens/x"), "0123456789");
  now = 1000;
  assert.equal(c.fresh("https://a/v1/tokens/x"), undefined);
  for (let i = 0; i < 9; i++) c.store(`k${i}`, "0123456789", 5000);
  assert.equal(c.fresh("k0"), undefined, "evicted");
  assert.equal(c.fresh("k8"), "0123456789");
  assert.ok(c.info().bytes <= 80);
});

test("cache: calls running at the same time are joined; failures are not kept", async () => {
  const c = new ResponseCache();
  let done!: (t: string) => void;
  c.track("https://a/v1/tokens/u", new Promise<string>((r) => (done = r)));
  const joined = c.running("https://a/v1/tokens/u");
  assert.ok(joined);
  done("x");
  assert.equal(await joined, "x");
  await Promise.resolve();
  assert.equal(c.fresh("https://a/v1/tokens/u"), "x");
  const failing = Promise.reject(new Error("no"));
  c.track("v", failing);
  await failing.catch(() => {});
  await Promise.resolve();
  assert.equal(c.fresh("v"), undefined);
  assert.equal(c.running("v"), undefined);
});

test("cache: live data stays fresh for seconds, chain history for minutes", () => {
  assert.equal(cacheTtlMs("https://api.ergoscan.me/v1/mempool"), 5_000);
  assert.equal(cacheTtlMs("https://api.ergoscan.me/v1/tokens/abc/holders?limit=5"), 120_000);
  assert.equal(cacheTtlMs("https://api.ergoscan.me/v1/stats"), 60_000);
  assert.equal(cacheTtlMs("https://api.ergoscan.me/v1/stats/hashrate?res=week"), 120_000);
  assert.equal(cacheTtlMs("not a url"), 0);
});

test("cache: a non-Latin-1 answer counts two bytes a character, as V8 keeps it (0.6.4)", () => {
  assert.equal(memoryBytes("abcé"), 4);
  assert.equal(memoryBytes("Эрго"), 8);
  assert.equal(memoryBytes("a🙂"), 6);
  const c = new ResponseCache({ maxBytes: 160, now: () => 0 });
  c.store("https://a/v1/tokens/ru", "Токен-0123", 1000);
  assert.equal(c.info().bytes, 20);
  c.store("https://a/v1/tokens/ru", "plain-0123", 1000);
  assert.equal(c.info().bytes, 10, "the replaced answer gives its own size back");
  c.store("https://a/v1/tokens/big", "Ы".repeat(15), 1000);
  assert.equal(c.fresh("https://a/v1/tokens/big"), undefined, "over an eighth of the cache in memory");
});
