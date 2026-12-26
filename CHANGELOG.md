# Changelog

## 0.8.5 (2026-12-26)

- **The fee advice was wrong, now it is right**: `network_status` gave `recommendedFeeNanoErgPerByte`, a
  rate per byte. For a usual transaction that came to about 0.00001 ERG, a hundred times less than Ergo
  nodes accept. The field is gone. `recommendedFee: { erg, nanoErg, note }` says what to pay for the
  whole transaction: 0.001 ERG whatever its size, and whether everything waiting fits in one block.
  `feeEstimate` (with `fee_erg`) already used that floor and is unchanged.

## 0.8.4 (2026-12-22)

- **Warnings in `search` and `explain_transaction`**: token hits, and tokens a transaction moved, minted
  or burned, carry the same `mark: { level, warning }` as in 0.8.3, with one note that counts them. In
  `explain_transaction` the note also covers addresses cut from `flows`. Answers without marked tokens
  are unchanged.

## 0.8.3 (2026-12-22)

- **Warnings on tokens**: `get_token`, `token_holders`, `token_transfers`, `token_market` and the tokens
  of `describe_address` carry `mark: { level, warning }` when ErgoScan marks the token: `lure` (the name
  links to an outside site or imitates a system notice, and 1,000 or more addresses hold it) or
  `caution` (the same signs with fewer holders, or a known token's name under another id). The warning
  is a plain sentence and does not repeat the site. `describe_address` adds a note that counts them.
  Tokens without a mark answer as before; so does every token when the API gives no marks.
- The list of marks (`/v1/tokens/marks`, also open to `api_call`) is read at most once in 10 minutes
  per connection.

## 0.8.2 (2026-12-21)

- **Token protocols by name**: `get_token` says the protocol's name ("it is the token of a known
  protocol (SigmaUSD)") instead of its id (`sigmausd`), and carries `protocolName` next to `protocol`,
  also for the other tokens with the same name. Names come from `/v1/platforms` (one call, cached for
  10 minutes, only when a token has a protocol); if that call fails the id is shown, as before.

## 0.8.1 (2026-12-21)

- **Protocols by name**: `explain_transaction` and every one-line meaning say the protocol's name
  ("Protocol upkeep (Rosen Pandora (test)) by …") instead of its id (`rosenpandora`). The name is the
  API's new `meaning.protocolName`; structured results carry `protocolName` next to `protocol`
  (`describe_address` recent rows only when the API gives one). Without the field the id is shown, as
  before. Cards show the name too.

## 0.8.0 (2026-12-18)

For investigations of money between addresses. Written after an agent profiled an exchange wallet
with 8 000 transactions: `address_transactions` gave 50 a page with no filters, so it downloaded the
whole history through the API instead (1 079 calls, 1.1 GB).

- **`address_counterparties`** (new): who an address deals with, from its newest transactions (up to
  1 000, or a height/time window): counts of received / sent / own transactions, ERG in and out, top
  senders and receivers (transactions, ERG, first and last time, ErgoScan names), addresses in a
  fifth or more of its transactions, and how many counterparties appear once. 500 transactions are
  5 API calls; `nextCall` reads older ones.
- **`common_counterparties`** (new): links between 2–10 addresses — transfers between them (from
  both histories, each transaction once), other
  addresses that deal with two or more of them, and with `match` which addresses of a list (oracle
  operators, known wallets, up to 100) are among their counterparties.
- **`address_transactions` filters**: `direction` (in / out / self), `counterparty`, `min_erg`,
  `token_id`. A filtered call reads up to 500 transactions in pages of 100, stops when `limit` are
  found, and says where to go on (`scanned`, `nextCall`); items carry `from` / `to`.
- These read ErgoScan's short address card (100 transactions in about 70 KB). It lists at most two
  other addresses per side of a transaction; the answers say so.
- `api_call` names `/api/v1/tokens/search?query=` for token search and `concise=true` for long address
  histories.

## 0.7.0 (2026-12-18)

For contract and protocol work. Written after a long investigation of Rosen bridge watcher boxes
through this server, which had to fall back to raw API calls for boxes, registers and box chains.

- **`get_transaction`** (new): a transaction box by box — every input, data input and output in order
  (`INPUTS(0)`, `OUTPUTS(1)`…) with box id, owner, ERG, tokens, registers R4–R9 (`type`, `value`; raw
  hex with `raw_registers`), the transaction that created each input and the one that spent each
  output. Each address is listed once under `addresses` (key, wallet / contract / miner fee, ErgoScan
  name) and boxes point to it by key, so a 40-box Rosen transaction is about 38 000 characters instead
  of 630 000 in the API. Decompiled scripts once per contract with `include_scripts`. Pages with
  `side`, `limit`, `offset`.
- **`trace_box`** (new): one contract box (a pool, a bank, an order, a watcher's collateral) followed
  forward or backward through the transactions that changed it, with what changed at each step (ERG,
  token amounts, registers, owner). Where the chain ends it says who got the box's ERG and tokens
  (`wentTo`), or where it came from (`cameFrom`). `follow: "token"` follows a state NFT across
  contract changes. Up to 20 steps a call, then `nextCall`.
- **`find_boxes` filters**: `register` + `register_contains` keep boxes whose register holds a value
  (a watcher id, a public key, a pool or order id), `token` keeps boxes that also hold a token. A
  filtered call scans up to 500 boxes in pages of 100 and says where to go on.
- **`address_transactions` window**: `from_height` / `to_height`, or `from_time` / `to_time` in UTC
  (turned into block heights). Within a window the total is not shown: the API counts a slow window as
  the whole history.
- **`api_call`** leaves out decompiled scripts (`ergoTreeScript`, `ergoTreeConstants`) unless
  `include_scripts` is true — they were two thirds of a transaction's size. A very long answer now
  stays valid JSON: its longest lists keep their first items and `cut` says which (`"inputs": "9 of
  35"`), instead of the first 60 000 characters of broken JSON.
- `token_holders` says it works for a protocol's service tokens and state NFTs too.
- `find_boxes` with an address given as `ergo_tree` says to use `by: "address"`.
- Server instructions: whether an address owes storage rent → `describe_address` (`storage_rent` is for
  one box or the boxes due soonest). Checked with repeated model runs: the new tools did not pull
  questions away from `inspect_contract`, `trace_funds` or `describe_address`.

## 0.6.6 (2026-12-18)

- **`network_status` answers "will my transaction go through with this fee"**: with `fee_erg` (and
  `tx_bytes` when known) it adds `feeEstimate` — blocks and seconds until a transaction paying that fee
  should confirm, how much of the mempool is ahead of it and how much a block holds. A fee below
  0.001 ERG, the least Ergo nodes take into their mempool by default, is called out as such.
- Cards: ChatGPT's `openai/widgetDomain` (https://ergoscan.me) and `openai/widgetCSP` (links may only
  open ergoscan.me pages), as ChatGPT asks of apps with cards. `ui.domain` stays unset, since other
  hosts read it as the sandbox origin.
- `--http`: `ERGOSCAN_MCP_OPENAI_CHALLENGE_FILE` serves ChatGPT's domain-check token at
  `/.well-known/openai-apps-challenge` (read on each request; 404 without a file).

## 0.6.5 (2026-12-18)

- `rosen_transfers` with `stake1…`: the summary speaks of the wallet's addresses ("the 3 addresses of
  Cardano wallet stake1…") instead of "the other 2" next to the stake address.

## 0.6.4 (2026-12-18)

- **`rosen_transfers` finds a transfer by address**: `address` lists every transfer from or to one
  address on any chain of the bridge — Cardano, Ethereum/BNB, Bitcoin, Firo, Handshake or Ergo. A
  Cardano address also covers the other addresses of its wallet (same stake key), and `stake1…` covers
  the whole wallet. The answer says what was matched (`match`) and links to
  `https://ergoscan.me/rosen?address=…`.
- Hosted cache: an answer with non-Latin-1 text (a Cyrillic or Chinese token name, an emoji) now
  counts two bytes a character, as the engine keeps it, so the 64 MB limit holds.

## 0.6.3 (2026-12-18)

- Privacy policy and terms of use: https://ergoscan.me/privacy and https://ergoscan.me/terms, linked
  from the mcp.ergoscan.me page, llms.txt and the README (contact hello@ergodex.io).
- llms.txt and the server banner no longer call the whole server "read-only": it reads the chain and
  never sends a transaction; only `report_problem` writes, a short note to the team.

## 0.6.2 (2026-12-18)

- **Token card: one look for every holder row.** Each row shows the amount and, when the emission is
  known, the exact share of it (`>99.99 %`, `<0.01 %`). Before, the API's share rounded to 2 dp made a
  99.998 % holder read "100 %" while the other rows showed amounts only.

## 0.6.1 (2026-12-18)

- **Honest tool hints.** `report_problem` sends a short note to the ErgoScan team, so it is now marked
  `readOnlyHint: false` and `idempotentHint: false` (still not destructive). Every other tool stays
  read-only. The server instructions, `/llms.txt` and this README say the same.
- **`.mcp.json`** at the repository root with the hosted endpoint, for directories that read it.

## 0.6.0 (2026-12-18)

Compared with other explorers' MCP servers, point by point.

- **Typed results.** Every tool lists an `outputSchema` and returns `structuredContent` (the same
  object as the text). The schemas describe each field and require none, so a validating client never
  rejects a real answer; checked with the official TypeScript SDK on all 24 tools. The text stays the
  same object as JSON for every client (some pass only the text to the model).
- **Cards (MCP Apps).** `explain_transaction`, `describe_address` and `get_token` name a `ui://` card
  (`_meta.ui.resourceUri`, and `openai/outputTemplate` for ChatGPT): who gained and lost, balance and
  tokens, price and holders. One self-contained page, host theme, no outside requests, data as text
  only, links only to ergoscan.me.
- **Resources.** `ergoscan://guide` (which tool for what) and four reference pages from the ErgoScan
  skills (Ergo basics, the API, site links, transaction meanings). `resources/read` also in 2026-07-28.
- **New tools** (16 → 24): `token_transfers` (transfers, swaps, mints and burns of a token),
  `token_market` (price and the DEX pools, up to the 40 deepest), `inspect_contract` (decompiled script and constants of an
  address, box or ErgoTree), `find_boxes` (by token, address, ErgoTree or template hash), `nfts`
  (held by an address, search, collections), `storage_rent` (one box, or the boxes due soonest),
  `api_call` (any public GET of the API: its OpenAPI list and the Explorer API paths, under `/v1` or
  `/api/v1`, the latter in the Explorer shape; never ops, the live stream, media or GraphQL),
  `report_problem` (to the team on mcp.ergoscan.me; a GitHub issue link when run yourself).
- `get_block` finds a block by date (`at`: the first block at or after a UTC time, 2–3 reads).
- `describe_address` reads its four documents at once and adds `firstFunder` (who sent the first
  coins, for addresses up to 5,000 transactions) and `pending` (ids of waiting transactions).
- Paged tools return `nextCall`, the exact call for the next page.
- Argument conflicts ("give one of…") are `invalid_arguments` tool errors the model can fix.
- **Hosted speed.** `ERGOSCAN_MCP_API_GAP_MS` sets the gap between a chat's API calls (mcp.ergoscan.me
  reads its own API: 0) and `ERGOSCAN_MCP_API_CONCURRENCY` caps API calls at once for the whole
  server. Before, a chat waited 0.5 s between calls even inside one tool.
- `ERGOSCAN_MCP_REPORTS=1` takes `report_problem` reports as `report` log lines (3 an hour per
  chat, 10 per address, 30 in all); `api_call` has a budget of its own (`ERGOSCAN_MCP_API_CALL_PER_MIN`,
  60 a minute per chat, five times that per address; IPv6 addresses count by their /64).
- The API concurrency gate hands a freed slot straight to the next waiting call, and a waiting call
  that is cancelled or runs out of time leaves the line.
- The Api can POST (only `/v1/ergotree/convert`, for `inspect_contract`).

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
