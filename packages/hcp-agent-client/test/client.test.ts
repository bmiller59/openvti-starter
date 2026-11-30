// The client's behaviour against the reference provider: grant and hold,
// resubmission with a new token, query, revocation and purge, a duplicate
// notice, and the checks it makes on what it receives. Hermetic and
// deterministic (fixed DEMO ONLY keys, ids and clock).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { signTrustTask } from "@openvtc/trust-tasks-proof";
import { packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";

import { ContextTools, DEFAULT_RETRY_AFTER, GRANT_REVOKED, NO_ACCESS, iso, pairingNumber, providerFromDidDocument, readHcpConnectLink, retryAfterOf, type Carrier, type Pairing } from "../src/index.js";
import { ASK, PURPOSE, QUERY, World, harness, referenceCarrier, stepRevoke, tokenDigest, type Harness } from "./harness.js";

const ERROR = "https://trusttasks.org/spec/trust-task-error/0.6";

async function granted(h = harness()) {
  const pairings: Pairing[] = [];
  const outcome = await h.client.requestGrant(ASK, {
    onPairing: (p) => void pairings.push(p),
    onHeld: ({ threadId, attempt }) => {
      if (attempt === 1) h.world.personApproves(threadId);
    },
  });
  if (outcome.kind !== "granted") throw new Error(`expected a grant, got ${outcome.kind}`);
  return { ...h, outcome, pairing: pairings[0]! };
}

test("grant: the request is held, the client waits retryAfter, resubmits on the thread and gets the grant", async () => {
  const { client, sent, outcome, world } = await granted();
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.threadId, sent[0]!.id, "the resubmission keeps the first document's threadId");
  assert.notEqual(sent[1]!.id, sent[0]!.id, "the resubmission is a new document");
  assert.equal(Date.parse(sent[1]!.issuedAt!) - Date.parse(sent[0]!.issuedAt!), 3000, "1 s for the reply, 1 s of retryAfter, 1 s to issue");
  assert.equal(outcome.tokenExpiresAt, outcome.grant.expiresAt);
  assert.equal(outcome.tokenCount, 1);
  assert.equal(world.grants.length, 1);
  assert.ok(!JSON.stringify(outcome).includes("hcp_at_"), "the outcome never carries the token");
  assert.ok(!JSON.stringify(client.grants()).includes("hcp_at_"), "nor does the grant view");
});

test("grant: every hcp/* document the client signs has an authentication proof", async () => {
  const { sent } = await granted();
  for (const doc of sent) assert.equal((doc.proof as { proofPurpose: string }).proofPurpose, "authentication");
});

test("pairing: the QR is the HCP connect link naming the VID and threadId (no VTA DID), and the number is four digits from them", async () => {
  const { pairing, sent, client } = await granted();
  const uuid = sent[0]!.threadId!.slice("urn:uuid:".length);
  assert.equal(pairing.qr, `https://link.trustoverip.org/t#_from=${client.vid}&_id=${uuid}&_type=/vti/flow/hcp-connect/0.1`);
  assert.equal(pairing.link, pairing.qr);
  assert.deepEqual(readHcpConnectLink(pairing.qr), { clientVid: client.vid, uuid, threadId: sent[0]!.threadId });
  assert.equal(pairing.threadId, sent[0]!.threadId);
  assert.ok(!pairing.qr.includes(sent[0]!.recipient!), "the VTA's DID does not travel in the QR");
  assert.match(pairing.number, /^\d{4}$/);
  assert.equal(pairing.number, pairingNumber(pairing.threadId, pairing.vid));
  assert.notEqual(pairingNumber("urn:uuid:a", "did:example:agent"), pairingNumber("urn:uuid:b", "did:example:agent"));
});

