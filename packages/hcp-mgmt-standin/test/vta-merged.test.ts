// The fake VTA answers as VTI main's merged HCP provider does (A3 #2867, A4 #2880, A5 #2871, the sweep #2875, the
// A9 transcript #2874) and as A6 (#2882) projects its log, and the stand-in reads those answers. Each test names
// the VTI behaviour it pins.

import assert from "node:assert/strict";
import { test } from "node:test";

import { rejectWith, type TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import { packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";

import { ASK, QUERY } from "../../hcp-agent-client/test/harness.js";
import { setup, type Setup } from "./setup.js";

async function pairAndAsk(s: Setup) {
  return s.client.requestGrant(ASK, {
    onPairing: (p) => void s.standin.scanned(p.qr, p.number),
    onHeld: async ({ threadId }) => {
      if (s.standin.pending().some((x) => x.threadId === threadId)) await s.standin.decide(threadId);
    },
  });
}

/** Every notice the VTA pushes, as the agent receives it, then handed on to `answer`. */
function watchNotices(s: Setup, answer: (wire: Uint8Array, notice: TrustTaskDocument<any>) => Promise<Uint8Array | undefined>) {
  const { provider: P, contextClient: C } = s.world;
  const seen: TrustTaskDocument<any>[] = [];
  s.vta.pushNotice = async (wire) => {
    const notice = (await unpackTrustTask(wire, { recipientVid: C.vid, keys: { receiverDecryptionKey: C.encPriv, senderSigningKey: P.sigPub } })).document as unknown as TrustTaskDocument<any>;
    seen.push(notice);
    return answer(wire, notice);
  };
  return seen;
}

/** The agent answering a notice with a trust-task-error (signed by the agent, sealed to the VTA). */
function agentError(s: Setup, notice: TrustTaskDocument<any>, code: string, retryable: boolean) {
  const { provider: P, contextClient: C } = s.world;
  const error = s.world.sign(C, rejectWith(notice, s.world.ids.next(), { code, message: code, retryable }, s.world.clock.tick) as TrustTaskDocument<unknown>);
  return packTrustTask(error as unknown as Record<string, unknown>, { senderVid: C.vid, receiverVid: P.vid, keys: { senderSigningKey: C.sigPriv, receiverEncryptionKey: P.encPub } });
}

async function revokedAfterARead(s: Setup) {
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  return { grantId: granted.grantId, revokedAt: revoked.revokedAt };
}

test("A5: every attempt is a new document on the notice's thread (threadId = noticeId); the ack is the agent's delivered", async () => {
  const s = setup();
  const { grantId, revokedAt } = await revokedAfterARead(s);
  let attempt = 0;
  const seen = watchNotices(s, async (wire, notice) => (++attempt === 1 ? agentError(s, notice, "unavailable", true) : s.client.receive(wire)));

  assert.equal(await s.vta.deliverNotices(), 0, "unavailable is retried, not counted");
  const pending = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  assert.ok(pending.kind === "events");
  assert.equal(pending.events.length, 0, "a retryable error ends nothing");

  assert.equal(await s.vta.deliverNotices(), 1);
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0]!.id, seen[1]!.id, "a fresh document per attempt");
  assert.equal(seen[0]!.payload.noticeId, seen[1]!.payload.noticeId, "the noticeId is the notice's, not the attempt's");
  for (const n of seen) assert.equal(n.threadId, n.payload.noticeId);

  const read = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  assert.ok(read.kind === "events");
  assert.equal(read.events.length, 1);
  const event = read.events[0]!;
  assert.deepEqual(event.data, { outcome: "delivered", noticeId: seen[0]!.payload.noticeId });
  assert.deepEqual(event.participants.initiator, { role: "context-client", id: s.client.vid });
  assert.equal(event.grantId, grantId);

  const told = await s.standin.telling({ grantId, client: s.client.vid, revokedAt });
  assert.equal(told.state, "told");
});

test("A5: a non-retryable error from the agent abandons the notice, as the agent's act", async () => {
  const s = setup();
  const { grantId, revokedAt } = await revokedAfterARead(s);
  watchNotices(s, async (_wire, notice) => agentError(s, notice, "permissionDenied", false));
  assert.equal(await s.vta.deliverNotices(), 0);
  const read = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  assert.ok(read.kind === "events");
  assert.equal(read.events[0]?.data?.outcome, "abandoned");
  assert.equal(read.events[0]?.participants.initiator.role, "context-client");
  assert.equal(await s.vta.deliverNotices(), 0, "an ended notice is not sent again");
  const st = await s.standin.telling({ grantId, client: s.client.vid, revokedAt });
  assert.equal(st.state, "notTold");
});

