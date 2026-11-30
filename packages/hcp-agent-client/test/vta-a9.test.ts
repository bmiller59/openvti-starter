// The agent client against a fake VTA built from VTI's own demo transcript (A9, test/vta-a9.ts): the V0 contract's
// agent side, in test-order step 2's list. Hermetic and deterministic (fixed DEMO ONLY keys, ids and clock).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";
import { signTrustTask } from "@openvtc/trust-tasks-proof";

import { HcpAgentClient, identityFromKeys, type ProcessedNotice } from "../src/index.js";
import { A9Vta, HOLD_SECONDS, readA9 } from "./vta-a9.js";

const PURPOSE = "https://registry.trustoverip.org/dtg/purpose/task-execution/1";
const OTHER_PURPOSE = "https://registry.trustoverip.org/dtg/purpose/personalisation/1";
const REVOKED = "https://trusttasks.org/spec/hcp/grants/revoked/0.1";

function setup(options: { onRevoked?: (n: ProcessedNotice) => void } = {}) {
  const vta = new A9Vta();
  const held: { threadId: string; retryAfter: number; at: number }[] = [];
  const client = new HcpAgentClient({
    identity: identityFromKeys(vta.agent.sigPriv, vta.agent.encPriv), // DEMO ONLY keys
    provider: { vid: vta.vta.vid, signingKey: vta.vta.sigPub, encryptionKey: vta.vta.encPub },
    carrier: vta.carrier,
    clock: { now: vta.clock.now, issue: vta.clock.tick, sleep: async (s) => vta.clock.advance(s) },
    newId: () => `urn:uuid:${createHash("sha256").update(vta.ids.next()).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5")}`,
    ...options,
  });
  return { vta, client, held };
}

/** Ask with the transcript's own grant request; the person approves on the first hold. */
async function granted(s = setup()) {
  const outcome = await s.client.requestGrant(s.vta.ask() as never, {
    onHeld: ({ threadId, retryAfter }) => {
      s.held.push({ threadId, retryAfter, at: s.vta.clock.now() });
      if (s.held.length === 1) s.vta.approve(threadId);
    },
  });
  if (outcome.kind !== "granted") throw new Error(`expected a grant, got ${JSON.stringify(outcome)}`);
  return { ...s, outcome };
}

test("A9 vendored: the transcript is the pinned VTI file, and the fake answers with its documents", () => {
  const source = JSON.parse(readFileSync(new URL("vectors/vta-a9/SOURCE.json", import.meta.url), "utf8")) as { files: Record<string, string> };
  for (const [file, sha256] of Object.entries(source.files)) {
    assert.equal(createHash("sha256").update(readFileSync(new URL(`vectors/vta-a9/${file}`, import.meta.url))).digest("hex"), sha256);
  }
  const docs = readA9();
  assert.ok(docs.length >= 40, `${docs.length} documents`);
  // The transcript's own rules the fake follows: every VTA reply's threadId is the request's threadId, else its id;
  // the notice's threadId is its noticeId; the acknowledgement is a #response on it from the agent.
  for (let i = 1; i < docs.length; i++) {
    const reply = docs[i]!;
    const request = docs[i - 1]!;
    if (reply.from !== "VTA" || request.to !== "VTA" || reply.carrier === "REST") continue;
    assert.equal(reply.doc.threadId, request.doc.threadId ?? request.doc.id, `§${reply.section} ${reply.type}`);
  }
  const notice = docs.find((d) => d.type === REVOKED)!.doc;
  const ack = docs.find((d) => d.type === `${REVOKED}#response`)!.doc;
  assert.equal(notice.threadId, notice.payload.noticeId);
  assert.notEqual(notice.id, notice.payload.noticeId);
  assert.deepEqual([ack.threadId, ack.issuer, ack.recipient, ack.payload], [notice.payload.noticeId, notice.recipient, notice.issuer, {}]);
});

