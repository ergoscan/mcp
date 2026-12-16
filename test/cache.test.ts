import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheTtlMs, ResponseCache } from "../src/cache.js";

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
