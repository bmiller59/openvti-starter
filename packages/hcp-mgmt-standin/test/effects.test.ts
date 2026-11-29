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

// VTI A3 (request.rs \`effects\`): where an access detail names no purpose, the VTA adds one hcpPurpose with
// choose: true that names the purpose approving allows (the first configured one). Nothing is left to pick.
const CHOOSE_A3: Effect = { kind: "hcpPurpose", summary: "The agent named no purpose for some of what it asks. Approving allows: Carry out a task you asked the agent to do.", detail: { purpose: "https://registry.trustoverip.org/dtg/purpose/task-execution/1", description: "Carry out a task you asked the agent to do", choose: true } };

test("a choose: true purpose names what approving allows, and is shown as that, never as a pick", () => {
  const checklist = readChecklist([...SIX.filter((e) => e.kind !== "hcpPurpose"), CHOOSE_A3]);
  assert.deepEqual(checklist.purposes.map((p) => [p.purpose, p.choose]), [["https://registry.trustoverip.org/dtg/purpose/task-execution/1", true]]);
  assert.match(renderChecklist(checklist), /\[ \] Purpose: Carry out a task you asked the agent to do \(https:\/\/registry\.trustoverip\.org\/dtg\/purpose\/task-execution\/1\); the agent named none, approving allows this one/);
  assert.ok(!renderChecklist(checklist).includes("you choose"));
});

test("named and choose: true purposes together (an access detail without purposes beside one with): both read", () => {
  const checklist = readChecklist([...SIX, CHOOSE_A3]);
  assert.deepEqual(checklist.purposes.map((p) => p.choose), [false, true]);
  assert.ok(!checklist.items.some((i) => i.kind === "summary"));
});

test("a choose: true purpose that names no purpose (not VTI A3's shape) is shown by its summary", () => {
  const item = parseEffect({ kind: "hcpPurpose", summary: "You choose", detail: { choose: true } });
  assert.deepEqual(item, { kind: "summary", summary: "You choose", originalKind: "hcpPurpose" });
});

const view = (effects: Effect[]): ConsentView => {
  const checklist = readChecklist(effects);
  return { checklist, text: renderChecklist(checklist), threadId: "urn:uuid:t", clientVid: "did:key:z6MkFakeAgent", expiresAt: "2026-11-25T10:05:00Z" };
};

test("the fixed policies", async () => {
  assert.deepEqual(await approveAll()(view(SIX)), { decision: "approve" });
  assert.deepEqual(await declineAll("no")(view(SIX)), { decision: "deny", reason: "no" });
});

test("the prompt shows the checklist and asks only to approve or decline, a choose: true purpose included", async () => {
  const io = (answers: string[]) => {
    const out: string[] = [];
    return { out, io: { write: (t: string) => void out.push(t), question: async (q: string) => (out.push(q), answers.shift() ?? "") } };
  };
  const a = io(["y"]);
  assert.deepEqual(await promptPolicy(a.io)(view(SIX)), { decision: "approve" });
  assert.ok(a.out.join("").includes(EXPECTED_TEXT));
  assert.ok(!a.out.join("").includes("Which purpose"));

  const choose = [...SIX.filter((e) => e.kind !== "hcpPurpose"), CHOOSE_A3];
  const b = io(["y"]);
  assert.deepEqual(await promptPolicy(b.io)(view(choose)), { decision: "approve" });
  assert.ok(b.out.join("").includes("approving allows this one"));
  assert.ok(!b.out.join("").includes("Which purpose"));
  const d = io(["n"]);
  assert.deepEqual(await promptPolicy(d.io)(view(SIX)), { decision: "deny" });
});
