/**
 * Cards for chat apps (MCP Apps, SEP-1865, 2026-01-26; ChatGPT's Apps SDK reads the same page): a
 * transaction, an address or a token drawn from the tool's structuredContent. The model still gets
 * the text; the card is for the person.
 *
 * One self-contained HTML page, no outside requests (the host's default CSP), data shown only as
 * text (token names are chosen by minters), links only to ergoscan.me and opened through the host.
 */

import { VERSION } from "./version.js";

export type CardKind = "tx" | "address" | "token";

export const CARD_MIME = "text/html;profile=mcp-app";
/** ChatGPT's older template type (Apps SDK before MCP Apps). */
export const SKYBRIDGE_MIME = "text/html+skybridge";

export const CARD_URIS: Record<CardKind, string> = {
  tx: `ui://ergoscan/tx-card-${VERSION}.html`,
  address: `ui://ergoscan/address-card-${VERSION}.html`,
  token: `ui://ergoscan/token-card-${VERSION}.html`,
};
export const SKYBRIDGE_URIS: Record<CardKind, string> = {
  tx: `ui://ergoscan/tx-card-${VERSION}.skybridge.html`,
  address: `ui://ergoscan/address-card-${VERSION}.skybridge.html`,
  token: `ui://ergoscan/token-card-${VERSION}.skybridge.html`,
};
/** Which tool draws which card. */
export const TOOL_CARDS: Record<string, CardKind> = { explain_transaction: "tx", describe_address: "address", get_token: "token" };

const TITLES: Record<CardKind, string> = { tx: "ErgoScan transaction", address: "ErgoScan address", token: "ErgoScan token" };

const STYLE = `
:root{color-scheme:light dark;--bg:var(--color-background-primary,light-dark(#ffffff,#16181d));--bg2:var(--color-background-secondary,light-dark(#f3f5f8,#1f232a));
--fg:var(--color-text-primary,light-dark(#14171c,#eef1f5));--fg2:var(--color-text-secondary,light-dark(#5b6472,#a3acb9));--up:light-dark(#11804a,#4cc38a);--down:light-dark(#b42318,#ff7b72);
--accent:light-dark(#d9480f,#ff8a3d);--r:var(--border-radius-lg,14px);font-family:var(--font-sans,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif)}
:root.light{color-scheme:light}:root.dark{color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0;background:transparent;color:var(--fg)}
.card{background:var(--bg);border-radius:var(--r);padding:14px 16px 12px;max-width:720px}
.top{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}.kicker{font-size:12px;letter-spacing:.02em;color:var(--fg2);text-transform:uppercase}
h1{font-size:18px;line-height:1.3;margin:2px 0 0;font-weight:650;word-break:break-word}.sub{color:var(--fg2);font-size:13px;margin-top:2px;word-break:break-all}
.big{font-size:26px;font-weight:700;margin:10px 0 2px;font-variant-numeric:tabular-nums}
.facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;margin:12px 0}
.fact{background:var(--bg2);border-radius:10px;padding:8px 10px}.fact b{display:block;font-size:14px;font-variant-numeric:tabular-nums;word-break:break-word}.fact span{font-size:11px;color:var(--fg2)}
.rows{margin:6px 0 4px;display:flex;flex-direction:column;gap:4px}.row{display:flex;justify-content:space-between;gap:12px;background:var(--bg2);border-radius:10px;padding:7px 10px;font-size:13px}
.row .who{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.row .who small{color:var(--fg2);margin-left:6px}.row .amt{white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right}
.up{color:var(--up)}.down{color:var(--down)}h2{font-size:12px;color:var(--fg2);font-weight:600;margin:12px 0 4px;text-transform:uppercase;letter-spacing:.02em}
.foot{display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:12px;color:var(--fg2)}
a.open{color:var(--accent);text-decoration:none;font-weight:600;cursor:pointer}a.open:hover{text-decoration:underline}
.empty{color:var(--fg2);font-size:13px;padding:8px 0}`;