test("hold, retryAfter, resubmit on the thread, grant: each reply matched on the request's threadId, not its id", async () => {
  const s = await granted();
  assert.equal(s.held.length, 1);
  assert.equal(s.held[0]!.retryAfter, 5, "the transcript's hint");
  const [first, second] = s.vta.received;
  assert.equal(first!.replyType, "https://trusttasks.org/spec/trust-task-next-step/0.1");
  assert.equal(second!.replyType, "https://trusttasks.org/spec/hcp/grants/request/0.1#response");
  assert.ok(Date.parse(second!.request.issuedAt!) - s.held[0]!.at >= 5000, "waited retryAfter before resubmitting");
  // The resubmission is a fresh document on the first one's thread; its reply carries that threadId (VTI #2906).
  assert.notEqual(second!.request.id, first!.request.id);
  assert.equal(second!.request.threadId, first!.request.threadId);
  assert.notEqual(second!.request.id, second!.request.threadId);
  assert.equal(second!.replyThreadId, second!.request.threadId);
  assert.equal(s.outcome.tokenCount, 1);
  assert.equal(s.outcome.tokenExpiresAt, s.vta.grants[0]!.expiresAt, "tokenExpiresAt is the grant's expiresAt");
});

test("the fake answers a request with no threadId on its id (VTI #2906: threadId, else id)", async () => {
  const { vta } = await granted();
  const doc = signTrustTask(
    { id: "urn:uuid:00000000-0000-4000-8000-00000000aaaa", type: "https://trusttasks.org/spec/hcp/entries/query/0.1", issuer: vta.agent.vid, recipient: vta.vta.vid, issuedAt: vta.clock.tick(), payload: { accessToken: vta.grants[0]!.tokens[0]!, purpose: PURPOSE, query: "seat" } },
    vta.agent.signer,
    { proofPurpose: "authentication", created: new Date(vta.clock.now()) },
  );
  const wire = await packTrustTask(doc as never, { senderVid: vta.agent.vid, receiverVid: vta.vta.vid, keys: { senderSigningKey: vta.agent.sigPriv, receiverEncryptionKey: vta.vta.encPub } });
  const reply = (await unpackTrustTask(await vta.carrier(wire), { recipientVid: vta.agent.vid, keys: { receiverDecryptionKey: vta.agent.encPriv, senderSigningKey: vta.vta.sigPub } })).document;
  assert.equal(reply.threadId, doc.id);
});

test("query: the default cap is 5, maxEntries above 20 is cut to 20, never padded; useUntil is the lesser of now + 1 h and expiresAt", async () => {
  const { vta, client, outcome } = await granted();
  vta.entries = Array.from({ length: 25 }, (_, i) => ({ text: `Entry ${i + 1}`, category: "preferences" }));
  const five = await client.query(outcome.grantId, { query: "seat", purpose: PURPOSE });
  assert.ok(five.kind === "entries");
  assert.equal(five.entries.length, 5);
  const twenty = await client.query(outcome.grantId, { query: "seat", purpose: PURPOSE, maxEntries: 50 });
  assert.ok(twenty.kind === "entries");
  assert.equal(twenty.entries.length, 20);
  vta.entries = vta.entries.slice(0, 2);
  const two = await client.query(outcome.grantId, { query: "seat", purpose: PURPOSE, maxEntries: 10 });
  assert.ok(two.kind === "entries");
  assert.equal(two.entries.length, 2, "not padded");
  const inAnHour = vta.clock.now() + 3600_000;
  for (const e of two.entries) {
    assert.ok(Date.parse(e.useUntil) <= inAnHour && Date.parse(e.useUntil) >= inAnHour - 5000, e.useUntil);
    assert.equal(e.text?.startsWith("Entry"), true);
  }
  // Near the grant's end, useUntil is the grant's expiresAt.
  vta.clock.advance(4 * 3600 - 600);
  const late = await client.query(outcome.grantId, { query: "seat", purpose: PURPOSE });
  assert.ok(late.kind === "entries");
  assert.equal(late.entries[0]!.useUntil, vta.grants[0]!.expiresAt);
});

test("a resubmission within the hour gets a new token under the same grant; both tokens work until the revoke", async () => {
  const { vta, client, outcome } = await granted();
  vta.clock.advance(30 * 60);
  const again = await client.resubmit(outcome.threadId);
  assert.ok(again.kind === "granted");
  assert.equal(again.grantId, outcome.grantId);
  assert.equal(again.tokenCount, 2);
  const [t1, t2] = vta.grants[0]!.tokens;
  assert.notEqual(t1, t2);
  assert.equal(vta.grants.length, 1, "no second grant");
  assert.ok(vta.tokenWorks(t1!) && vta.tokenWorks(t2!));
  assert.equal((await client.query(outcome.grantId, { query: "seat", purpose: PURPOSE })).kind, "entries");
  vta.revoke(outcome.grantId);
  assert.ok(!vta.tokenWorks(t1!) && !vta.tokenWorks(t2!));
});

