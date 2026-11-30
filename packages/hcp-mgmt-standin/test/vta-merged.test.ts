// The fake VTA answers as VTI main's merged HCP provider does (A3 #2867, A4 #2880, A5 #2871, the sweep #2875, the
// A9 transcript #2874) and as A6 (#2882) projects its log, and the stand-in reads those answers. Each test names
// the VTI behaviour it pins.

import assert from "node:assert/strict";
import { test } from "node:test";

import { rejectWith, type TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import { signTrustTask } from "@openvtc/trust-tasks-proof";
import { packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";

import { ASK, QUERY } from "../../hcp-agent-client/test/harness.js";
import { proofPurposeOf } from "../src/index.js";
import { pairwiseSubjectId } from "./fake-vta.js";
import { setup, type Setup } from "./setup.js";

async function pairAndAsk(s: Setup, ask = ASK) {
  return s.client.requestGrant(ask, {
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
  // VTI #2935: the attempts the notice took, and the latest useUntil disclosed under the grant.
  const reads = await s.standin.audit({ client: s.client.vid, eventType: "context.read" });
  assert.ok(reads.kind === "events");
  const latestUse = reads.events.flatMap((e) => (e.disclosed ?? []).map((d) => d.useUntil)).sort().at(-1);
  assert.deepEqual(event.data, { outcome: "delivered", noticeId: seen[0]!.payload.noticeId, attempts: 2, lastUseUntil: latestUse });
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

// ── The V0 contract (VTI main 1cb1ab7f0a: #2899, #2905, #2906; the demo contract §2) ─────────────────────────────

test("notice: the ack is lost, so the next attempt is a fresh document; the agent acknowledges again but handles it once, delivered once", async () => {
  const s = setup();
  const { grantId } = await revokedAfterARead(s);
  let attempt = 0;
  const seen = watchNotices(s, async (wire) => {
    const ack = await s.client.receive(wire);
    return ++attempt === 1 ? undefined : ack; // the first acknowledgement never reaches the VTA
  });
  assert.equal(await s.vta.deliverNotices(), 0, "no acknowledgement, not delivered");
  assert.equal(s.client.processedNotices().length, 1, "the agent handled the first attempt");
  assert.equal(s.client.grant(grantId), undefined);
  assert.equal(await s.vta.deliverNotices(), 1);
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0]!.id, seen[1]!.id);
  assert.equal(seen[1]!.threadId, seen[0]!.payload.noticeId);
  assert.equal(s.client.processedNotices().length, 1, "handled once");
  const read = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  assert.ok(read.kind === "events");
  assert.deepEqual(read.events.map((e) => e.data?.outcome), ["delivered"]);
});

test("notice: an answer on the thread that is not from the VID the notice was sent to is not an acknowledgement", async () => {
  const s = setup();
  await revokedAfterARead(s);
  const { provider: P, contextClient: C, management: M } = s.world;
  watchNotices(s, async (_wire, notice) => {
    const forged = signTrustTask(
      { id: s.world.ids.next(), type: `${notice.type}#response`, issuer: M.vid, recipient: P.vid, issuedAt: s.world.clock.tick(), threadId: notice.threadId, payload: {} },
      M.signer,
      { proofPurpose: "authentication", created: new Date(s.world.clock.now()) },
    );
    return packTrustTask(forged as never, { senderVid: C.vid, receiverVid: P.vid, keys: { senderSigningKey: C.sigPriv, receiverEncryptionKey: P.encPub } });
  });
  assert.equal(await s.vta.deliverNotices(), 0);
  const read = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  assert.ok(read.kind === "events");
  assert.equal(read.events.length, 0);
});

test("governance: revoke, audit/read, the summary and a tokenless create are from the Management Client DID, carry no accessToken, and prove authentication; the decision proves assertionMethod", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.standin.createEntry({ text: "Window seat.", categories: ["travel_preferences"] });
  await s.standin.audit({ accessToken: "hcp_at_slipped_in" } as never);
  await s.standin.summary({ accessToken: "hcp_at_slipped_in" } as never);
  await s.standin.revoke(granted.grantId);
  const kinds = s.standinSent.map((d) => d.type.split("#")[0]!.replace("https://trusttasks.org/spec/", ""));
  for (const k of ["task-consent/decision/0.2", "hcp/entries/create/0.1", "hcp/audit/read/0.1", "hcp/disclosures/summary/0.1", "hcp/grants/revoke/0.1"]) assert.ok(kinds.includes(k), k);
  for (const d of s.standinSent) {
    assert.equal(d.issuer, s.world.management.vid, d.type);
    assert.ok(!("accessToken" in (d.payload as object)), d.type);
    assert.equal(proofPurposeOf(d), d.type.includes("task-consent/decision") ? "assertionMethod" : "authentication", d.type);
  }
});

test("create (#2905): the answer is the whole Entry under the pairwise id, the operator too; the audit names the person by it; a re-delivery gets the same answer and no second event", async () => {
  const s = setup();
  const { provider: P, management: M } = s.world;
  const created = await s.standin.createEntry({ text: "Aisle seat.", categories: ["travel_preferences"] });
  assert.ok(created.kind === "created");
  const subject = pairwiseSubjectId(M.vid);
  const entry = created.entry as { subject: { id: string }; record: { provenance: { assertedBy: { id: string }; submittedByClient: { id: string; operator: { id: string } } } } };
  assert.equal(entry.subject.id, subject);
  assert.equal(entry.record.provenance.assertedBy.id, subject);
  assert.equal(entry.record.provenance.submittedByClient.id, M.vid);
  assert.equal(entry.record.provenance.submittedByClient.operator.id, subject, "never the admin DID");
  const events = await s.standin.audit({ eventType: "context.created" });
  assert.ok(events.kind === "events");
  assert.deepEqual(events.events[0]!.participants.authorizingPrincipal, { id: subject });

  // The same document twice: the same answer, one context.created.
  const doc = signTrustTask(
    {
      id: s.world.ids.next(),
      type: "https://trusttasks.org/spec/hcp/entries/create/0.1",
      issuer: M.vid,
      recipient: P.vid,
      issuedAt: s.world.clock.tick(),
      payload: { schema: "https://hcp.example/spec/entry/2.0", subject: { id: "urn:uuid:anything" }, content: { profile: "https://hcp.example/spec/content/text", value: "Twice." }, classification: { categories: ["travel_preferences"] }, assertion: { declarationType: "person-declared" }, record: { provenance: { source: "person-input" } } },
    },
    M.signer,
    { proofPurpose: "authentication", created: new Date(s.world.clock.now()) },
  );
  const send = async () => {
    const wire = await packTrustTask(doc as never, { senderVid: M.vid, receiverVid: P.vid, keys: { senderSigningKey: M.sigPriv, receiverEncryptionKey: P.encPub } });
    return (await unpackTrustTask(await s.vta.mgmtCarrier(wire), { recipientVid: M.vid, keys: { receiverDecryptionKey: M.encPriv, senderSigningKey: P.sigPub } })).document as { threadId?: string; payload: { entry: { subject: { id: string }; id: string } } };
  };
  const first = await send();
  const second = await send();
  assert.equal(first.threadId, doc.id, "no threadId on the request: the reply is on its id");
  assert.deepEqual(second.payload, first.payload);
  assert.equal(first.payload.entry.subject.id, subject, "the sent subject.id is ignored");
  const after = await s.standin.audit({ eventType: "context.created" });
  assert.ok(after.kind === "events");
  assert.equal(after.events.length, 2, "the stand-in's create and the one re-delivered document");
});

/** A write grant for the Context Client, and a raw `hcp/entries/create` under its token from any party the World knows. */
async function writeGrant(s: Setup) {
  const { provider: P, contextClient: C } = s.world;
  const writeAsk = { access: [{ ...ASK.access[0]!, actions: ["read", "write"] }] } as typeof ASK;
  const granted = await pairAndAsk(s, writeAsk);
  assert.ok(granted.kind === "granted");
  const token = (s.client as unknown as { wallet: { tokenFor(g: string): string } }).wallet.tokenFor(granted.grantId);
  const create = async (categories: string[], from = C, accessToken = token) => {
    const doc = signTrustTask(
      {
        id: s.world.ids.next(),
        type: "https://trusttasks.org/spec/hcp/entries/create/0.1",
        issuer: from.vid,
        recipient: P.vid,
        issuedAt: s.world.clock.tick(),
        payload: { accessToken, schema: "https://hcp.example/spec/entry/2.0", subject: { id: "urn:uuid:grant-subject" }, content: { profile: "https://hcp.example/spec/content/text", value: "Booked an aisle seat." }, classification: { categories }, assertion: { declarationType: "person-declared" }, record: { provenance: { source: "person-input" } } },
      },
      from.signer,
      { proofPurpose: "authentication", created: new Date(s.world.clock.now()) },
    );
    const wire = await packTrustTask(doc as never, { senderVid: from.vid, receiverVid: P.vid, keys: { senderSigningKey: from.sigPriv, receiverEncryptionKey: P.encPub } });
    return (await unpackTrustTask(await s.vta.mgmtCarrier(wire), { recipientVid: from.vid, keys: { receiverDecryptionKey: from.encPriv, senderSigningKey: P.sigPub } })).document as { type: string; payload: any };
  };
  return { granted, create };
}

test("create under a token (a Context Client's write) answers a Disclosure with its ref, not the Entry; a read-only grant's token is refused", async () => {
  const s = setup();
  const { create } = await writeGrant(s);
  const ok = await create(ASK.access[0]!.categories as string[]);
  assert.equal(ok.type, "https://trusttasks.org/spec/hcp/entries/create/0.1#response");
  assert.deepEqual(Object.keys(ok.payload.entry).sort(), ["assertion", "classification", "content", "ref", "standing", "useUntil", "version"]);
  const outside = await create(["health"]);
  assert.equal(outside.payload.code, "permissionDenied");
});

test("create under a token, binding before status (VTI #2939, trust-tasks #1427): a dead token is permissionDenied from another VID, hcp:invalidToken only from its client", async () => {
  const categories = ASK.access[0]!.categories as string[];
  // Revoked.
  const r = setup();
  const { granted, create } = await writeGrant(r);
  assert.equal((await r.standin.revoke(granted.grantId)).kind, "revoked");
  assert.equal((await create(categories, r.world.management)).payload.code, "permissionDenied");
  assert.equal((await create(categories)).payload.code, "hcp:invalidToken");
  // Expired.
  const e = setup();
  const live = await writeGrant(e);
  e.world.clock.advance(5 * 24 * 3600);
  assert.equal((await live.create(categories, e.world.management)).payload.code, "permissionDenied");
  assert.equal((await live.create(categories)).payload.code, "hcp:invalidToken");
  // Unknown: hcp:invalidToken whoever sends it.
  assert.equal((await live.create(categories, e.world.management, "hcp_at_never_issued")).payload.code, "hcp:invalidToken");
  assert.equal((await live.create(categories, e.world.contextClient, "hcp_at_never_issued")).payload.code, "hcp:invalidToken");
});

test("notice data (VTI #2935): the stand-in's last-usable time is data.lastUseUntil when the event carries it", async () => {
  // A copy disclosed by a create under the token, later than the read's, is in the VTA's lastUseUntil (revoke.rs
  // last_use_until) but not in any context.read: the stand-in must take the event's time, not work it out.
  const s = setup();
  const { granted, create } = await writeGrant(s);
  await s.client.query(granted.grantId, QUERY);
  s.world.clock.advance(1800);
  const created = await create(ASK.access[0]!.categories as string[]);
  const createdUseUntil = created.payload.entry.useUntil as string;
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  watchNotices(s, async (_wire, notice) => agentError(s, notice, "permissionDenied", false));
  await s.vta.deliverNotices();

  const notified = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  const reads = await s.standin.audit({ client: s.client.vid, eventType: "context.read" });
  assert.ok(notified.kind === "events" && reads.kind === "events");
  const data = notified.events[0]!.data!;
  assert.equal(data.outcome, "abandoned");
  assert.equal(data.attempts, 1);
  assert.equal(data.lastUseUntil, createdUseUntil);
  const latestRead = reads.events.flatMap((e) => (e.disclosed ?? []).map((d) => d.useUntil)).sort().at(-1)!;
  assert.ok(Date.parse(latestRead) < Date.parse(createdUseUntil), "the case under test: the event's time is not the reads'");

  const st = await s.standin.telling({ grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt });
  assert.equal(st.state, "notTold");
  assert.equal(st.state === "notTold" && st.usableUntil, createdUseUntil);
});

test("notice data (before VTI #2935): with no data.lastUseUntil the stand-in falls back to the grant's context.read", async () => {
  const s = setup({ vta: { noticeDataBefore2935: true } });
  const { granted, create } = await writeGrant(s);
  await s.client.query(granted.grantId, QUERY);
  s.world.clock.advance(1800);
  const created = await create(ASK.access[0]!.categories as string[]);
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  watchNotices(s, async (_wire, notice) => agentError(s, notice, "permissionDenied", false));
  await s.vta.deliverNotices();

  const notified = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  const reads = await s.standin.audit({ client: s.client.vid, eventType: "context.read" });
  assert.ok(notified.kind === "events" && reads.kind === "events");
  assert.deepEqual(Object.keys(notified.events[0]!.data!).sort(), ["noticeId", "outcome"]);
  const latestRead = reads.events.flatMap((e) => (e.disclosed ?? []).map((d) => d.useUntil)).sort().at(-1)!;

  const st = await s.standin.telling({ grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt });
  assert.equal(st.state, "notTold");
  assert.equal(st.state === "notTold" && st.usableUntil, latestRead);
  assert.notEqual(latestRead, created.payload.entry.useUntil, "the fallback sees only context.read");
});
