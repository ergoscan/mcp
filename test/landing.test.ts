// 0.5.2 (16 Dec 2026): the page and /llms.txt say what every tool and prompt does, from the same list.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { serveHttp } from "../src/http.js";
import { GLAMA_URL, landingHtml, llmsText, TOOL_GROUPS } from "../src/landing.js";
import { listPrompts } from "../src/prompts.js";
import { TOOLS } from "../src/tools/index.js";

test("landing: every tool is in exactly one group, with a line for people", () => {
  const grouped = TOOL_GROUPS.flatMap((g) => g.tools.map(([n]) => n));
  assert.deepEqual([...grouped].sort(), TOOLS.map((t) => t.name).sort());
  assert.equal(new Set(grouped).size, grouped.length);
  for (const g of TOOL_GROUPS) for (const [n, d] of g.tools) assert.ok(d.length > 30 && d.length < 120, `${n}: ${d.length}`);
});

test("landing and llms.txt name every tool and prompt", () => {
  const page = landingHtml();
  const text = llmsText();
  for (const t of TOOLS) {
    assert.ok(page.includes(`<code>${t.name}</code>`), t.name);
    assert.ok(text.includes(`\`${t.name}\``), t.name);
  }
  for (const p of listPrompts().prompts) {
    assert.ok(page.includes(`<code>${p.name}</code>`), p.name);
    assert.ok(text.includes(`\`${p.name}\``), p.name);
  }
  assert.match(page, new RegExp(`<h2>${TOOLS.length} tools</h2>`));
  assert.match(text, /^# ErgoScan MCP server\n\n> /);
});

test("landing and llms.txt link back to the Glama connector (awesome-remote-mcp-servers rule)", () => {
  assert.equal(GLAMA_URL, "https://glama.ai/mcp/connectors/io.github.ergoscan/mcp");
  assert.ok(landingHtml().includes(`<a href="${GLAMA_URL}">`));
  assert.ok(llmsText().includes(GLAMA_URL));
  assert.ok(!landingHtml().includes("badges/score.svg"), "no third-party image on our page");
});

test("http: /llms.txt is plain text for GET, refused for a foreign Host, absent for POST", async () => {
  const http = await serveHttp({ port: 0, minIntervalMs: 0, log: () => {}, fetch: (async () => new Response("{}")) as never });
  const { port } = http.address() as AddressInfo;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/llms.txt`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /text\/plain/);
    assert.ok((await r.text()).includes("rosen_transfers"));
    const head = await fetch(`http://127.0.0.1:${port}/llms.txt`, { method: "HEAD" });
    assert.equal(head.status, 200);
    const post = await fetch(`http://127.0.0.1:${port}/llms.txt`, { method: "POST", body: "{}" });
    assert.equal(post.status, 404);
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve, reject) => {
      const q = request({ host: "127.0.0.1", port, path: "/llms.txt", headers: { host: "evil.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      q.on("error", reject);
      q.end();
    });
    assert.equal(status, 403);
  } finally {
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  }
});