/** Send a raw hcp/entries/query presenting `accessToken` from `who` (a VID the fake knows), and return the answer's code. */
let rawQueries = 0;
async function queryCode(vta: A9Vta, who: A9Vta["agent"], accessToken: string): Promise<string> {
  const doc = signTrustTask(
    { id: `urn:uuid:00000000-0000-4000-8000-${String(0xbbbb + ++rawQueries).padStart(12, "0")}`, type: "https://trusttasks.org/spec/hcp/entries/query/0.1", issuer: who.vid, recipient: vta.vta.vid, issuedAt: vta.clock.tick(), payload: { accessToken, purpose: PURPOSE, query: "seat" } },
    who.signer,
    { proofPurpose: "authentication", created: new Date(vta.clock.now()) },
  );
  const wire = await packTrustTask(doc as never, { senderVid: who.vid, receiverVid: vta.vta.vid, keys: { senderSigningKey: who.sigPriv, receiverEncryptionKey: vta.vta.encPub } });
  const reply = (await unpackTrustTask(await vta.carrier(wire), { recipientVid: who.vid, keys: { receiverDecryptionKey: who.encPriv, senderSigningKey: vta.vta.sigPub } })).document as { payload: { code: string } };
  return reply.payload.code;
}

test("refused: another VID's token is permissionDenied (the fake, as A9 §6), and the agent never sends a token it was not given", async () => {
  const { vta } = await granted();
  const stolen = vta.grants[0]!.tokens[0]!;
  const other = vta.otherAgent;
  assert.equal(await queryCode(vta, other, stolen), "permissionDenied");
  // The agent's own client presents only its own tokens: a fresh client holds none and sends nothing.
  const fresh = new HcpAgentClient({ identity: identityFromKeys(other.sigPriv, other.encPriv), provider: { vid: vta.vta.vid, signingKey: vta.vta.sigPub, encryptionKey: vta.vta.encPub }, carrier: vta.carrier });
  const before = vta.received.length;
  assert.equal((await fresh.query(vta.grants[0]!.grantId, { query: "seat", purpose: PURPOSE })).kind, "no-grant");
  assert.equal(vta.received.length, before);
});

test("binding before status (VTI #2939, trust-tasks #1427): a dead token is permissionDenied from another VID, hcp:invalidToken only from its owner", async () => {
  // Revoked.
  const r = await granted();
  const revoked = r.vta.grants[0]!.tokens[0]!;
  r.vta.revoke(r.outcome.grantId);
  assert.equal(await queryCode(r.vta, r.vta.otherAgent, revoked), "permissionDenied");
  assert.equal(await queryCode(r.vta, r.vta.agent, revoked), "hcp:invalidToken");
  // Expired.
  const e = await granted();
  const expired = e.vta.grants[0]!.tokens[0]!;
  e.vta.clock.advance(Date.parse(e.vta.grants[0]!.expiresAt) / 1000 - e.vta.clock.now() / 1000 + 1);
  assert.ok(!e.vta.tokenWorks(expired));
  assert.equal(await queryCode(e.vta, e.vta.otherAgent, expired), "permissionDenied");
  assert.equal(await queryCode(e.vta, e.vta.agent, expired), "hcp:invalidToken");
  // Unknown: hcp:invalidToken whoever sends it.
  assert.equal(await queryCode(e.vta, e.vta.otherAgent, "hcp_at_never_issued"), "hcp:invalidToken");
  assert.equal(await queryCode(e.vta, e.vta.agent, "hcp_at_never_issued"), "hcp:invalidToken");
});

test("refused: a purpose the grant does not cover is permissionDenied; the grant is kept", async () => {
  const { client, outcome } = await granted();
  const r = await client.query(outcome.grantId, { query: "seat", purpose: OTHER_PURPOSE });
  assert.ok(r.kind === "refused");
  assert.equal(r.code, "permissionDenied");
  assert.equal(r.grantForgotten, false);
  assert.ok(client.grant(outcome.grantId) !== undefined);
});