test("pairing number: Keyring's shared vectors (SHA-256 over threadId, 0x00, VID; big-endian uint32 mod 10000)", () => {
  // Vendored unmodified from Keyring's packages/core/src/modules/connected-agents/hcp/__tests__/vectors/match-number.json,
  // the vectors its hcpMatchNumber (…/hcp/matchNumber.ts) is tested against.
  const vectors = JSON.parse(readFileSync(new URL("vectors/match-number.json", import.meta.url), "utf8")) as {
    version: number;
    cases: { threadId: string; clientVid: string; number: string }[];
  };
  assert.equal(vectors.version, 1);
  assert.equal(vectors.cases.length, 5);
  for (const c of vectors.cases) assert.equal(pairingNumber(c.threadId, c.clientVid), c.number, `${c.threadId} ${c.clientVid}`);
  const first = vectors.cases[0]!;
  assert.notEqual(pairingNumber(`${first.threadId.slice(0, -1)}2`, first.clientVid), first.number, "one byte of threadId changed");
});

test("resubmit after the grant: a new token under the same grant, and both tokens stay valid", async () => {
  const { client, world, outcome } = await granted();
  const again = await client.resubmit(outcome.threadId);
  assert.equal(again.kind, "granted");
  if (again.kind !== "granted") return;
  assert.equal(again.grantId, outcome.grantId, "never a second grant");
  assert.equal(again.tokenCount, 2);
  assert.equal(world.grants.length, 1);
  assert.deepEqual(world.grants[0]!.tokenDigests, new Set([tokenDigest("hcp_at_demo_0001"), tokenDigest("hcp_at_demo_0002")]));
  // The client presents the newest token; the provider still accepts the earlier one too.
  const q = await client.query(outcome.grantId, QUERY);
  assert.equal(q.kind, "entries");
  assert.ok(world.grants[0]!.tokenDigests.has(tokenDigest("hcp_at_demo_0001")));
});

