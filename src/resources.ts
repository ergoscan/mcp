/**
 * MCP resources: the cards (MCP Apps `ui://` pages), a guide to the tools, and the reference pages of
 * the ErgoScan skills. All static: nothing here calls the API.
 */

import { SITE } from "./api.js";
import { CARD_MIME, CARD_URIS, cardHtml, SKYBRIDGE_MIME, SKYBRIDGE_URIS, type CardKind } from "./card.js";
import { REFERENCES } from "./references.js";
import type { Tool } from "./tools/types.js";

export const GUIDE_URI = "ergoscan://guide";
const REFERENCE_URI = (id: string) => `ergoscan://reference/${id}`;

/** What every card page may ask of the host: nothing outside (no connect, no outside images or fonts). */
const CARD_META = { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false } };
const OPENAI_CARD_META = { "openai/widgetDescription": "A compact ErgoScan card of the result; the model has the same data as text.", "openai/widgetPrefersBorder": true };
/**
 * ChatGPT: the app's own domain (for "open in app" and links; required to list an app with cards) and the
 * one place a card may send the reader, ergoscan.me pages. In the openai/* keys only: other hosts read
 * ui.domain as the sandbox origin, so it stays unset there.
 */
const OPENAI_DOMAIN_META = {
  "openai/widgetDomain": SITE,
  "openai/widgetCSP": { connect_domains: [], resource_domains: [], redirect_domains: [SITE] },
};

const KINDS: CardKind[] = ["tx", "address", "token"];
const CARD_NAMES: Record<CardKind, string> = { tx: "Transaction card", address: "Address card", token: "Token card" };

/** The guide: when to use which tool, in one page (built from the tools themselves). */
export function guideText(tools: readonly Tool[], instructions: string): string {
  return [
    "# ErgoScan MCP: which tool for what",
    "",
    instructions,
    "",
    "## Tools",
    "",
    ...tools.map((t) => `- **${t.name}** (${t.title}): ${t.description}`),
    "",
    "## Reference pages",
    "",
    ...REFERENCES.map((r) => `- ${REFERENCE_URI(r.id)}: ${r.title}. ${r.description}`),
    "",
  ].join("\n");
}

export function listResources() {
  return [
    { uri: GUIDE_URI, name: "guide", title: "Which ErgoScan tool for what", description: "Every tool with when to use it, and the rules of the answers.", mimeType: "text/markdown" },
    ...REFERENCES.map((r) => ({ uri: REFERENCE_URI(r.id), name: r.id, title: r.title, description: r.description, mimeType: "text/markdown" })),
    ...KINDS.map((k) => ({ uri: CARD_URIS[k], name: `${k}-card`, title: CARD_NAMES[k], description: `MCP Apps card drawn for ${k === "tx" ? "explain_transaction" : k === "address" ? "describe_address" : "get_token"}.`, mimeType: CARD_MIME })),
  ];
}

/** resources/read: the contents, or null for an unknown URI. */
export function readResource(uri: string, tools: readonly Tool[], instructions: string) {
  if (uri === GUIDE_URI) return { contents: [{ uri, mimeType: "text/markdown", text: guideText(tools, instructions) }] };
  const ref = REFERENCES.find((r) => REFERENCE_URI(r.id) === uri);
  if (ref) return { contents: [{ uri, mimeType: "text/markdown", text: ref.text }] };
  for (const k of KINDS) {
    if (uri === CARD_URIS[k]) return { contents: [{ uri, mimeType: CARD_MIME, text: cardHtml(k), _meta: { ...CARD_META, ...OPENAI_DOMAIN_META } }] };
    if (uri === SKYBRIDGE_URIS[k]) return { contents: [{ uri, mimeType: SKYBRIDGE_MIME, text: cardHtml(k), _meta: { ...CARD_META, ...OPENAI_CARD_META, ...OPENAI_DOMAIN_META } }] };
  }
  return null;
}
