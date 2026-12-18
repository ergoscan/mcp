/**
 * Output schemas (MCP `outputSchema`) of every tool: the result's top-level fields with what they mean.
 *
 * Deliberately loose. A client that validates (the MCP TypeScript SDK does) must never reject a real
 * answer, so no field is required, no field has a fixed type (any may be null, absent, or another
 * shape in a "not found" answer) and extra fields are allowed. The descriptions are the contract.
 */

type Fields = Record<string, string>;

/** Fields every result may carry. */
const COMMON: Fields = {
  found: "false when nothing matched the arguments (then `message` says why)",
  message: "plain-words explanation, mostly when found is false",
  note: "a caveat about the data",
  notes: "caveats about the data",
  link: "ergoscan.me page of the result",
  links: "ergoscan.me and API links",
  nextCall: "the call that returns the next page: { tool, arguments }",
};

function out(fields: Fields): Record<string, unknown> {
  const all = { ...fields, ...Object.fromEntries(Object.entries(COMMON).filter(([k]) => !(k in fields))) };
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(all).map(([k, description]) => [k, { description }])),
    additionalProperties: true,
  };
}

const TOKEN = "the token: id, name or symbol, decimals, link";

export const OUTPUT_SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  explain_transaction: out({
    id: "transaction id",
    status: "confirmed or pending",
    height: "block height",
    blockId: "block id",
    time: "ISO time of the block",
    confirmations: "blocks on top",
    counts: "inputs, outputs, dataInputs",
    fee: "miner fee: nanoErg, erg, usdThen",
    meaning: "ErgoScan's reading: action, label, protocol, confidence, actor, what was given and got, a one-line summary",
    inputWallets: "addresses that signed (spent their boxes)",
    flows: "net change per address: ERG, tokens, USD then, name",
    minted: "tokens created by this transaction",
    burned: "tokens destroyed by this transaction",
    priceThen: "ERG/USD at the time",
    tokenLookups: "token names looked up",
    apiCalls: "API calls made",
  }),
  describe_address: out({
    address: "the address",
    kind: "wallet or contract",
    tag: "the name ErgoScan knows for it (exchange, pool, protocol), with source",
    balance: "confirmed and pending ERG, token count",
    pendingTokens: "token changes waiting in the mempool",
    tokens: "tokens held: id, name, amount (scaled), link",
    activity: "first and last seen, transaction count, pending transactions, recent action counts",
    pending: "ids of this address's transactions waiting in the mempool",
    firstFunder: "who sent this address its first coins: transaction and sender addresses",
    recent: "latest transactions with their meaning",
    storageRent: "when the oldest box comes due for storage rent",
    tokenLookups: "token names looked up",
    apiCalls: "API calls made",
  }),
  address_transactions: out({
    address: "the address",
    total: "transactions of the address in all",
    transactions: "page of transactions: id, time, meaning, net ERG and token change of the address",
    nextCursor: "cursor of the next page",
  }),
  trace_funds: out({
    start: "where the trace started",
    params: "the bounds used",
    txs: "transactions visited, with their meaning",
    edges: "money moves between boxes and transactions",
    ends: "where the money stopped: wallets, exchanges, unspent boxes, limits",
    limits: "which bounds cut the trace",
    apiCalls: "API calls made",
  }),
  search: out({ query: "what was searched", hits: "matches: type (address, transaction, token, block, box), id, name, link", next: "which tool opens a hit" }),
  get_block: out({
    height: "block height",
    id: "header id",
    time: "ISO time",
    secondsAfterPrevious: "seconds since the block before",
    confirmations: "blocks on top",
    miner: "miner address and pool name",
    transactionCount: "transactions in the block",
    sizeBytes: "block size",
    feesErg: "fees paid in the block",
    difficulty: "difficulty",
    epoch: "difficulty epoch",
    parentId: "previous block",
    nextId: "next block",
    transactions: "its transactions with their meaning",
    moreTransactions: "transactions not listed",
    foundBy: "how the block was picked for a date: the first block at or after it",
  }),
  get_token: out({
    id: "token id",
    name: "name chosen by the minter",
    description: "description chosen by the minter",
    decimals: "decimals",
    emission: "amount minted (scaled)",
    type: "EIP-4 and kind",
    category: "ErgoScan's category",
    protocol: "protocol that issued it",
    issuerAddress: "address that minted it",
    mintTransaction: "transaction that minted it",
    firstHeight: "block of the mint",
    lastActivityHeight: "block of the last move",
    holders: "addresses holding it",
    transactions: "transactions that moved it",
    price: "USD and ERG price from the deepest pool",
    topHolders: "largest holders",
    otherTokensWithThisName: "look-alikes with the same name",
    whyThisOne: "why this token was picked for a name",
  }),
  token_holders: out({ token: TOKEN, lookedUpByName: "true when found by name", holdersTotal: "holders in all", shareOf: "what sharePct means", offset: "rows skipped", holders: "rank, address, name, amount, share, ERG balance", next: "how to get the next page" }),
  token_transfers: out({ token: TOKEN, lookedUpByName: "true when found by name", flow: "transfers, swaps or mint_burn", total: "rows in all", transfers: "id, time, kind, amount (scaled), from, to, meaning, link", rawUnits: "true when amounts are raw units", nextCursor: "cursor of the next page" }),
  token_market: out({ token: TOKEN, lookedUpByName: "true when found by name", price: "price in ERG and USD, the ERG/USD source, and the pool it comes from", poolsTotal: "pools that trade it (absent when 40 or more: the API lists the 40 deepest)", pools: "venue, pair, reserves, TVL in ERG, 7-day volume in ERG, fee" }),
  get_box: out({ boxId: "box id", valueErg: "ERG in the box", address: "owner", tokens: "tokens in the box", registers: "registers R4–R9 with type and value", creationHeight: "declared creation height", settlementHeight: "block of the creating transaction", createdBy: "creating transaction", unspent: "true when not spent yet", spentBy: "spending transaction" }),
  find_boxes: out({ by: "what was searched by", value: "the searched value", unspentOnly: "only unspent boxes", total: "boxes in all", offset: "rows skipped", boxes: "box id, ERG, owner, tokens, registers, spent, link" }),
  inspect_contract: out({ address: "contract address", type: "P2S, P2SH or P2PK", kind: "contract, script hash or wallet", name: "name ErgoScan knows for it", nameKind: "what kind of name", project: "project it belongs to", sizeBytes: "ErgoTree size", script: "decompiled ErgoTree", constants: "constants of the script", unspentBoxes: "boxes it guards now", sampleBoxes: "a few of them", txCount: "transactions of the address", ergoTree: "ErgoTree hex (cut)", publicKey: "the key of a wallet address", next: "what to call next" }),
  nfts: out({ address: "holder", query: "search text", collection: "collection slug, name, size", collections: "list of collections", total: "NFTs in all", count: "matches", nfts: "token id, name, kind, picture link, page link", next: "what to call next" }),
  mempool: out({ transactions: "transactions waiting", sizeBytes: "their size", feesErg: "their fees", list: "newest waiting transactions with their meaning" }),
  network_status: out({
    height: "chain height",
    lastBlockTime: "time of the last block",
    averageBlockTimeSec: "average block time",
    nextBlockEtaSec: "estimated seconds to the next block",
    hashrate: "network hashrate in words",
    hashesPerSecond: "network hashrate",
    transactions24h: "transactions in 24 hours",
    transactionsTotal: "transactions ever",
    fees24hErg: "fees paid in 24 hours",
    mempool: "transactions waiting and their size",
    recommendedFeeNanoErgPerByte: "fee rate for the next block",
    feeEstimate: "with fee_erg: blocks and seconds until a transaction paying it should confirm, the mempool ahead of it, and whether the fee is below the nodes' 0.001 ERG floor",
    ergPrice: "ERG price in USD and its source",
    circulatingErg: "ERG in circulation",
    reemissionReserveErg: "ERG held for re-emission",
    addressesWithBalance: "addresses holding ERG",
    tokens: "tokens ever minted",
    unspentBoxes: "unspent boxes",
    storageRentCollected: "storage rent collected",
  }),
  get_chart: out({ charts: "the chart list: id, title, unit, latest value, change", chart: "chart id", title: "title", about: "what it measures", category: "category", kind: "line, bars…", unit: "unit", resolution: "day, week…", columns: "series names", totalPoints: "points in the full series", since: "first date", points: "time, values (partial and forecast marked)", events: "chain events on the chart", next: "what to call next" }),
  rich_list: out({ ergUsd: "ERG/USD used", shareOf: "what sharePct means", addresses: "rank, address, name, ERG, share, USD" }),
  storage_rent: out({ boxId: "box id", address: "owner", valueErg: "ERG in the box", ageYears: "age", due: "rent due now", blocksUntilRent: "blocks until due", daysUntilRent: "days until due", dueIn: "wait in words", estimatedRentErg: "fee when collected", wholeBoxTaken: "the box is worth less than the fee", sizeBytes: "box size", meaning: "plain words", tipHeight: "chain height", dueNow: "boxes due now", dueWithin30Days: "boxes due within 30 days", soonest: "boxes coming due first" }),
  defi_overview: out({ ergUsd: "ERG/USD used", dex: "DEX volumes and TVL per venue", topPools: "largest pools", protocols: "lending, stablecoins, bonds and others with status and size", sigmausd: "the SigmaUSD bank: reserve ratio, prices" }),
  oracle_pools: out({ pools: "price oracles: pair, last price, height, age, operators" }),
  rosen_transfers: out({ transfers: "bridge transfers: direction, chain, token, amount, USD, status", summary: "totals by direction, or what an address search found", match: "with address: the address searched, its Cardano stake key and how many wallet addresses it covered", totalUsd: "USD in the list" }),
  api_call: out({ path: "the API path", query: "query parameters", data: "the API's JSON answer, unchanged", url: "public URL of the call", truncated: "true when cut", partial: "the first part of a very long answer" }),
  report_problem: out({ sent: "true when the report went to the ErgoScan team", reportAt: "link that opens a prefilled GitHub issue (local server)" }),
};
