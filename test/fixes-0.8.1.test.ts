/**
 * 0.8.1: a meaning says the protocol's name (`protocolName`, from the API since 21 Dec 2026), not its
 * id; an API without the name still gives the id.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { meaningBrief } from "../src/tools/chain.js";
import { meaningLine, meaningView } from "../src/tools/explain-transaction.js";

// Live meaning of d45c440e…e444 (21 Dec 2026): a Rosen Pandora test watcher's fraud report.
const PANDORA = {
  v: 17, action: "service", protocol: "rosenpandora", protocolName: "Rosen Pandora (test)", service: true,
  actor: "9fNurBvmznKrQpYexzF3d9Azdg2NmhQqNCbgBzzs47CR45dpZPv", count: 8, sub: "bridge-fraud",
};

test("the line says the protocol's name; without one, its id", () => {
  assert.equal(meaningLine(PANDORA), "Protocol upkeep (Rosen Pandora (test)) by 9fNurB…pZPv");
  const { protocolName: _, ...old } = PANDORA;
  assert.equal(meaningLine(old), "Protocol upkeep (rosenpandora) by 9fNurB…pZPv");
  // Chain-level actions still name no protocol.
  assert.ok(!(meaningLine({ action: "rent", protocol: "ergo", protocolName: "Ergo" }) ?? "").includes("(Ergo)"));
});

test("structured meanings carry protocolName next to the id", () => {
  const view = meaningView(PANDORA)!;
  assert.equal(view.protocol, "rosenpandora");
  assert.equal(view.protocolName, "Rosen Pandora (test)");
  assert.equal(meaningView({ action: "send" })!.protocolName, null);
  const brief = meaningBrief(PANDORA)!;
  assert.equal(brief.protocol, "rosenpandora");
  assert.equal(brief.protocolName, "Rosen Pandora (test)");
  assert.equal(Object.hasOwn(meaningBrief({ action: "send" })!, "protocolName"), false);
});