test("refused: a declined hold, then the resubmission, is permissionDenied and no grant", async () => {
  const s = setup();
  const r = await s.client.requestGrant(s.vta.ask() as never, { onHeld: ({ threadId }) => s.vta.decline(threadId) });
  assert.ok(r.kind === "refused");
  assert.equal(r.code, "permissionDenied");
  assert.equal(s.vta.grants.length, 0);
  assert.deepEqual(s.client.grants(), []);
});

test("refused: a hold not approved in time, then the resubmission, is permissionDenied and no grant; approving late changes nothing", async () => {
  const s = setup();
  const r = await s.client.requestGrant(s.vta.ask() as never, {
    onHeld: ({ threadId }) => {
      s.vta.clock.advance(HOLD_SECONDS + 1);
      s.vta.approve(threadId);
    },
  });
  assert.ok(r.kind === "refused");
  assert.equal(r.code, "permissionDenied");
  assert.equal(s.vta.grants.length, 0);
  assert.deepEqual(s.client.grants(), []);
});

test("refused over REST: not the agent's path (it speaks TSP only); A9 §8 holds the VTA's refusal", () => {
  const rest = readA9().filter((d) => d.carrier === "REST");
  assert.ok(rest.length > 0 && rest.every((d) => d.from === "VTA" && d.doc.payload.code === "permissionDenied"));
});

test("a revoked grant's token is hcp:invalidToken, and the client forgets the grant at once", async () => {
  const { vta, client, outcome } = await granted();
  vta.revoke(outcome.grantId);
  const r = await client.query(outcome.grantId, { query: "seat", purpose: PURPOSE });
  assert.ok(r.kind === "refused");
  assert.deepEqual([r.code, r.grantForgotten], ["hcp:invalidToken", true]);
  assert.equal(client.grant(outcome.grantId), undefined);
});

test("the notice: acknowledged on threadId = noticeId, from the VID it was sent to; re-sent as a fresh document, acknowledged again, handled once", async () => {
  const revoked: string[] = [];
  const { vta, client, outcome } = await granted(setup({ onRevoked: (n) => void revoked.push(n.noticeId) }));
  await client.query(outcome.grantId, { query: "seat", purpose: PURPOSE });
  vta.revoke(outcome.grantId);
  const receive = (wire: Uint8Array) => client.receive(wire);
  // The first attempt's acknowledgement is lost on the way: not delivered, so the push engine sends again.
  const first = await vta.sendNotice(outcome.grantId, receive, { loseAck: true });
  assert.equal(vta.notices.get(outcome.grantId)!.delivered, false, "only an acknowledgement counts");
  const second = await vta.sendNotice(outcome.grantId, receive);
  const noticeId = vta.notices.get(outcome.grantId)!.noticeId;
  for (const { notice } of [first, second]) {
    assert.equal(notice.type, REVOKED, "the VTA's bare type");
    assert.equal(notice.threadId, noticeId);
    assert.notEqual(notice.id, noticeId);
  }
  assert.notEqual(first.notice.id, second.notice.id, "a fresh document per attempt");
  const ack = second.ack!;
  assert.equal(ack.type, `${REVOKED}#response`);
  assert.equal(ack.threadId, noticeId);
  assert.equal(ack.issuer, second.notice.recipient);
  assert.equal(ack.issuer, vta.agent.vid);
  assert.equal(ack.recipient, vta.vta.vid);
  assert.deepEqual(ack.payload, {});
  assert.equal((ack.proof as { proofPurpose: string }).proofPurpose, "authentication");
  assert.equal(vta.notices.get(outcome.grantId)!.delivered, true);
  assert.deepEqual(revoked, [noticeId], "handled once");
  assert.equal(client.processedNotices().length, 1);
  assert.equal(client.grant(outcome.grantId), undefined);
  // A third attempt (the ack raced the retry) is acknowledged too, and still not handled again.
  const third = await vta.sendNotice(outcome.grantId, receive);
  assert.equal(third.ack!.threadId, noticeId);
  assert.deepEqual(revoked, [noticeId]);
});
