// The example in examples/end-to-end.ts runs, so it cannot fall behind the API.

import assert from "node:assert/strict";
import { test } from "node:test";

import { endToEnd } from "../examples/end-to-end.js";

test("the end-to-end example: pair, consent, seed, query, revoke, Telling…, notice, told", async () => {
  const lines = await endToEnd();
  const at = (re: RegExp) => lines.findIndex((l) => re.test(l));
  const order = [/^person: scanned/, /asks for access:\n\[ \] Agent: /, /^person: approved$/, /^agent: granted /, /^agent: "Prefers vegetarian meals/, /Telling "Wayfare booking agent"…$/, /^VTA: 1 revocation notice/, /was told at /, /^agent: query after the notice: no-grant$/, /^done: told$/];
  const positions = order.map(at);
  assert.ok(positions.every((p) => p >= 0), `missing: ${order.filter((_, i) => positions[i]! < 0).join(", ")}`);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "in the demo's order");
});
