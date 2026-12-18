/** The page people see when they open https://mcp.ergoscan.me in a browser (from a post, a list, a search). */

import { listPrompts } from "./prompts.js";
import { TOOLS } from "./tools/index.js";
import { VERSION } from "./version.js";

const URL_ = "https://mcp.ergoscan.me";

/**
 * Our Glama connector. awesome-remote-mcp-servers lists only servers whose own website links back to it
 * (17 Dec 2026). A plain link, not Glama's badge image: the image would send every visitor to glama.ai.
 */
export const GLAMA_URL = "https://glama.ai/mcp/connectors/io.github.ergoscan/mcp";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const TX = "3687b08e29d5c1d6c0da9986375b1366d4a0e7c0d4c0af0916c5f20da4501c82";

const ASK = [
  "Which SigUSD token on Ergo is the real one?",
  `Explain this Ergo transaction in plain words: ${TX}`,
  "Who owns 9how9k2dp67jXDnCM6TeRPKtQrToCs5MYL2JoSgyGHLXm1eHxWs, and what does it hold?",
  "Who holds the most ERG, and which of them are exchanges?",
  "How is the SigmaUSD bank doing, and what moved over the Rosen bridge today?",
  "How did Ergo's hashrate change over the last six months?",
];

/**
 * What each tool gives, in words for people (the page and /llms.txt). Every tool must be in exactly one
 * group: test/landing.test.ts checks it, so a new tool cannot be left off the page.
 */
export const TOOL_GROUPS: { title: string; tools: [string, string][] }[] = [
  {
    title: "Transactions and addresses",
    tools: [
      ["explain_transaction", "What a transaction did, in plain words: who paid whom, the fee, tokens, the dollar value at the time."],
      ["describe_address", "Who is behind an address (exchange, pool, protocol), its balance, tokens and latest actions."],
      ["address_transactions", "An address's history with what each transaction meant; filter: in or out, one counterparty, an amount, a token."],
      ["address_counterparties", "Who an address deals with: top senders and receivers, frequent and one-off counterparties."],
      ["common_counterparties", "Links between several addresses: transfers between them, shared counterparties, matches with a list."],
      ["trace_funds", "Where money went next, or where it came from, a few transactions deep."],
      ["search", "What an id, height, address or token name is; an exchange's or a protocol's addresses by name."],
    ],
  },
  {
    title: "Tokens and NFTs",
    tools: [
      ["get_token", "A token by id or name: supply, price, top holders, and which look-alike is the real one."],
      ["token_holders", "Everyone who holds a token, largest first, with owner names and shares."],
      ["token_transfers", "A token's moves: transfers between owners, DEX buys and sells, mints and burns."],
      ["token_market", "A token's price in ERG and USD, and the DEX pools that trade it, with depth and volume."],
      ["nfts", "NFTs an address holds, a search by name, and collections."],
      ["rich_list", "The biggest ERG holders, their share of all ERG, and which of them are exchanges."],
    ],
  },
  {
    title: "Contracts and boxes",
    tools: [
      ["inspect_contract", "A contract's decompiled script and constants, its known name, and the boxes it guards."],
      ["get_box", "One output (box): value, owner, tokens, registers, where it was created and spent."],
      ["get_transaction", "A transaction box by box: every input and output with tokens and registers."],
      ["trace_box", "One contract box through time: each transaction that changed it, and where it ended."],
      ["find_boxes", "Boxes that hold a token or belong to an address or a contract; filter by a register value."],
      ["storage_rent", "When a box pays storage rent, and the boxes coming due soonest."],
    ],
  },
  {
    title: "Network",
    tools: [
      ["network_status", "The network right now: height, hashrate, fees, mempool, ERG price, supply; how soon your fee confirms."],
      ["get_block", "One block: the miner, fees, and what each of its transactions did."],
      ["mempool", "Transactions waiting for a block, with fee rate and how long they have waited."],
      ["get_chart", "History of 32 charts: hashrate, fees, emission, storage rent, DEX volume, Rosen and more."],
    ],
  },
  {
    title: "DeFi, oracles, bridge",
    tools: [
      ["defi_overview", "DEX pools, lending and other protocols, and the SigmaUSD bank: what can be minted now."],
      ["oracle_pools", "On-chain prices (ERG/USD, gold): the latest price and how many operators are live."],
      ["rosen_transfers", "Rosen bridge transfers with Cardano, Bitcoin, Ethereum and others, or all of one address: «where is my transfer»."],
    ],
  },
  {
    title: "Anything else",
    tools: [
      ["api_call", "Any read-only GET of the public ErgoScan API, for what no other tool covers."],
      ["report_problem", "Tell the ErgoScan team that an answer was wrong or something is missing."],
    ],
  },
];

