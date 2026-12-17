# Changelog

## 0.5.3 (2026-12-17)

- The page at mcp.ergoscan.me and `/llms.txt` link to the server's Glama connector, an independent
  score of the tools and uptime: https://glama.ai/mcp/connectors/io.github.ergoscan/mcp. A plain link,
  no third-party image on the page. Nothing else changed.

## 0.5.2 (2026-12-16)

- The page at mcp.ergoscan.me groups the tools by topic (transactions and addresses, tokens, network,
  DeFi/oracles/bridge) with one plain line each, and shows the four prompts and the limits.
- `GET /llms.txt`: the same facts as plain text for AI agents and crawlers (tools, prompts, how to
  connect, limits, links). Built from the same list as the page; a test keeps every tool on both.

## 0.5.1 (2026-12-16)

- The server instructions name the four tools added in 0.5.0 (holders, DeFi, oracles, Rosen), so
  assistants pick them without reading every description.
- README, npm and MCP Registry descriptions list everything the server can do; the page at
  mcp.ergoscan.me says it too and has one more example question.
- First release published from GitHub (npm trusted publishing), no token.

## 0.5.0 (2026-12-16)

- New tools: `token_holders` (page by page, owner names, exact shares), `defi_overview` (DEX venues
  and pools, protocols, the SigmaUSD bank), `oracle_pools` (ERG/USD v1 and v2, gold; operators),
  `rosen_transfers` (latest bridge transfers with USD value and watchers).
- `search` finds the known addresses of an owner by name ("KuCoin", "Rosen", "SigmaUSD") with
  their ERG balance.
- `get_token`: top holders with owner names; look-alike tokens with holders, first height and
  protocol, and `whyThisOne`.
- `explain_transaction`: flow rows carry ErgoScan's name of the address (exchange, pool, bridge);
  `meaning` without the raw copy and empty fields.
- `get_chart`: titles and a one-line meaning for all 32 charts, names for event marks.
- `trace_funds`: `params` and `limits` use the tool's argument names (`per_tx`, `max_calls`…) and
  say which argument to raise; the description says to call it directly.
- Prompts: `explain-transaction`, `check-address`, `follow-the-money`, `ergo-today`.
- MCP 2026-07-28 next to 2025-11-25…2024-11-05: `server/discover`, stateless requests with the
  version in `_meta`, `resultType`, `ttlMs`/`cacheScope`, `Mcp-Method`/`Mcp-Name` checks (400
  -32020), unknown versions 400 -32022 with the supported list, unknown methods 404. Tested with the
  official TypeScript SDK 2.5.0 (`auto` and pinned, HTTP and stdio) and 1.32.2.
- HTTP on loopback refuses other Host names and foreign web pages (DNS rebinding);
  `ERGOSCAN_MCP_ALLOWED_HOSTS` names the public host behind a proxy.
- An API answer that says the data is not ready is never cached and is reported as a retryable error.

## 0.4.0 (2026-12-16)

- `rich_list`: the share is of the total supply (97,739,924 ERG), the same for any page size, and
  owners have names and a kind (exchange, bridge, protocol…). The API's `/v1/richlist` was fixed for
  this; before, the share was of the returned page and labels were empty.
- Token `amount` means the same in every tool: scaled by the token's decimals. `describe_address` and
  `explain_transaction` add `amountRaw` (base units) and `rawUnits: true` when decimals are unknown.
- Long results no longer dead-end: `describe_address` lists 25 tokens by default (`tokens`, up to
  300), `explain_transaction` 30 flows (`flows`, up to 200) with the rest summed up; a too-large
  result names the argument to change.
- Errors carry `code`, `retryable` and a `hint` with the next step, and show the public API URL.
- Ids and addresses pasted as ergoscan.me links (or with spaces) are accepted; format errors say what
  was expected.
- Hosted server: an API budget per chat (session) on top of the per-address and total ones; an ended
  session answers 404; `notifications/cancelled` stops the request over HTTP; JSON-RPC batches only
  for clients older than 2025-06-18.
- mcp.ergoscan.me: current connect steps (Claude, ChatGPT, Grok Build, VS Code, Gemini CLI),
  one-click buttons, copy buttons, phone layout.
- CI on Node 18, 22 and 24.

## 0.3.0 (2026-12-16)

- Hosted server: a session per chat with its own queue, a shared cache of API answers, budgets of its
  own, a page for browsers and link previews, icons and website in `server.json`.

## 0.2.0 (2026-12-16)

- MCP over HTTP (`--http`), hosted at https://mcp.ergoscan.me.

## 0.1.0 (2026-12-16)

- First release: 12 read-only tools over stdio.
