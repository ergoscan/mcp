# ErgoScan MCP server

[![npm](https://img.shields.io/npm/v/ergoscan-mcp)](https://www.npmjs.com/package/ergoscan-mcp) [![ErgoScan MCP server on Glama](https://glama.ai/mcp/servers/ergoscan/mcp/badges/score.svg)](https://glama.ai/mcp/servers/ergoscan/mcp) [![ErgoScan MCP connector on Glama](https://glama.ai/mcp/connectors/io.github.ergoscan/mcp/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.ergoscan/mcp)

Let an AI agent read the [Ergo](https://ergoplatform.org) blockchain. Ask it what a transaction did,
who owns an address, where a payment went, or how the network is doing, and it answers from live
data with links to [ergoscan.me](https://ergoscan.me).

- **28 tools, all read-only except `report_problem`** (it sends a short note to the team): explain a transaction in plain words, describe an address (with its first
  funder), who an address deals with and how several addresses are linked, trace funds across
  transactions, find an exchange's or a protocol's addresses by name,
  token holders, transfers, price and DEX pools, a contract's script, a transaction box by box with
  registers, box search by token, address, contract or register value, the history of one contract
  box, NFTs, storage rent, DeFi and the SigmaUSD bank, on-chain price oracles, Rosen bridge
  transfers, blocks (also by date), mempool, rich list, 32 network charts, and any other GET of the
  public API. Four ready prompts.
- **Typed answers and cards.** Every tool declares an output schema and returns `structuredContent`;
  apps with MCP Apps (Claude, ChatGPT) draw a card for a transaction, an address or a token.
- **No API key, no sign-up.** It reads the public [ErgoScan API](https://api.ergoscan.me/docs).
- **Nothing to install** if your app takes a URL: `https://mcp.ergoscan.me`. Or run the small
  Node.js package yourself (no dependencies, Node 18 or newer).
- Exact amounts (no floating point), ErgoScan's labels for exchanges, pools and contracts, and the
  dollar value at the time of a transaction.

Ergo is a proof-of-work blockchain with the extended UTXO model and smart contracts in ErgoScript.
ErgoScan is an independent explorer for it.

## Connect by URL (no install)

Apps that add MCP servers by address (custom connectors, remote MCP servers) take this URL:

```
https://mcp.ergoscan.me
```

It speaks MCP Streamable HTTP, needs no sign-in and never writes to the chain.

| App | How |
| --- | --- |
| Grok | grok.com/connectors → New connector → Custom → paste the URL |
| Claude | [Add to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ErgoScan&connectorUrl=https%3A%2F%2Fmcp.ergoscan.me), or claude.ai → Customize → Connectors → Add → Add custom connector |
| ChatGPT | chatgpt.com/plugins → + → Add custom MCP server → paste the URL, No authentication → Create as a plugin (on the web; depends on your plan and workspace) |
| Claude Code | `claude mcp add --transport http --scope user ergoscan https://mcp.ergoscan.me` |
| Gemini CLI | `gemini mcp add --transport http --scope user ergoscan https://mcp.ergoscan.me` |
| Grok Build (formerly Cursor) | `mcp.json`: `{ "mcpServers": { "ergoscan": { "url": "https://mcp.ergoscan.me" } } }` |
| VS Code (Copilot) | `.mcp.json`: `{ "mcpServers": { "ergoscan": { "type": "http", "url": "https://mcp.ergoscan.me" } } }` |

[mcp.ergoscan.me](https://mcp.ergoscan.me) has one-click buttons for Claude, Grok Build and VS Code.
For AI agents and crawlers the same facts are at [mcp.ergoscan.me/llms.txt](https://mcp.ergoscan.me/llms.txt).

On [ergoscan.me](https://ergoscan.me) itself, the «Ask your AI» button on an address, transaction, token or
block page copies a ready question with the full id, for an app that already has this server.

Each chat gets its own session, queue and budget, and answers are shared through a cache. Fair use:
120 API reads a minute per chat, 600 per IP, 1,200 in total. Clients on MCP 2026-07-28 have no
sessions; they share the per-IP budget.

## Install (stdio)

The package speaks the [Model Context Protocol](https://modelcontextprotocol.io) over stdio. Your
client starts it with `npx`, so it needs [Node.js](https://nodejs.org) 18 or newer. On Windows, if
the client cannot start `npx`, use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "ergoscan-mcp"]`.

**Claude Code**

```bash
claude mcp add ergoscan -- npx -y ergoscan-mcp
```

**Claude Desktop** (`claude_desktop_config.json`), **Grok Build**, formerly Cursor (`mcp.json`), and
most other clients:

```json
{
  "mcpServers": {
    "ergoscan": {
      "command": "npx",
      "args": ["-y", "ergoscan-mcp"]
    }
  }
}
```

**VS Code** with Copilot (`.mcp.json` in the workspace, or `~/.copilot/mcp-config.json`):

```json
{
  "mcpServers": {
    "ergoscan": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "ergoscan-mcp"]
    }
  }
}
```

## Try asking

- What did transaction `3687b08e29d5c1d6c0da9986375b1366d4a0e7c0d4c0af0916c5f20da4501c82` do?
- Whose address is `9how9k2dp67jXDnCM6TeRPKtQrToCs5MYL2JoSgyGHLXm1eHxWs` and what does it hold?
- Follow the ERG from this transaction three steps forward. Did it reach an exchange?
- Who holds the most ERG, and which of them are exchanges?
- How is the Ergo network today: hashrate, fees, mempool, ERG price?
- Show Ergo's hashrate by month for the last two years.
- Which tokens are called SigUSD, and which one is real?
- Which addresses belong to KuCoin, and how much ERG do they hold?
- What is the SigmaUSD reserve ratio, and can I mint SigUSD now?
- Show the latest transfers over the Rosen bridge.
- What is rsADA worth, and where can I swap it?
- What does the contract at this address check? Who funded this wallet first?
- Which block was the first of 2025?

## Tools

| Tool | What it returns |
| --- | --- |
| `explain_transaction` | What one transaction did (transfer, swap, mint, payout, bridge…), net change per address, fee, minted and burned tokens, confirmations, value in USD at the time |
| `describe_address` | Balance, tokens, owner label when known (exchange, pool, contract), activity, latest and pending transactions, who funded it first |
| `address_transactions` | An address's history page by page, with its net change in each transaction; optionally only between two heights or UTC times, and only incoming / outgoing, with one counterparty, over an ERG amount or with a token |
| `address_counterparties` | Who an address deals with in its recent transactions (up to 1,000, or a window): top senders and receivers with counts and ERG, addresses in a large share of its transactions, one-off counterparties |
| `common_counterparties` | Links between 2–10 addresses: transfers between them, addresses that deal with two or more of them, and matches with a list of up to 100 known addresses |
| `trace_funds` | Follows ERG or a token forward or backward through transactions; stops at exchanges and contracts |
| `search` | What an id, address, height or token name is; the known addresses of an owner by name (e.g. "KuCoin") |
| `get_block` | A block by height, id or date (the first block at or after a UTC time), its miner and transactions |
| `get_token` | Token or NFT details, supply, top holders with owner names, price; warns about lures (a link or a fake notice in the name) and tokens sharing a name, and says why the match is the one |
| `get_box` | One UTXO box: value, owner, tokens, registers, created and spent by |
| `get_transaction` | A transaction box by box for contract work: every input, data input and output in order with tokens, registers R4–R9 (type and value), created and spent by; long contract addresses listed once; scripts on request |
| `trace_box` | One contract box (a pool, a bank, an order, a watcher's collateral) followed forward or backward through the transactions that changed it, with what changed; where it ends, who got its ERG and tokens |
| `token_holders` | Who holds a token, page by page, with owner names and exact shares (any token, also a protocol's service tokens and NFTs) |
| `token_transfers` | A token's moves page by page: transfers between owners, DEX buys and sells, mints and burns |
| `token_market` | A token's price in ERG and USD, and the DEX pools that trade it (up to the 40 deepest): reserves, TVL, 7-day volume, fee |
| `find_boxes` | Boxes (UTXOs) that hold a token or belong to an address, an ErgoTree or a contract template; registers included; filters by a register's value (e.g. an id in R4) and by a token |
| `inspect_contract` | A contract's decompiled script and constants, its known name, and the boxes it guards (by address, box or ErgoTree) |
| `nfts` | NFTs an address holds, a search by name, collections and their members |
| `mempool` | Unconfirmed transactions with meaning and fee rate |
| `network_status` | Height, block time, hashrate, 24 h activity, fees, ERG price (market and on-chain oracle), supply; with `fee_erg`, how soon a transaction paying it should confirm |
| `get_chart` | History of 32 network metrics (hashrate, fees, emission, storage rent, active addresses, DEX volume…) |
| `rich_list` | The largest ERG holders, their share of the total supply and owner names |
| `storage_rent` | When a box pays storage rent and how much, and the boxes coming due soonest |
| `defi_overview` | DEX venues and the largest pools, lending, bond and stablecoin protocols, the SigmaUSD bank (reserve ratio, what can be minted now) |
| `oracle_pools` | The on-chain price oracles (ERG/USD v1 and v2, gold): agreed price, age, operators |
| `rosen_transfers` | Latest transfers over the Rosen bridge between Ergo, Cardano, Bitcoin, Ethereum, BNB and other chains; with `address`, every transfer from or to one address on any of them (a Cardano address covers its whole wallet by stake key) |
| `api_call` | Any read-only GET of the public ErgoScan API (paths from its OpenAPI list and the Explorer API paths; `/api/v1/…` answers in the Explorer shape), for what no other tool covers; decompiled scripts left out unless asked, very long answers keep valid JSON with their longest lists shortened |
| `report_problem` | Tells the ErgoScan team that an answer was wrong or something is missing (on a local server: a prefilled GitHub issue link) |

Prompts (slash commands in clients that show them): `explain-transaction`, `check-address`,
`follow-the-money`, `ergo-today`.

Every result is JSON with `ergoscan.me` links, so the agent can show its sources. Each tool lists an
`outputSchema` and returns the same object as `structuredContent` (the schemas describe every field
and require none, so a validating client never rejects a real answer); the text is the same object as
JSON, for clients that pass only the text to the model. Token `amount` is scaled
by the token's decimals in every tool (`amountRaw` is base units). Long lists are cut to a default
size with a note; paged tools return `nextCall`, the exact call for the next page. A failed call
returns `error`, `code`, `retryable` and a `hint` with what to do next. Ids and addresses may be
pasted as ergoscan.me links.

## Cards and resources

Apps that support [MCP Apps](https://modelcontextprotocol.io/extensions/apps) draw a small card next
to the answer for `explain_transaction`, `describe_address` and `get_token` (who gained and lost,
balance and tokens, price and holders). The card is one self-contained page: no outside requests, data
shown as text only, links only to ergoscan.me. Apps without cards get the same answer as text.

Resources: `ergoscan://guide` (which tool for what), and reference pages from the
[ErgoScan skills](https://github.com/ergoscan/skills): `ergoscan://reference/ergo-basics`,
`ergoscan://reference/api`, `ergoscan://reference/site`, `ergoscan://reference/meaning`.

## Quality

We check the server the way people use it: plain questions to an AI model connected to the
server, with no hints about which tool to call. The last run (18 Dec 2026, version 0.8.0, Claude
Haiku 5.5) had 45 questions. Examples: "who owns this address", "who holds the most rsADA", "will my
transaction with a 0.0011 ERG fee get into the next block", "I bridged from Cardano, where is my
transfer", "who does this exchange wallet deal with most".

- **The right tool first: 41 of 45.** In the other four the model first opened a neighbouring tool
  (`get_token` before `token_holders` or `token_market`, `get_chart` before `rosen_transfers`,
  `get_box` before `trace_box`), then reached the right one on the next call.
- **Tool errors: one** — the model guessed a chart name; the error told it how to list the charts.
- **Time: 9.8 s per question on average**, including the model's own thinking. Most tool calls
  take 0.02–0.5 s; reading 500 transactions of a busy address takes 1–3 s.

So far only Claude has been measured, not other AI models. We rerun the check after changes to the
tools.

## Limits and privacy

- Run yourself, the package reads the public API, which allows 120 requests a minute per IP.
  The server paces its calls (one a second,
  half the limit) and slows down when the limit gets close. One tool call stops after 45 s, so
  clients with a 60 s timeout always get an answer: `trace_funds` returns the part it walked with
  the reason in `limits`, other tools say the limit was reached.
- The package only talks to `api.ergoscan.me` (or `ERGOSCAN_API`). No telemetry, nothing stored.
- `mcp.ergoscan.me` logs one line per tool call: the tool's name, how long it took, the caller's
  address cut to its first half (`a.b.x.x`) and the first 8 characters of the session id; and one
  line per new session with the app's name and version. Arguments and answers are not logged.
- `report_problem` is the one exception: on `mcp.ergoscan.me` its text (problem, tool, example) is
  logged with the same short tags and passed to the ErgoScan team. Three reports an hour per chat, ten
  per address.
  Do not put personal data in it. Run yourself, the tool sends nothing: it returns a GitHub issue link.
- `mcp.ergoscan.me` reads its own API without pauses between calls, at most a few at once, inside the
  budgets above; `api_call` has its own budget of 60 a minute per chat (300 per address).
- All tools are read-only except `report_problem`, which sends a short note to the ErgoScan team. It never signs or sends a transaction.
- Privacy policy: https://ergoscan.me/privacy · Terms of use: https://ergoscan.me/terms · Contact: hello@ergodex.io
- Bound to loopback (the default), the HTTP server answers only on local host names and on
  `ERGOSCAN_MCP_ALLOWED_HOSTS`, and a web page on another site cannot call it through `localhost`
  (DNS rebinding). `mcp.ergoscan.me` itself takes any `Origin`: it is public and holds no user data.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `ERGOSCAN_API` | `https://api.ergoscan.me` | API base URL |
| `ERGOSCAN_PUBLIC_API` | `ERGOSCAN_API` | Base URL for links in results |
| `ERGOSCAN_MCP_DEBUG` | unset | Log each tool call to stderr |
| `ERGOSCAN_MCP_API_PER_MIN_SESSION` | no cap | With `--http`: API calls a minute per session |
| `ERGOSCAN_MCP_API_PER_MIN` | no cap | With `--http`: API calls a minute per client address |
| `ERGOSCAN_MCP_API_PER_MIN_TOTAL` | no cap | With `--http`: API calls a minute for the whole server |
| `ERGOSCAN_MCP_ALLOWED_HOSTS` | `mcp.ergoscan.me` | With `--http` on loopback: public host names a proxy forwards |
| `ERGOSCAN_MCP_API_GAP_MS` | 500 per chat, 1000 without a session | With `--http`: ms between two API calls of one chat (0 when the server reads its own API) |
| `ERGOSCAN_MCP_API_CONCURRENCY` | no cap | With `--http`: API calls at once for the whole server |
| `ERGOSCAN_MCP_API_CALL_PER_MIN` | 60 | With `--http`: `api_call` runs a minute per chat (five times that per client address) |
| `ERGOSCAN_MCP_REPORTS` | unset | With `--http`: `1` takes `report_problem` reports as `report` log lines |
| `ERGOSCAN_MCP_OPENAI_CHALLENGE_FILE` | unset | With `--http`: file with ChatGPT's domain-check token, served at `/.well-known/openai-apps-challenge` |

To host it over HTTP yourself: `npx -y ergoscan-mcp --http 127.0.0.1:8080` (MCP Streamable HTTP on
`/` and `/mcp`, JSON answers). Protocol versions: 2026-07-28 (stateless, `server/discover`, no
sessions) and 2025-11-25 back to 2024-11-05 (`initialize`, a session per chat).

## Develop

```bash
npm install
npm test            # offline tests
npm run test:live   # plus a few real calls to api.ergoscan.me
```

## Related

- [ergoscan/skills](https://github.com/ergoscan/skills): the same abilities as Agent Skills.
- [ergoscan/ergoscan-js](https://github.com/ergoscan/ergoscan-js): TypeScript client for the API.
- [API documentation](https://api.ergoscan.me/docs)

## License

MIT