test("resubmit never re-sends an earlier document: each attempt is a fresh document", async () => {
  const { client, sent, outcome } = await granted();
  await client.resubmit(outcome.threadId);
  await client.resubmit(outcome.threadId);
  const ids = sent.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("query: entries in the provider's order, not padded to maxEntries, with purpose and a capped useUntil", async () => {
  const { client, outcome } = await granted();
  const q = await client.query(outcome.grantId, { ...QUERY, maxEntries: 5 });
  assert.equal(q.kind, "entries");
  if (q.kind !== "entries") return;
  assert.deepEqual(
    q.entries.map((e) => e.ref),
    ["hcp-ref-0001", "hcp-ref-0002"],
  );
  assert.equal(q.purpose, PURPOSE);
  assert.deepEqual(q.directives, []);
  const view = client.grant(outcome.grantId)!;
  assert.equal(view.copies.length, 2);
  for (const e of q.entries) assert.ok(Date.parse(e.useUntil) <= Date.parse(outcome.grant.expiresAt!));
});

test("query: a copy's useUntil is capped at the grant's expiresAt when the grant ends within the hour", async () => {
  const h = harness();
  const out = await h.client.requestGrant({ ...ASK, expiresIn: 1800 }, { onHeld: ({ threadId }) => h.world.personApproves(threadId) });
  assert.equal(out.kind, "granted");
  if (out.kind !== "granted") return;
  // Since trust-tasks #1412 the reference provider caps at its grant's expiresAt itself. Move the provider's own
  // expiresAt an hour later so it writes now + 1 h, and only the client's cap (min(issued + 1 h, the expiresAt it was
  // granted)) can bring the copy back to the grant's end.
  const held = h.world.grants.find((g) => g.grantId === out.grantId)!;
  held.expiresAt = new Date(Date.parse(held.expiresAt) + 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const q = await h.client.query(out.grantId, QUERY);
  if (q.kind !== "entries") throw new Error(q.kind);
  for (const e of q.entries) assert.equal(e.useUntil, out.grant.expiresAt);
});

test("copies are dropped once their useUntil passes", async () => {
  const { client, outcome, world } = await granted();
  await client.query(outcome.grantId, QUERY);
  world.clock.advance(3601);
  assert.equal(client.purgeExpired(), 2);
  assert.equal(client.grant(outcome.grantId)!.copies.length, 0);
});

test("revocation: the notice purges the grant, is acknowledged with {}, and the client stops", async () => {
  const revokedSeen: string[] = [];
  const h = harness({ onRevoked: (n) => void revokedSeen.push(n.grantId) });
  const { client, outcome, world, sendNotice, sent } = await granted(h);
  await client.query(outcome.grantId, QUERY);
  await stepRevoke(world, outcome.grantId);
  const { ack } = await sendNotice(outcome.grantId);
  assert.equal(ack!.type, "https://trusttasks.org/spec/hcp/grants/revoked/0.1#response");
  assert.deepEqual(ack!.payload, {});
  assert.equal((ack!.proof as { proofPurpose: string }).proofPurpose, "authentication");
  assert.equal(client.grant(outcome.grantId), undefined, "token and copies dropped");
  assert.deepEqual(revokedSeen, [outcome.grantId]);
  const before = sent.length;
  assert.equal((await client.query(outcome.grantId, QUERY)).kind, "no-grant");
  assert.equal(sent.length, before, "nothing is sent under a forgotten grant");
});

test("a duplicate notice (a later delivery attempt, same noticeId) is acknowledged and not acted on again", async () => {
  const revokedSeen: string[] = [];
  const h = harness({ onRevoked: (n) => void revokedSeen.push(n.noticeId) });
  const { client, outcome, world, sendNotice } = await granted(h);
  await stepRevoke(world, outcome.grantId);
  const first = await sendNotice(outcome.grantId);
  const second = await sendNotice(outcome.grantId, first.notice);
  assert.notEqual(second.notice.id, first.notice.id, "a new document");
  assert.equal(second.notice.payload.noticeId, first.notice.payload.noticeId, "the same notice");
  assert.deepEqual(second.ack!.payload, {});
  assert.equal(client.processedNotices().length, 1);
  assert.deepEqual(revokedSeen, [first.notice.payload.noticeId]);
});

test("a query after revoke, before any notice, gets hcp:invalidToken and the client forgets the grant at once", async () => {
  const { client, outcome, world } = await granted();
  await stepRevoke(world, outcome.grantId);
  const q = await client.query(outcome.grantId, QUERY);
  assert.deepEqual(q.kind === "refused" && [q.code, q.grantForgotten], ["hcp:invalidToken", true]);
  assert.equal(client.grants().length, 0);
});

/** A harness whose carrier runs `during` after the provider has answered and before the reply reaches the client. */
function harnessWithHook() {
  const world = new World();
  const inner = referenceCarrier(world);
  let during: ((h: Harness) => Promise<void>) | undefined;
  const carrier: Carrier = async (wire, context) => {
    const reply = await inner(wire, context);
    const hook = during;
    during = undefined;
    if (hook !== undefined) await hook(h);
    return reply;
  };
  const h: Harness = harness({ carrier }, world);
  return { h, setDuring: (f: (h: Harness) => Promise<void>) => void (during = f) };
}

test("revocation during an in-flight query: the reply is dropped, nothing is kept, and the tool layer says no access", async () => {
  const { h, setDuring } = harnessWithHook();
  const { client, outcome, world } = await granted(h);
  // The provider has answered the query with entries; before the reply is read, the revocation notice arrives.
  setDuring(async (x) => {
    await stepRevoke(world, outcome.grantId);
    await x.sendNotice(outcome.grantId);
  });
  const q = await client.query(outcome.grantId, QUERY);
  assert.deepEqual(q, { kind: "no-grant", grantId: outcome.grantId });
  assert.equal(client.grant(outcome.grantId), undefined, "no token, no copies");
  assert.equal(client.processedNotices().length, 1);

  // Through the tool layer: the model gets the fixed no-access text, not the entries.
  const { h: h2, setDuring: setDuring2 } = harnessWithHook();
  const g2 = await granted(h2);
  const tools = new ContextTools(g2.client, { tools: [{ name: "travel", description: "d", categories: QUERY.categories, purpose: PURPOSE }] });
  setDuring2(async (x) => {
    await stepRevoke(g2.world, g2.outcome.grantId);
    await x.sendNotice(g2.outcome.grantId);
  });
  const r = await tools.call("travel", { question: QUERY.query });
  assert.deepEqual([r.isError, r.text, r.entries], [true, NO_ACCESS, []]);
});

test("a grant response that arrives after the grant's revocation notice is dropped, its token never stored", async () => {
  const { h, setDuring } = harnessWithHook();
  const { client, world } = h;
  const outcome = await client.requestGrant(ASK, {
    onHeld: ({ threadId }) => {
      world.personApproves(threadId);
      // The resubmission is answered with the grant; the notice for it arrives before that response is read.
      setDuring(async (x) => {
        const grantId = world.grants[0]!.grantId;
        await stepRevoke(world, grantId);
        await x.sendNotice(grantId);
      });
    },
  });
  assert.equal(outcome.kind === "refused" && outcome.code, GRANT_REVOKED);
  assert.deepEqual(client.grants(), []);
  // A later resubmission on the same thread is refused the same way, whatever the provider answers.
  const again = await client.resubmit(outcome.threadId);
  assert.equal(again.kind, "refused");
  assert.deepEqual(client.grants(), []);
});

test("query: useUntil is capped from the client's clock when the provider's respondedAt is later", async () => {
  const world = new World();
  const BEHIND = 50_000; // within the proofs' 60 s clock allowance
  const h = harness({ clock: { now: () => world.clock.now() - BEHIND, issue: world.clock.tick, sleep: async (s) => world.clock.advance(s) } }, world);
  const g = await granted(h);
  const q = await g.client.query(g.outcome.grantId, QUERY);
  if (q.kind !== "entries") throw new Error(q.kind);
  // The reference provider writes respondedAt + 1 h; the client's clock is 50 s behind, so its own now + 1 h is earlier.
  const bound = world.clock.now() - BEHIND + 3600_000;
  for (const e of q.entries) assert.ok(Date.parse(e.useUntil) <= bound, `${e.useUntil} is past ${iso(Math.floor(bound / 1000) * 1000)}`);
});

test("decline and an expired hold end with permissionDenied; a hold past maxHoldSeconds returns held", async () => {
  const h = harness();
  const d = await h.client.requestGrant(ASK, { onHeld: ({ threadId }) => h.world.personDeclines(threadId) });
  assert.deepEqual(d.kind === "refused" && [d.code, d.message], ["permissionDenied", "The request is not authorized."]);
  const e = await h.client.requestGrant(ASK, { onHeld: ({ threadId }) => h.world.personDoesNotDecide(threadId) });
  assert.equal(e.kind === "refused" && e.code, "permissionDenied");
  const held = await h.client.requestGrant(ASK, { maxHoldSeconds: 30 });
  assert.equal(held.kind, "held");
  assert.equal(held.kind === "held" && held.retryAfter, 1);
});

test("reply checks: unsigned refusals, a wrong proof purpose, another issuer, recipient or thread are refused", async () => {
  const { client, world } = harness();
  const P = world.provider;
  const base = () => ({ id: world.ids.next(), type: ERROR, issuer: P.vid, recipient: client.vid, issuedAt: iso(world.clock.now()), threadId: "urn:uuid:00000000-0000-4000-8000-0000000000ff" });
  const denied = () => ({ ...base(), payload: { code: "permissionDenied", message: "The request is not authorized.", retryable: false } });
  const pipeline = { ...base(), payload: { code: "proofInvalid", message: "bad proof", retryable: false } };
  const sign = (doc: object, proofPurpose = "authentication", signer = P.signer) => signTrustTask(doc as never, signer, { proofPurpose, created: new Date(world.clock.now()) });
  const thread = pipeline.threadId;
  await client.checkReply(pipeline as never, thread); // the library's own unsigned refusal
  await client.checkReply(sign(denied()), thread);
  await assert.rejects(client.checkReply(denied() as never, thread), /no proof/);
  await assert.rejects(client.checkReply(sign(denied(), "assertionMethod"), thread), /proof purpose/);
  await assert.rejects(client.checkReply(sign({ ...denied(), issuer: world.management.vid }, "authentication", world.management.signer), thread), /issuer/);
  await assert.rejects(client.checkReply(sign({ ...denied(), recipient: world.management.vid }), thread), /recipient/);
  await assert.rejects(client.checkReply(sign(denied()), "urn:uuid:00000000-0000-4000-8000-0000000000fe"), /threadId/);
});

test("reply checks: a stale reply, one from the future, one with no issuedAt, and a replayed one are refused", async () => {
  const { client, world } = harness();
  const P = world.provider;
  const thread = "urn:uuid:00000000-0000-4000-8000-0000000000ff";
  const at = (ms: number) => ({ id: world.ids.next(), type: ERROR, issuer: P.vid, recipient: client.vid, issuedAt: iso(ms), threadId: thread, payload: { code: "permissionDenied", message: "no", retryable: false } });
  const sign = (doc: object) => signTrustTask(doc as never, P.signer, { proofPurpose: "authentication", created: new Date(world.clock.now()) });
  const now = world.clock.now();
  const request = { issuedAt: iso(now) };
  // Issued 61 s before the request (past the 60 s allowance): a reply to an earlier attempt.
  await assert.rejects(client.checkReply(sign(at(now - 61_000)), thread, request), /stale/);
  await client.checkReply(sign(at(now - 59_000)), thread, request);
  await assert.rejects(client.checkReply(sign(at(now + 61_000)), thread), /future/);
  const { issuedAt: _i, ...noTime } = at(now);
  await assert.rejects(client.checkReply(noTime as never, thread), /issuedAt/);
  const once = sign(at(now));
  await client.checkReply(once, thread, request);
  await assert.rejects(client.checkReply(once, thread, request), /already seen/);
});

/** Open the provider's sealed reply, change it, re-sign it as the provider and seal it again. */
async function rewriteReply(world: World, wire: Uint8Array, change: (doc: Record<string, any>) => void): Promise<Uint8Array> {
  const P = world.provider;
  const C = world.contextClient;
  const opened = await unpackTrustTask(wire, { recipientVid: C.vid, keys: { receiverDecryptionKey: C.encPriv, senderSigningKey: P.sigPub } });
  const { proof: _p, ...doc } = structuredClone(opened.document) as Record<string, any>;
  change(doc);
  const signed = signTrustTask(doc as never, P.signer, { proofPurpose: "authentication", created: new Date(Date.parse(doc.issuedAt)) });
  return packTrustTask(signed as never, { senderVid: P.vid, receiverVid: C.vid, keys: { senderSigningKey: P.sigPriv, receiverEncryptionKey: C.encPub } });
}

test("a replayed next step (the first held reply, delivered again for the resubmission) is refused", async () => {
  const world = new World();
  const inner = referenceCarrier(world);
  let first: Uint8Array | undefined;
  const carrier: Carrier = async (wire, context) => {
    const reply = await inner(wire, context);
    first ??= reply;
    return first;
  };
  const h = harness({ carrier }, world);
  await assert.rejects(h.client.requestGrant(ASK), /already seen/);
});

test("a retryAfter past maxHoldSeconds is waited only until the limit, then held is returned", async () => {
  const world = new World();
  const inner = referenceCarrier(world);
  const carrier: Carrier = async (wire, context) =>
    rewriteReply(world, await inner(wire, context), (doc) => {
      if (doc.type === "https://trusttasks.org/spec/trust-task-next-step/0.1") doc.payload.expects[0].hint = { retryAfter: 3600 };
    });
  const slept: number[] = [];
  const h = harness({ carrier, clock: { now: world.clock.now, issue: world.clock.tick, sleep: async (s) => (slept.push(s), world.clock.advance(s)) } }, world);
  const startedAt = world.clock.now();
  const outcome = await h.client.requestGrant(ASK, { maxHoldSeconds: 10 });
  assert.deepEqual(outcome.kind === "held" && outcome.retryAfter, 3600);
  assert.equal(h.sent.length, 1, "no resubmission after the limit");
  assert.ok(slept.length === 1 && slept[0]! <= 10, `slept ${slept}`);
  assert.ok(world.clock.now() - startedAt <= 11_000);
});

test("a notice signed for another proof purpose is refused and the grant is kept", async () => {
  const { client, outcome, world } = await granted();
  await stepRevoke(world, outcome.grantId);
  const P = world.provider;
  const { packTrustTask } = await import("@openvtc/trust-tasks-tsp");
  const notice = signTrustTask(
    {
      id: world.ids.next(),
      type: "https://trusttasks.org/spec/hcp/grants/revoked/0.1#request",
      issuer: P.vid,
      recipient: client.vid,
      issuedAt: world.clock.tick(),
      payload: { grantId: outcome.grantId, noticeId: world.ids.next(), revokedAt: world.grants[0]!.revokedAt! },
    } as never,
    P.signer,
    { proofPurpose: "assertionMethod", created: new Date(world.clock.now()) },
  );
  const wire = await packTrustTask(notice as never, { senderVid: P.vid, receiverVid: client.vid, keys: { senderSigningKey: P.sigPriv, receiverEncryptionKey: world.contextClient.encPub } });
  const reply = await ackOf(world, await client.receive(wire));
  assert.deepEqual([reply.type, reply.payload.code], [ERROR, "proofInvalid"], "revoked/0.1 Errors: a proof failure is proofInvalid");
  assert.ok(client.grant(outcome.grantId), "not acted on");
  assert.equal(client.processedNotices().length, 0);
});

/** The client's sealed reply to a notice, opened as the provider. */
async function ackOf(world: World, wire: Uint8Array | undefined): Promise<Record<string, any>> {
  const P = world.provider;
  const C = world.contextClient;
  if (wire === undefined) throw new Error("no reply");
  return (await unpackTrustTask(wire, { recipientVid: P.vid, keys: { receiverDecryptionKey: P.encPriv, senderSigningKey: C.sigPub } })).document as Record<string, any>;
}

test("a notice from anyone but the provider is not acted on: sealed with another party's key, or issued by another", async () => {
  const { client, outcome, world } = await granted();
  await stepRevoke(world, outcome.grantId);
  const { provider: P, management: M, contextClient: C } = world;
  const payload = { grantId: outcome.grantId, noticeId: world.ids.next(), revokedAt: world.grants[0]!.revokedAt! };
  // Issued and TSP-sealed by the Management Client: the TSP layer refuses it (not the provider's key).
  const fromM = world.request(M, C, "https://trusttasks.org/spec/hcp/grants/revoked/0.1#request", payload);
  const sealedByM = await packTrustTask(fromM as never, { senderVid: M.vid, receiverVid: C.vid, keys: { senderSigningKey: M.sigPriv, receiverEncryptionKey: C.encPub } });
  await assert.rejects(client.receive(sealedByM));
  // TSP-sealed by the provider, but the document is issued and signed by the Management Client.
  const sealedByP = await packTrustTask(fromM as never, { senderVid: P.vid, receiverVid: C.vid, keys: { senderSigningKey: P.sigPriv, receiverEncryptionKey: C.encPub } });
  const refused = await ackOf(world, await client.receive(sealedByP));
  assert.deepEqual([refused.type, refused.payload.code], [ERROR, "identityMismatch"], "the pipeline refuses a document whose issuer is not the TSP sender");
  assert.ok(client.grant(outcome.grantId), "the grant is kept");
  assert.equal(client.processedNotices().length, 0);
});

test("notice records: a duplicate inside 25 h is only acknowledged; after 25 h the record is gone and it counts again", async () => {
  const seen: string[] = [];
  const h = harness({ onRevoked: (n) => void seen.push(n.noticeId) });
  const { client, outcome, world, sendNotice } = await granted(h);
  await stepRevoke(world, outcome.grantId);
  const first = await sendNotice(outcome.grantId);
  world.clock.advance(25 * 3600 - 10);
  const inside = await sendNotice(outcome.grantId, first.notice);
  assert.deepEqual(inside.ack!.payload, {});
  assert.equal(seen.length, 1, "a duplicate inside the window is not acted on again");
  world.clock.advance(20);
  const outside = await sendNotice(outcome.grantId, first.notice);
  assert.deepEqual(outside.ack!.payload, {});
  assert.equal(seen.length, 2, "past 25 h the record has expired, so the attempt is processed (harmlessly) again");
  assert.equal(client.processedNotices().length, 1, "the expired record was dropped");
  assert.equal(client.grant(outcome.grantId), undefined);
});

test("the next step's hint: a valid retryAfter is used, anything else means the default", () => {
  assert.equal(retryAfterOf({ retryAfter: 1 }), 1);
  assert.equal(retryAfterOf({ retryAfter: 3600 }), 3600);
  for (const bad of [undefined, { retryAfter: 2.5 }, { retryAfter: 0 }, { retryAfter: "5" }, { retryAfter: 3601 }, { retryAfter: 1, extra: true }, {}, null, 5]) {
    assert.equal(retryAfterOf(bad), DEFAULT_RETRY_AFTER);
  }
});

test("provider seam: keys and the TSP route come from the VTA's DID document, wherever it is hosted", () => {
  const world = new World();
  const P = world.provider;
  const mb = (codec: number[], key: Uint8Array) => `z${base58(new Uint8Array([...codec, ...key]))}`;
  const doc = {
    id: "did:example:vta",
    verificationMethod: [
      { id: "did:example:vta#key-1", type: "Multikey", controller: "did:example:vta", publicKeyMultibase: mb([0xed, 0x01], P.sigPub) },
      { id: "did:example:vta#key-2", type: "Multikey", controller: "did:example:vta", publicKeyMultibase: mb([0xec, 0x01], P.encPub) },
    ],
    authentication: ["#key-1"],
    keyAgreement: ["did:example:vta#key-2"],
    service: [{ id: "#tsp", type: "TSPTransport", serviceEndpoint: "did:example:mediator" }],
  };
  const endpoint = providerFromDidDocument(doc);
  assert.deepEqual(endpoint.keys.signingKey, P.sigPub);
  assert.deepEqual(endpoint.keys.encryptionKey, P.encPub);
  assert.equal(endpoint.tspEndpoint, "did:example:mediator");
  assert.throws(() => providerFromDidDocument({ ...doc, keyAgreement: [] }), /keyAgreement/);
  // A key another DID controls is not the provider's.
  const foreign = { ...doc, verificationMethod: doc.verificationMethod.map((m) => (m.id.endsWith("#key-1") ? { ...m, controller: "did:example:other" } : m)) };
  assert.throws(() => providerFromDidDocument(foreign), /authentication/);
});

function base58(bytes: Uint8Array): string {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let s = "";
  while (n > 0n) {
    s = A[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}

// ── task-consent/granted 0.1: the VTA's fire-and-forget "approved, re-submit now" doorbell ──

const GRANTED = "https://trusttasks.org/spec/task-consent/granted/0.1";
const GRANT_REQUEST = "https://trusttasks.org/spec/hcp/grants/request/0.1";
const DIGEST = "zQmb1XVvHqbCe5nUPFxpJcRz3RtP4pQyKgTsWJgNBzVhE7d";

/** A task-consent/granted notice as the VTA sends it (consent_request.rs push_granted): bare type, unsigned, TSP-sealed. */
async function grantedNotice(world: World, overrides: Record<string, unknown> = {}, payload: Record<string, unknown> = {}, sealer = world.provider): Promise<Uint8Array> {
  const { provider: P, contextClient: C } = world;
  const doc = {
    id: world.ids.next(),
    type: GRANTED,
    threadId: "urn:uuid:the-vta-consent-correlator",
    recipient: C.vid,
    issuedAt: iso(world.clock.now()),
    issuer: P.vid,
    payload: { status: "granted", payloadDigest: DIGEST, taskType: GRANT_REQUEST, ...payload },
    ...overrides,
  };
  return packTrustTask(doc as never, { senderVid: sealer.vid, receiverVid: C.vid, keys: { senderSigningKey: sealer.sigPriv, receiverEncryptionKey: C.encPub } });
}

test("task-consent/granted during the hold: no reply, reported once with the held thread, and the resubmit flow is unchanged", async () => {
  const seen: import("../src/index.js").ConsentGrantedNotice[] = [];
  const h = harness({ onConsentGranted: (n) => void seen.push(n) });
  const replies: (Uint8Array | undefined)[] = [];
  const outcome = await h.client.requestGrant(ASK, {
    onHeld: async ({ threadId, attempt }) => {
      if (attempt !== 1) return;
      h.world.personApproves(threadId);
      replies.push(await h.client.receive(await grantedNotice(h.world)));
      replies.push(await h.client.receive(await grantedNotice(h.world))); // a redelivery: same digest
    },
  });
  assert.equal(outcome.kind, "granted");
  assert.deepEqual(replies, [undefined, undefined], "no #response form: nothing goes back to the VTA");
  assert.equal(seen.length, 1, "a redelivery of the same digest is not reported again");
  assert.deepEqual(
    { ...seen[0], receivedAt: 0 },
    { taskType: GRANT_REQUEST, payloadDigest: DIGEST, threadId: "urn:uuid:the-vta-consent-correlator", issuedAt: seen[0]!.issuedAt, receivedAt: 0, heldThreads: [outcome.threadId] },
  );
  // Same traffic as a grant with no notice: the first request and one resubmission after retryAfter.
  const baseline = await granted();
  assert.deepEqual(h.sent.map((d) => d.type), baseline.sent.map((d) => d.type));
  assert.equal(h.sent.length, 2);
  assert.equal(h.client.grant(outcome.grantId)!.tokenCount, 1, "the notice itself adds nothing to the wallet");
});

test("task-consent/granted outside a hold is still quiet: no reply, no state change, heldThreads empty", async () => {
  const seen: import("../src/index.js").ConsentGrantedNotice[] = [];
  const { client, world, sent } = harness({ onConsentGranted: (n) => void seen.push(n) });
  assert.equal(await client.receive(await grantedNotice(world)), undefined);
  assert.deepEqual(seen.map((n) => n.heldThreads), [[]]);
  assert.equal(sent.length, 0, "it never prompts a request by itself");
  assert.deepEqual(client.grants(), []);
});

test("task-consent/granted: one for someone else, from another issuer, failing its schema, or sealed by another key is not reported and gets no reply", async () => {
  const seen: unknown[] = [];
  const { client, world } = harness({ onConsentGranted: (n) => void seen.push(n) });
  await assert.rejects(client.receive(await grantedNotice(world, { recipient: world.management.vid })), /addressed to someone else/);
  await assert.rejects(client.receive(await grantedNotice(world, { issuer: world.management.vid })), /issued by someone other/);
  await assert.rejects(client.receive(await grantedNotice(world, {}, { status: "denied" })), /fails its schema/);
  await assert.rejects(client.receive(await grantedNotice(world, {}, { payloadDigest: "not-a-digest" })), /fails its schema/);
  await assert.rejects(client.receive(await grantedNotice(world, {}, {}, world.management)));
  assert.equal(seen.length, 0);
  // No issuer member at all is fine: the TSP envelope already authenticates the provider (consumer rule 2).
  assert.equal(await client.receive(await grantedNotice(world, { issuer: undefined })), undefined);
  assert.equal(seen.length, 1);
});

test("task-consent/granted: a host hook that throws does not turn the notice into a drop or a reply", async () => {
  const { client, world } = harness({ onConsentGranted: () => { throw new Error("host bug"); } });
  assert.equal(await client.receive(await grantedNotice(world)), undefined);
});

// ── confirmRevoked: the demo's "next query, with the old token, is refused" (demo only) ──

test("confirmRevoked: only after a notice, once; a live grant or a grant forgotten another way sends nothing", async () => {
  const { client, outcome, sent } = await granted();
  const before = sent.length;
  assert.equal((await client.confirmRevoked(outcome.grantId, QUERY)).kind, "unavailable", "a live grant is not probed");
  client.forgetGrant(outcome.grantId);
  assert.equal((await client.confirmRevoked(outcome.grantId, QUERY)).kind, "unavailable", "nor one forgotten without a notice");
  assert.equal(sent.length, before, "nothing was sent");

  const h = await granted();
  await stepRevoke(h.world, h.outcome.grantId);
  await h.sendNotice(h.outcome.grantId);
  const probe = await h.client.confirmRevoked(h.outcome.grantId, QUERY);
  assert.deepEqual(probe.kind === "refused" && probe.code, "hcp:invalidToken");
  assert.equal((await h.client.confirmRevoked(h.outcome.grantId, QUERY)).kind, "unavailable", "one probe per revoked grant");
  assert.equal(h.client.grants().length, 0);
});