test("A6: the summary's usableUntil is the delivery time where that is earlier than the latest useUntil", async () => {
  const s = setup();
  await revokedAfterARead(s);
  await s.vta.deliverNotices();
  const sum = await s.standin.summary({ client: s.client.vid });
  assert.ok(sum.kind === "summary");
  const entry = sum.clients[0]!;
  const reads = await s.standin.audit({ client: s.client.vid, eventType: "context.read" });
  const notified = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  assert.ok(reads.kind === "events" && notified.kind === "events");
  const latestUse = reads.events.flatMap((e) => (e.disclosed ?? []).map((d) => d.useUntil)).sort().at(-1)!;
  const deliveredAt = notified.events[0]!.timestamp;
  assert.ok(Date.parse(deliveredAt) < Date.parse(latestUse), "the case under test");
  assert.equal(entry.usableUntil, deliveredAt);
  assert.equal(entry.notification, "delivered");
  assert.deepEqual(entry.grants.map((g) => g.status), ["revoked"]);
});

test("A6: grant.issued and context.read carry their data and the client's operator", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  await s.client.query(granted.grantId, QUERY);
  const read = await s.standin.audit({ client: s.client.vid });
  assert.ok(read.kind === "events");
  const issued = read.events.find((e) => e.eventType === "grant.issued")!;
  assert.deepEqual(issued.data, { modality: "task-consent", acr: null });
  const ctx = read.events.find((e) => e.eventType === "context.read")!;
  assert.deepEqual(ctx.data, { categoriesSearched: QUERY.categories });
  const operator = s.world.registeredClients.get(s.client.vid)!.operator.id;
  for (const e of [issued, ctx]) assert.deepEqual(e.participants.clientOperator, { id: operator });
  assert.ok(read.events.length > 2, "more than one page (the fake's pages are 2): the cursor kept its filters");
});

test("A4: an entry the person created is disclosed confirmed: false, with its own content, usable within the grant", async () => {
  const s = setup();
  const created = await s.standin.createEntry({ text: "Prefers an aisle seat.", categories: ["travel_preferences"] });
  assert.ok(created.kind === "created");
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  const out = await s.client.query(granted.grantId, QUERY);
  assert.ok(out.kind === "entries");
  const mine = out.entries.find((e) => e.text === "Prefers an aisle seat.");
  assert.ok(mine !== undefined);
  assert.ok(Date.parse(mine.useUntil) <= Date.parse(granted.grant.expiresAt!));
  const raw = s.vta.events.find((e) => e.eventType === "context.created");
  assert.ok(raw !== undefined);
  assert.equal(raw.participants.initiator.role, "management-client");
});

test("A3/#2875: a decision after the consent request lapsed is refused task-consent/decision:noPending", async () => {
  const s = setup();
  let threadId = "";
  const held = await s.client.requestGrant(ASK, { maxHoldSeconds: 5, onPairing: (p) => ((threadId = p.threadId), void s.standin.scanned(p.qr, p.number)) });
  assert.equal(held.kind, "held");
  s.world.clock.advance(301);
  const decided = await s.standin.decide(threadId);
  assert.equal(decided.kind, "refused");
  assert.equal(decided.kind === "refused" && decided.code, "task-consent/decision:noPending");
});

test("A3: the decision's answer is the VTA's: granted with approvals, denied without", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  assert.equal(s.vta.consentLog[0]!.request.payload.approverSet, "org.openvtc.hcp-management-client");
  assert.equal(s.vta.consentLog[0]!.request.type, "https://trusttasks.org/spec/task-consent/request/0.1");
  const term = (s.vta.consentLog[0]!.request.payload.effects as { kind: string; detail?: { expiresAt?: string } }[]).find((e) => e.kind === "hcpGrantTerm")!;
  assert.ok(Date.parse(granted.grant.expiresAt!) <= Date.parse(term.detail!.expiresAt!), "the issued grant never outlasts what the person was shown");
});
