/** The page people see when they open https://mcp.ergoscan.me in a browser (from a post, a list, a search). */

import { TOOLS } from "./tools/index.js";
import { VERSION } from "./version.js";

const URL_ = "https://mcp.ergoscan.me";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const ASK = [
  "Which SigUSD token on Ergo is the real one?",
  "Explain this Ergo transaction in plain words: <tx id>",
  "Who owns 9how9k2dp67jXDnCM6TeRPKtQrToCs5MYL2JoSgyGHLXm1eHxWs, and what does it hold?",
  "Where did the money from this transaction go, two steps on?",
  "How did Ergo's hashrate change over the last six months?",
];

const APPS: [string, string][] = [
  ["Grok", "grok.com → Connectors → New connector → Custom → paste the link."],
  ["Claude", "claude.ai → Settings → Connectors → Add custom connector → paste the link."],
  ["ChatGPT", "Turn on developer mode in Settings, then create a connector with the link."],
  ["Other apps", "Anywhere that adds an MCP server by URL (Streamable HTTP, no sign-in)."],
];

const CODE: [string, string][] = [
  ["Claude Code", `claude mcp add --transport http ergoscan ${URL_}`],
  ["Cursor", `{ "mcpServers": { "ergoscan": { "url": "${URL_}" } } }`],
  ["VS Code", `{ "servers": { "ergoscan": { "type": "http", "url": "${URL_}" } } }`],
  ["Run it yourself", "npx -y ergoscan-mcp"],
];

const MARK =
  '<svg viewBox="0 0 16 16" width="28" height="28" aria-hidden="true"><path fill="#fff" fill-rule="evenodd" d="M1 1h9v9H1zM3 3v5h5V3z"/><rect x="7" y="7" width="8" height="8" fill="#ff6a2b"/></svg>';

export function landingHtml(): string {
  const tools = TOOLS.map((t) => `<li><code>${esc(t.name)}</code><span>${esc(t.title)}</span></li>`).join("");
  const apps = APPS.map(([n, d]) => `<div class="card"><b>${esc(n)}</b><p>${esc(d)}</p></div>`).join("");
  const code = CODE.map(([n, c]) => `<div class="row"><b>${esc(n)}</b><pre>${esc(c)}</pre></div>`).join("");
  const ask = ASK.map((q) => `<li>${esc(q)}</li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ask your AI about the Ergo blockchain · ErgoScan MCP</title>
<meta name="description" content="Add one link to Grok, Claude, ChatGPT or any MCP app and ask about Ergo: transactions in plain words, who owns an address, where money went, live network stats. Read-only, no key.">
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
button{background:var(--brand);color:#1c1b22;border:0;border-radius:14px;padding:0 22px;font:600 16px/1 inherit;cursor:pointer;min-height:56px}
button:active{transform:translateY(1px)}
.note{color:var(--dim);font-size:14px;margin:0 0 40px}
h2{font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:var(--dim);margin:40px 0 14px;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.card{background:var(--module);border-radius:16px;padding:16px 18px}
.card b{display:block;margin-bottom:6px}.card p{margin:0;color:var(--muted);font-size:15px}
.row{background:var(--module);border-radius:16px;padding:14px 18px;margin-bottom:10px}
.row b{display:block;font-size:14px;color:var(--muted);font-weight:500;margin-bottom:6px}
pre{margin:0;white-space:pre-wrap;word-break:break-all;font-size:14px}
ol{margin:0;padding-left:22px;color:var(--text)}ol li{margin:6px 0}
ul.tools{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px 20px}
ul.tools li{display:flex;flex-direction:column;padding:8px 0;border-bottom:1px solid var(--line)}
ul.tools code{font-size:14px}ul.tools span{color:var(--muted);font-size:14px}
footer{margin-top:48px;color:var(--dim);font-size:14px;line-height:1.7}
footer nav{display:flex;gap:18px;flex-wrap:wrap;margin-bottom:8px}
</style>
</head>
<body>
<main>
<header>${MARK}<a href="https://ergoscan.me">ErgoScan</a><span>· MCP server ${esc(VERSION)}</span></header>
<h1>Ask your AI about the Ergo blockchain</h1>
<p class="lead">Add one link to Grok, Claude, ChatGPT or any app that takes MCP servers. Your assistant then reads live Ergo data from ErgoScan: what a transaction did, who owns an address, where money went, how the network is doing.</p>
<div class="copy"><div class="url" id="u">${URL_}</div><button type="button" id="c">Copy link</button></div>
<p class="note">Read-only. No key, no sign-up. Menu names in the apps may differ a little.</p>

<h2>Connect</h2>
<div class="grid">${apps}</div>

<h2>In code editors</h2>
${code}

<h2>Try asking</h2>
<ol>${ask}</ol>

<h2>${TOOLS.length} tools</h2>
<ul class="tools">${tools}</ul>

<footer>
<nav><a href="https://ergoscan.me">ergoscan.me</a><a href="https://github.com/ergoscan/mcp">GitHub</a><a href="https://www.npmjs.com/package/ergoscan-mcp">npm</a><a href="https://api.ergoscan.me/docs">API</a><a href="https://x.com/ergoscan_me">@ergoscan_me</a></nav>
Each call is logged with the tool's name, the time it took and the first half of the caller's address. Questions and answers are not stored.
</footer>
</main>
<script>
document.getElementById("c").addEventListener("click",function(){var b=this;var t="${URL_}";(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){b.textContent="Copied"},function(){var r=document.createRange();r.selectNodeContents(document.getElementById("u"));var s=getSelection();s.removeAllRanges();s.addRange(r);b.textContent="Press Ctrl+C"});setTimeout(function(){b.textContent="Copy link"},2000)});
</script>
</body>
</html>
`;
}
