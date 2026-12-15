import assert from "node:assert/strict";
import { test } from "node:test";
import { McpServer } from "../src/server.js";

// A few real calls to api.ergoscan.me; only with ERGOSCAN_LIVE=1 (npm run test:live).
const live = process.env.ERGOSCAN_LIVE === "1";

async function call(s: McpServer, id: number, name: string, args: unknown) {
  const r = (await s.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })) as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  assert.notEqual(r.result.isError, true, r.result.content[0]!.text);
  return JSON.parse(r.result.content[0]!.text) as Record<string, unknown>;
}

test("live: network status, a recent transaction explained, its block", { skip: !live, timeout: 120_000 }, async () => {
  const s = new McpServer({ log: () => {} });
  const net = await call(s, 1, "network_status", {});
  assert.ok(typeof net.height === "number" && net.height > 1_900_000);
  const page = (await s.api.get("/v1/transactions/recent", { limit: 1 })) as { items: { id: string; inclusionHeight: number }[] };
  const tx = page.items[0]!;
  const ex = await call(s, 2, "explain_transaction", { tx_id: tx.id });
  assert.equal(ex.id, tx.id);
  assert.ok((ex.meaning as { line?: string } | null)?.line, "meaning line");
  const block = await call(s, 3, "get_block", { block: String(tx.inclusionHeight), transactions: 3 });
  assert.equal(block.height, tx.inclusionHeight);
  const chart = await call(s, 4, "get_chart", { chart: "hashrate", points: 2 });
  assert.match(String(chart.unit), /H\/s$/);
});
