# Changelog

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