/** The page script: speaks MCP Apps (postMessage JSON-RPC) and reads window.openai when ChatGPT gives it. */
const SCRIPT = `
(function(){
"use strict";
var KIND=document.documentElement.getAttribute("data-kind");
var root=document.getElementById("root");
var nextId=1,pending={};
function post(m){try{window.parent.postMessage(m,"*")}catch(e){}}
function request(method,params){var id=nextId++;post({jsonrpc:"2.0",id:id,method:method,params:params});return new Promise(function(ok,no){pending[id]={ok:ok,no:no};setTimeout(function(){if(pending[id]){delete pending[id];no(new Error("timeout"))}},10000)})}
function notify(method,params){post({jsonrpc:"2.0",method:method,params:params})}
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e}
function short(s,k){s=String(s||"");k=k||6;return s.length>2*k+3?s.slice(0,k)+"\\u2026"+s.slice(-k):s}
function num(s){var n=Number(s);return isFinite(n)?n:null}
function fmt(s,max){var n=num(s);if(n==null)return String(s==null?"\\u2014":s);var a=Math.abs(n);var d=max!=null?max:(a>=1000?2:a>=1?4:9);return n.toLocaleString("en-US",{maximumFractionDigits:d})}
function signed(s){var n=num(s);if(n==null)return String(s);return (n>0?"+":"")+fmt(s)}
function safeLink(u){return typeof u==="string"&&/^https:\\/\\/ergoscan\\.me\\//.test(u)?u:null}
function open(u){u=safeLink(u);if(!u)return;if(window.openai&&typeof window.openai.openExternal==="function"){window.openai.openExternal({href:u});return}
request("ui/open-link",{url:u}).catch(function(){window.open(u,"_blank","noopener")})}
function link(text,u){var a=el("a","open",text);var s=safeLink(u);if(s){a.href=s;a.target="_blank";a.rel="noopener";a.addEventListener("click",function(ev){ev.preventDefault();open(s)})}return a}
function fact(label,value){var f=el("div","fact");f.appendChild(el("b",null,value==null||value===""?"\\u2014":value));f.appendChild(el("span",null,label));return f}
// A holder row: the amount, then the share of the emission when it is known (the API rounds sharePct to 2 dp,
// so a 99.998 % holder read "100 %" next to rows with amounts only).
function holderAmt(h,emission){var a=num(h.amount),e=num(emission);var p=(a!=null&&e)?a/e*100:(typeof h.sharePct==="number"?h.sharePct:null);var sh=p==null||p<=0?"":p<0.01?"<0.01 %":(p>99.99&&p<100)?">99.99 %":fmt(p,2)+" %";return fmt(h.amount)+(sh?" \\u00b7 "+sh:"")}
function rowEl(who,sub,amt,cls,u){var r=el("div","row");var w=el("div","who");var s=safeLink(u);w.appendChild(s?link(who,s):el("span",null,who));if(sub)w.appendChild(el("small",null,sub));r.appendChild(w);r.appendChild(el("div","amt "+(cls||""),amt));return r}
function head(card,kicker,title,sub){var t=el("div","top");t.appendChild(el("div","kicker",kicker));card.appendChild(t);card.appendChild(el("h1",null,title));if(sub)card.appendChild(el("div","sub",sub))}
function foot(card,u,label){var f=el("div","foot");f.appendChild(el("span",null,"ErgoScan"));if(safeLink(u))f.appendChild(link(label||"Open on ergoscan.me \\u2192",u));card.appendChild(f)}

function drawTx(d,card){
  var m=d.meaning||{};
  head(card,"Transaction \\u00b7 "+(d.status||""),m.label||m.line||"Transaction",short(d.id,10));
  var facts=el("div","facts");
  facts.appendChild(fact("time (UTC)",d.time?String(d.time).replace("T"," ").replace("Z",""):"pending"));
  facts.appendChild(fact("block",d.height!=null?fmt(d.height,0):"mempool"));
  facts.appendChild(fact("confirmations",d.confirmations!=null?fmt(d.confirmations,0):"0"));
  facts.appendChild(fact("fee, ERG",d.fee&&d.fee.erg));
  if(m.protocol)facts.appendChild(fact("protocol",m.protocolName||m.protocol));
  card.appendChild(facts);
  if(m.line&&m.label&&m.line!==m.label)card.appendChild(el("div","sub",m.line));
  var flows=Array.isArray(d.flows)?d.flows:[];
  card.appendChild(el("h2",null,"Who gained and lost"));
  var rows=el("div","rows");
  flows.slice(0,8).forEach(function(f){var e=num(f.erg);var tok=Array.isArray(f.tokens)&&f.tokens.length?" \\u00b7 "+f.tokens.length+" token"+(f.tokens.length>1?"s":""):"";
    rows.appendChild(rowEl(f.name||short(f.address,8),f.name?short(f.address,5):(f.isWallet===false?"contract":""),signed(f.erg)+" ERG"+tok,e==null?"":e>0?"up":e<0?"down":"",f.link))});
  if(!flows.length)rows.appendChild(el("div","empty","No ERG or token changes."));
  if(flows.length>8)rows.appendChild(el("div","empty","+"+(flows.length-8)+" more"));
  card.appendChild(rows);
  foot(card,(d.links&&d.links.tx)||d.link);
}
function drawAddress(d,card){
  var tag=d.tag&&d.tag.name?d.tag.name:null;
  head(card,(d.kind||"address"),tag||short(d.address,10),tag?short(d.address,10):null);
  var b=d.balance||{};
  card.appendChild(el("div","big",fmt(b.confirmedErg)+" ERG"));
  var a=d.activity||{};
  var facts=el("div","facts");
  facts.appendChild(fact("tokens",b.tokenCount!=null?fmt(b.tokenCount,0):null));
  facts.appendChild(fact("transactions",a.txCount!=null?fmt(a.txCount,0):null));
  facts.appendChild(fact("first seen",a.firstSeen?String(a.firstSeen).slice(0,10):null));
  facts.appendChild(fact("last seen",a.lastSeen?String(a.lastSeen).slice(0,10):null));
  if(a.pendingTxs)facts.appendChild(fact("pending",fmt(a.pendingTxs,0)));
  card.appendChild(facts);
  var toks=Array.isArray(d.tokens)?d.tokens:[];
  if(toks.length){card.appendChild(el("h2",null,"Tokens"));var r=el("div","rows");toks.slice(0,5).forEach(function(t){r.appendChild(rowEl(t.name||short(t.tokenId,6),t.mark&&t.mark.level?"warning: "+t.mark.level:null,fmt(t.amount),"",t.link))});if(toks.length>5)r.appendChild(el("div","empty","+"+(toks.length-5)+" more"));card.appendChild(r)}
  var rec=Array.isArray(d.recent)?d.recent:[];
  if(rec.length){card.appendChild(el("h2",null,"Recent"));var q=el("div","rows");rec.slice(0,5).forEach(function(t){q.appendChild(rowEl(t.action||"transaction",t.protocolName||t.protocol||null,t.time?String(t.time).slice(0,10):"pending","",t.link))});card.appendChild(q)}
  foot(card,(d.links&&d.links.address)||d.link);
}
function drawToken(d,card){
  head(card,"Token"+(d.category?" \\u00b7 "+d.category:""),d.name||short(d.id,8),short(d.id,10));
  if(d.mark&&d.mark.warning)card.appendChild(el("div","sub",d.mark.warning));
  var p=d.price||{};
  if(p.usd!=null)card.appendChild(el("div","big","$"+fmt(p.usd,p.usd>=1?2:6)));
  var facts=el("div","facts");
  if(p.erg!=null)facts.appendChild(fact("price, ERG",fmt(p.erg,6)));
  facts.appendChild(fact("holders",d.holders!=null?fmt(d.holders,0):null));
  facts.appendChild(fact("transactions",d.transactions!=null?fmt(d.transactions,0):null));
  facts.appendChild(fact("emission",d.emission!=null?fmt(d.emission,2):null));
  facts.appendChild(fact("decimals",d.decimals));
  card.appendChild(facts);
  var top=Array.isArray(d.topHolders)?d.topHolders:[];
  if(top.length){card.appendChild(el("h2",null,"Top holders"));var r=el("div","rows");top.slice(0,5).forEach(function(h){r.appendChild(rowEl(h.label||short(h.address,8),h.label?short(h.address,5):null,holderAmt(h,d.emission),"",h.link))});card.appendChild(r)}
  if(Array.isArray(d.otherTokensWithThisName)&&d.otherTokensWithThisName.length)card.appendChild(el("div","sub",d.otherTokensWithThisName.length+" other tokens use this name: check the id."));
  foot(card,d.link);
}
function draw(d){
  if(!d||typeof d!=="object")return;
  root.textContent="";
  var card=el("div","card");
  if(d.found===false||d.error){head(card,"ErgoScan",d.message||d.error||"Not found",null);foot(card,d.link);root.appendChild(card);size();return}
  try{if(KIND==="tx")drawTx(d,card);else if(KIND==="address")drawAddress(d,card);else drawToken(d,card)}catch(e){card.appendChild(el("div","empty","Could not draw this result."))}
  root.appendChild(card);size();
}
var lastH=0,ready=false;
function size(){if(!ready)return;var h=Math.ceil(document.documentElement.getBoundingClientRect().height);if(h===lastH)return;lastH=h;notify("ui/notifications/size-changed",{width:Math.ceil(document.documentElement.getBoundingClientRect().width),height:h});
  if(window.openai&&typeof window.openai.notifyIntrinsicHeight==="function")window.openai.notifyIntrinsicHeight(h)}
if(typeof ResizeObserver==="function")new ResizeObserver(size).observe(document.documentElement);
function theme(ctx){if(!ctx)return;var t=ctx.theme;if(t==="light"||t==="dark"){document.documentElement.classList.remove("light","dark");document.documentElement.classList.add(t)}
  var v=ctx.styles&&ctx.styles.variables;if(v&&typeof v==="object"){for(var k in v){if(/^--[a-z0-9-]+$/.test(k)&&typeof v[k]==="string"&&v[k].length<200)document.documentElement.style.setProperty(k,v[k])}}}
window.addEventListener("message",function(ev){
  if(ev.source!==window.parent)return;var m=ev.data;if(!m||m.jsonrpc!=="2.0")return;
  if(m.id!=null&&pending[m.id]&&(m.result!==undefined||m.error!==undefined)){var p=pending[m.id];delete pending[m.id];m.error?p.no(m.error):p.ok(m.result);return}
  if(m.method==="ui/notifications/tool-result"){var r=m.params||{};draw(r.structuredContent||parseText(r))}
  else if(m.method==="ui/notifications/host-context-changed")theme(m.params);
  else if(m.method==="ui/resource-teardown"&&m.id!=null)post({jsonrpc:"2.0",id:m.id,result:{}});
  else if(m.method==="ping"&&m.id!=null)post({jsonrpc:"2.0",id:m.id,result:{}});
});
function parseText(r){try{var c=(r.content||[])[0];return c&&c.type==="text"?JSON.parse(c.text):null}catch(e){return null}}
// ChatGPT: the result is already on window.openai, and later changes come as an event.
function fromOpenai(){var o=window.openai;if(!o)return false;ready=true;if(o.theme)theme({theme:o.theme});if(o.toolOutput){draw(o.toolOutput);return true}return false}
window.addEventListener("openai:set_globals",function(){fromOpenai()});
if(!fromOpenai()){
  request("ui/initialize",{appInfo:{name:"ergoscan-card",version:"${VERSION}"},appCapabilities:{},protocolVersion:"2026-01-26"})
    .then(function(res){if(res&&res.hostContext)theme(res.hostContext);notify("ui/notifications/initialized",{});ready=true;size()})
    .catch(function(){});
}
size();
})();`;

/** The card page for one kind. */
export function cardHtml(kind: CardKind): string {
  return `<!DOCTYPE html>
<html lang="en" data-kind="${kind}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLES[kind]}</title>
<style>${STYLE}</style>
</head>
<body>
<div id="root"></div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