const LIMITS =
  "Free. The hosted server has fair use limits: up to 120 ErgoScan API reads a minute per chat and 600 per IP address; api_call up to 60 a minute per chat. Answers are cached and shared, so a question someone just asked costs nothing.";
const PRIVACY =
  "Each call is logged with the tool's name, the time it took, the first half of the caller's address, the app's name and a short session tag. Questions and answers are not stored. A report sent with report_problem is kept in the log with that tag and passed to the ErgoScan team.";

// One-click links (each app shows the server and asks before adding it).
const ADD_CLAUDE = `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ErgoScan&connectorUrl=${encodeURIComponent(URL_)}`;
const ADD_GROK_BUILD = `cursor://anysphere.cursor-deeplink/mcp/install?name=ergoscan&config=${encodeURIComponent(Buffer.from(JSON.stringify({ url: URL_ })).toString("base64"))}`;
const ADD_VSCODE = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "ergoscan", type: "http", url: URL_ }))}`;

type App = { name: string; steps: string; add?: [string, string] };

const APPS: App[] = [
  { name: "Grok", steps: "grok.com/connectors → New connector → Custom → paste the link." },
  { name: "Claude", steps: "Or: claude.ai → Customize → Connectors → Add → Add custom connector → paste the link, no sign-in.", add: ["Add to Claude", ADD_CLAUDE] },
  { name: "ChatGPT", steps: "chatgpt.com/plugins → + → Add custom MCP server → paste the link, No authentication → Create as a plugin. On the web; depends on your plan and workspace." },
  { name: "Other apps", steps: "Anywhere that adds an MCP server by URL (Streamable HTTP, no sign-in)." },
];

type Code = { name: string; text: string; add?: [string, string] };

const CODE: Code[] = [
  { name: "Claude Code", text: `claude mcp add --transport http --scope user ergoscan ${URL_}` },
  { name: "Gemini CLI", text: `gemini mcp add --transport http --scope user ergoscan ${URL_}` },
  {
    name: "Grok Build (formerly Cursor) · mcp.json",
    text: JSON.stringify({ mcpServers: { ergoscan: { url: URL_ } } }, null, 2),
    add: ["Add to Grok Build", ADD_GROK_BUILD],
  },
  {
    name: "VS Code (Copilot) · .mcp.json",
    text: JSON.stringify({ mcpServers: { ergoscan: { type: "http", url: URL_ } } }, null, 2),
    add: ["Add to VS Code", ADD_VSCODE],
  },
  { name: "Run it yourself (stdio)", text: "npx -y ergoscan-mcp" },
];

const MARK =
  '<svg viewBox="0 0 16 16" width="28" height="28" aria-hidden="true"><path fill="#fff" fill-rule="evenodd" d="M1 1h9v9H1zM3 3v5h5V3z"/><rect x="7" y="7" width="8" height="8" fill="#ff6a2b"/></svg>';

export function landingHtml(): string {
  const tools = TOOL_GROUPS.map(
    (g) =>
      `<h3>${esc(g.title)}</h3><ul class="tools">${g.tools.map(([n, d]) => `<li><code>${esc(n)}</code><span>${esc(d)}</span></li>`).join("")}</ul>`,
  ).join("");
  const prompts = listPrompts()
    .prompts.map(
      (p) =>
        `<li><code>${esc(p.name)}</code><span>${esc(p.description ?? "")}${p.arguments?.length ? ` You give: ${esc(p.arguments.map((a) => a.description ?? a.name).join("; "))}.` : ""}</span></li>`,
    )
    .join("");
  const addLink = (add?: [string, string]) => (add ? `<a class="add" href="${esc(add[1])}">${esc(add[0])}</a>` : "");
  const apps = APPS.map((a) => `<div class="card"><b>${esc(a.name)}</b>${addLink(a.add)}<p>${esc(a.steps)}</p></div>`).join("");
  const code = CODE.map(
    (c, i) =>
      `<div class="row"><div class="head"><b>${esc(c.name)}</b><span>${addLink(c.add)}<button type="button" class="mini" data-copy="k${i}">Copy</button></span></div><pre id="k${i}">${esc(c.text)}</pre></div>`,
  ).join("");
  const ask = ASK.map((q) => `<li>${esc(q)}</li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ask your AI about the Ergo blockchain · ErgoScan MCP</title>
