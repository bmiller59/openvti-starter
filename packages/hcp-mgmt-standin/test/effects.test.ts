// The §5.1 consent effects: all six kinds in any order, an unknown kind or a
// bad detail falls back to its summary, the checklist text, and the policies.

import assert from "node:assert/strict";
import { test } from "node:test";

import { approveAll, declineAll, parseEffect, promptPolicy, readChecklist, renderChecklist, type ConsentView, type Effect } from "../src/index.js";

const SIX: Effect[] = [
  { kind: "hcpClient", summary: "Wayfare booking agent, run by Wayfare Travel Ltd", detail: { clientId: "did:key:z6MkFakeAgent", name: "Wayfare booking agent", operator: { id: "booking.example", name: "Wayfare Travel Ltd" } } },
  { kind: "hcpCategory", summary: "read travel_preferences", detail: { category: "travel_preferences", description: "travel preferences", actions: ["read"] } },
  { kind: "hcpPurpose", summary: "For: Book trips", detail: { purpose: "https://purposes.example/travel-booking", description: "Book trips" } },
  { kind: "hcpUseUntil", summary: "Each answer usable for up to 1 hour", detail: { maxUseSeconds: 3600 } },
  { kind: "hcpGrantTerm", summary: "Temporary, 4 hours", detail: { persistence: "temporary", expiresAt: "2026-11-25T14:00:05Z" } },
  { kind: "hcpDirectives", summary: "Does not follow your directives yet", detail: { followsDirectives: false } },
];

const EXPECTED_TEXT = [
  "[ ] Agent: Wayfare booking agent, run by Wayfare Travel Ltd (booking.example) (did:key:z6MkFakeAgent)",
  "[ ] read: travel_preferences (travel preferences)",
  "[ ] Purpose: Book trips (https://purposes.example/travel-booking)",
  "[ ] Each answer usable for up to 1 h after it is read",
  "[ ] Temporary access, ends 2026-11-25T14:00:05Z",
  "[ ] Does not follow your directives",
].join("\n");

test("the six kinds are read, whatever their order, and the checklist text is the same", () => {
  const inOrder = readChecklist(SIX);
  assert.deepEqual(inOrder.items.map((i) => i.kind), ["hcpClient", "hcpCategory", "hcpPurpose", "hcpUseUntil", "hcpGrantTerm", "hcpDirectives"]);
  assert.equal(renderChecklist(inOrder), EXPECTED_TEXT);
  const reversed = readChecklist([...SIX].reverse());
  assert.equal(renderChecklist(reversed), EXPECTED_TEXT);
  assert.equal(reversed.client?.clientId, "did:key:z6MkFakeAgent");
  assert.equal(reversed.mustChoosePurpose, false);
  // Control: a shuffled list with a missing kind renders differently.
  assert.notEqual(renderChecklist(readChecklist(SIX.slice(1))), EXPECTED_TEXT);
});

test("an unknown kind falls back to its summary and is listed last", () => {
  const checklist = readChecklist([{ kind: "hcpHostedBy", summary: "Hosted by Example Community", detail: { vtc: "x" } }, ...SIX]);
  assert.deepEqual(checklist.items[0], { kind: "summary", summary: "Hosted by Example Community", originalKind: "hcpHostedBy" });
  assert.equal(renderChecklist(checklist).split("\n").at(-1), "[ ] Hosted by Example Community");
});

test("a known kind with a detail of the wrong shape falls back to its summary", () => {
  assert.equal(parseEffect({ kind: "hcpUseUntil", summary: "up to an hour", detail: { maxUseSeconds: "3600" } }).kind, "summary");
  assert.equal(parseEffect({ kind: "hcpClient", summary: "some agent", detail: { clientId: "did:key:x" } }).kind, "summary");
  assert.equal(parseEffect({ kind: "hcpGrantTerm", summary: "a while", detail: { persistence: "temporary", expiresAt: "soon" } }).kind, "summary");
  assert.equal(parseEffect({ kind: "hcpDirectives", summary: "maybe" }).kind, "summary");
  // Control: the right shape is read.
  assert.equal(parseEffect({ kind: "hcpUseUntil", summary: "up to an hour", detail: { maxUseSeconds: 3600 } }).kind, "hcpUseUntil");
});

test("a grantId in an effect's detail is never read", () => {
  const item = parseEffect({ kind: "hcpGrantTerm", summary: "t", detail: { persistence: "temporary", expiresAt: "2026-11-25T14:00:05Z", grantId: "urn:uuid:00000000-0000-4000-8000-000000000999" } });
  assert.ok(!("grantId" in item));
});

test("a purpose with choose: true must be chosen, and is shown as a choice, not a fact", () => {
  const checklist = readChecklist([...SIX.filter((e) => e.kind !== "hcpPurpose"), { kind: "hcpPurpose", summary: "You choose", detail: { choose: true } }]);
  assert.equal(checklist.mustChoosePurpose, true);
  assert.match(renderChecklist(checklist), /\[ \] Purpose: you choose/);
});

const view = (effects: Effect[]): ConsentView => {
  const checklist = readChecklist(effects);
  return { checklist, text: renderChecklist(checklist), threadId: "urn:uuid:t", clientVid: "did:key:z6MkFakeAgent", expiresAt: "2026-11-25T10:05:00Z" };
};

test("the fixed policies", async () => {
  assert.deepEqual(await approveAll()(view(SIX)), { decision: "approve" });
  assert.deepEqual(await approveAll({ purpose: "https://purposes.example/x" })(view(SIX)), { decision: "approve", purpose: "https://purposes.example/x" });
  assert.deepEqual(await declineAll("no")(view(SIX)), { decision: "deny", reason: "no" });
});

test("the prompt shows the checklist, and asks for a purpose only when one must be chosen", async () => {
  const io = (answers: string[]) => {
    const out: string[] = [];
    return { out, io: { write: (t: string) => void out.push(t), question: async (q: string) => (out.push(q), answers.shift() ?? "") } };
  };
  const a = io(["y"]);
  assert.deepEqual(await promptPolicy(a.io)(view(SIX)), { decision: "approve" });
  assert.ok(a.out.join("").includes(EXPECTED_TEXT));
  assert.ok(!a.out.join("").includes("Which purpose"));

  const choose = [...SIX.filter((e) => e.kind !== "hcpPurpose"), { kind: "hcpPurpose", summary: "You choose", detail: { choose: true } }];
  const b = io(["y", "2"]);
  const choices = [
    { purpose: "https://purposes.example/a", description: "A" },
    { purpose: "https://purposes.example/b", description: "B" },
  ];
  assert.deepEqual(await promptPolicy(b.io, choices)(view(choose)), { decision: "approve", purpose: "https://purposes.example/b" });
  const c = io(["y", ""]);
  assert.equal((await promptPolicy(c.io, choices)(view(choose))).decision, "deny");
  const d = io(["n"]);
  assert.deepEqual(await promptPolicy(d.io)(view(SIX)), { decision: "deny" });
});