<meta name="description" content="Add one link to Grok, Claude, ChatGPT or any MCP app and ask about Ergo: transactions in plain words, who owns an address, where money went, token holders, DeFi, oracles, Rosen bridge, live network stats. Read-only, no key.">
<link rel="icon" href="https://ergoscan.me/favicon.svg" type="image/svg+xml">
<link rel="canonical" href="${URL_}/">
<meta property="og:type" content="website">
<meta property="og:title" content="Ask your AI about the Ergo blockchain">
<meta property="og:description" content="One link for Grok, Claude, ChatGPT and other MCP apps. Live Ergo data from ErgoScan. Read-only, no key.">
<meta property="og:url" content="${URL_}/">
<meta property="og:image" content="https://ergoscan.me/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@ergoscan_me">
<style>
:root{--bg:#1c1b22;--module:#26252d;--hover:#2f2e38;--line:rgba(255,255,255,.08);--text:#fff;--muted:rgba(255,255,255,.62);--dim:rgba(255,255,255,.4);--brand:#ff6a2b;--link:#3ca2ff;color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--text)}
body{font:16px/1.55 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
code,pre,.url{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
main{max-width:880px;margin:0 auto;padding:28px 20px 56px}
header{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:15px}
header a{color:var(--text);font-weight:600}
h1{font-size:clamp(30px,5vw,46px);line-height:1.1;margin:44px 0 14px;letter-spacing:-.02em}
.lead{color:var(--muted);font-size:18px;max-width:680px;margin:0 0 26px}
.copy{display:flex;gap:10px;align-items:stretch;flex-wrap:wrap;margin-bottom:10px}
.url{flex:1 1 320px;background:var(--module);border-radius:14px;padding:16px 18px;font-size:19px;color:var(--text);user-select:all}
button{background:var(--brand);color:#1c1b22;border:0;border-radius:14px;padding:0 22px;font:600 16px/1 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer;min-height:56px}
button.mini{background:var(--hover);color:var(--text);min-height:32px;padding:0 12px;border-radius:10px;font-size:13px}
a.add{display:inline-block;background:var(--brand);color:#1c1b22;border-radius:10px;padding:8px 12px;font-weight:600;font-size:14px;line-height:1;margin:2px 0 8px}
a.add:hover{text-decoration:none;filter:brightness(1.08)}
.row a.add{margin:0 8px 0 0}
button:active{transform:translateY(1px)}
.note{color:var(--dim);font-size:14px;margin:0 0 40px}
h2{font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:var(--dim);margin:40px 0 14px;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.card{background:var(--module);border-radius:16px;padding:16px 18px}
.card b{display:block;margin-bottom:6px}.card p{margin:0;color:var(--muted);font-size:15px}
.row{background:var(--module);border-radius:16px;padding:14px 18px;margin-bottom:10px}
.row .head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px}
.row .head span{display:flex;align-items:center}
.row b{font-size:14px;color:var(--muted);font-weight:500}
pre{margin:0;white-space:pre;overflow-x:auto;font-size:14px}
ol{margin:0;padding-left:22px;color:var(--text)}ol li{margin:6px 0;overflow-wrap:anywhere}
.url{overflow-wrap:anywhere}
ul.tools{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px 20px}
ul.tools li{display:flex;flex-direction:column;padding:8px 0;border-bottom:1px solid var(--line)}
ul.tools code{font-size:14px}ul.tools span{color:var(--muted);font-size:14px}
h3{font-size:16px;margin:22px 0 4px;font-weight:600}
.sub{color:var(--muted);font-size:15px;margin:0 0 10px;max-width:720px}.sub code{font-size:14px}
footer{margin-top:48px;color:var(--dim);font-size:14px;line-height:1.7}
footer nav{display:flex;gap:18px;flex-wrap:wrap;margin-bottom:8px}
</style>
</head>
<body>
<main>
<header>${MARK}<a href="https://ergoscan.me">ErgoScan</a><span>· MCP server ${esc(VERSION)}</span></header>
<h1>Ask your AI about the Ergo blockchain</h1>
<p class="lead">Add one link to Grok, Claude, ChatGPT or any app that takes MCP servers. Your assistant then reads live Ergo data from ErgoScan: what a transaction did, who owns an address, where money went, who holds a token, what moves in DeFi, on the price oracles and over the Rosen bridge, how the network is doing.</p>
<div class="copy"><div class="url" id="u">${URL_}</div><button type="button" id="c">Copy link</button></div>
<p class="note">Read-only. No key, no sign-up. Menu names in the apps may differ a little.</p>

<h2>Connect</h2>
<div class="grid">${apps}</div>

<h2>In code editors</h2>
${code}

<h2>Try asking</h2>
<ol>${ask}</ol>

<h2>${TOOLS.length} tools</h2>
<p class="sub">Your assistant picks them by itself; you just ask. All of them only read.</p>
${tools}

<h2>Ready prompts</h2>
<p class="sub">Apps that show prompts (often under <code>/</code> or the + menu) offer these:</p>
<ul class="tools">${prompts}</ul>

<h2>Limits and privacy</h2>
<p class="sub">${esc(LIMITS)}</p>
<p class="sub">${esc(PRIVACY)}</p>

<footer>
<nav><a href="https://ergoscan.me">ergoscan.me</a><a href="https://github.com/ergoscan/mcp">GitHub</a><a href="https://www.npmjs.com/package/ergoscan-mcp">npm</a><a href="https://api.ergoscan.me/docs">API</a><a href="/llms.txt">llms.txt</a><a href="https://x.com/ergoscan_me">@ergoscan_me</a><a href="https://ergoscan.me/privacy">Privacy</a><a href="https://ergoscan.me/terms">Terms</a></nav>
Problems or ideas: <a href="https://github.com/ergoscan/mcp/issues">GitHub issues</a>.<br>
Independent check of the tools and uptime: <a href="${GLAMA_URL}">ErgoScan on Glama</a>.
</footer>
</main>
<script>
function cp(b,el,label){var t=el.textContent;(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){b.textContent="Copied"},function(){var r=document.createRange();r.selectNodeContents(el);var s=getSelection();s.removeAllRanges();s.addRange(r);b.textContent="Press Ctrl+C"});setTimeout(function(){b.textContent=label},2000)}
document.getElementById("c").addEventListener("click",function(){cp(this,document.getElementById("u"),"Copy link")});
document.querySelectorAll("button[data-copy]").forEach(function(b){b.addEventListener("click",function(){cp(b,document.getElementById(b.getAttribute("data-copy")),"Copy")})});
</script>
</body>
</html>
`;
}

/** /llms.txt: the same facts as the page, as plain text for AI agents and crawlers. */
export function llmsText(): string {
  const lines = [
    "# ErgoScan MCP server",
    "",
    `> MCP server for the Ergo blockchain (version ${VERSION}): it reads public chain data and never sends a transaction; only report_problem writes, a short note to the ErgoScan team. Add ${URL_} to an AI app as a remote MCP server (Streamable HTTP, no key, no sign-in) and ask about Ergo in plain words. Data comes live from ErgoScan (https://ergoscan.me), an independent Ergo explorer.`,
    "",
    "## Connect",
    "",
    `- Remote MCP URL: ${URL_}`,
    `- Claude Code: \`claude mcp add --transport http --scope user ergoscan ${URL_}\``,
    `- Gemini CLI: \`gemini mcp add --transport http --scope user ergoscan ${URL_}\``,
    "- Local (stdio, Node.js 18+): `npx -y ergoscan-mcp`",
    `- How to add it in Grok, Claude, ChatGPT, VS Code: ${URL_}/`,
    "",
    `## Tools (${TOOLS.length}, all read-only except report_problem, which sends a short note to the team)`,
  ];
  for (const g of TOOL_GROUPS) {
    lines.push("", `### ${g.title}`, "");
    for (const [n, d] of g.tools) lines.push(`- \`${n}\`: ${d}`);
  }
  lines.push("", "## Prompts", "");
  for (const p of listPrompts().prompts) {
    const args = p.arguments?.length ? ` Arguments: ${p.arguments.map((a) => `${a.name} (${a.description ?? ""})`).join(", ")}.` : "";
    lines.push(`- \`${p.name}\`: ${p.description ?? ""}${args}`);
  }
  lines.push(
    "",
    "## Limits and privacy",
    "",
    `- ${LIMITS}`,
    `- ${PRIVACY}`,
    "- Amounts are exact decimal strings; every result carries ergoscan.me links to check it.",
    "",
    "## Links",
    "",
    "- Code and docs: https://github.com/ergoscan/mcp",
    "- Privacy: https://ergoscan.me/privacy",
    "- Terms of use: https://ergoscan.me/terms",
    "- npm: https://www.npmjs.com/package/ergoscan-mcp",
    "- MCP Registry name: io.github.ergoscan/mcp",
    `- Glama connector (independent tool and uptime score): ${GLAMA_URL}`,
    "- ErgoScan API (the data source): https://api.ergoscan.me/docs",
    "- About ErgoScan: https://ergoscan.me/llms.txt",
    "",
  );
  return lines.join("\n");
}
