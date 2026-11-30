// The stand-in against the fake VTA, with the real agent client on the other
// side: consent on the held thread, seeding, revoke, the notice and "Telling…".

import assert from "node:assert/strict";
import { test } from "node:test";

import { identityFromKeys, pairingNumber } from "@starter/hcp-agent-client";
import type { TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import * as create from "@openvtc/trust-tasks/hcp/entries/create/0.1/payload";
import * as consentRequest from "@openvtc/trust-tasks/task-consent/request/0.1/payload";
import * as error from "@openvtc/trust-tasks/trust-task-error/0.6/payload";

import { readFileSync } from "node:fs";

import { ENTRY_SOURCE, HcpManagementStandin, approveAll, declineAll, proofPurposeOf, readCreatedEntry, schemaErrors, type Effect } from "../src/index.js";
import { ASK, PERSON_DECLARED_ONLY, MODEL_INFERRED_REFUSED, PURPOSE, defaultEffects, pairwiseSubjectId } from "./fake-vta.js";
import { setup, type Setup } from "./setup.js";

const QUERY = { query: "How do they like to fly?", purpose: PURPOSE, categories: ["travel_preferences"] };

/** The agent asks; the person scans and types the number; the stand-in decides when the hold is first answered. */
async function pairAndAsk(s: Setup, ask = ASK, number?: (real: string) => string) {
  return s.client.requestGrant(ask, {
    onPairing: (p) => void s.standin.scanned(p.qr, number ? number(p.number) : p.number),
    onHeld: async ({ threadId }) => {
      if (s.standin.pending().some((x) => x.threadId === threadId)) await s.standin.decide(threadId);
    },
  });
}

test("consent: the VTA's request on the held thread is checked, shown and approved; the agent gets its grant", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.equal(granted.kind, "granted");
  assert.equal(s.vta.consentLog.length, 1);
  const { request, status } = s.vta.consentLog[0]!;
  assert.equal(status, "prompted");
  assert.deepEqual(schemaErrors(consentRequest.PAYLOAD_SCHEMA, request.payload), []);
  assert.equal((request as { parentThreadId?: string }).parentThreadId, granted.threadId);
  assert.ok(!JSON.stringify(request.payload).includes("grantId"), "no grantId before approval");
  // The decision: assertionMethod, echoing the challenge and digest.
  const decision = s.standinSent.find((d) => d.type.includes("task-consent/decision"))!;
  assert.equal(proofPurposeOf(decision), "assertionMethod");
  assert.equal(decision.payload.challenge, request.payload.challenge);
  assert.equal(decision.payload.payloadDigest, request.payload.payloadDigest);
  assert.equal(decision.payload.decision, "approve");
  assert.equal(s.standin.pending().length, 0);
});

test("consent: the checklist reads all six kinds", async () => {
  const s = setup({ standin: { policy: (view) => (seen.push(view.text), { decision: "approve" }) } });
  const seen: string[] = [];
  await pairAndAsk(s);
  assert.equal(seen.length, 1);
  const lines = seen[0]!.split("\n");
  assert.equal(lines.length, 6);
  assert.match(lines[0]!, /^\[ \] Agent: Wayfare booking agent, run by Wayfare Travel Ltd/);
  assert.match(lines[1]!, /^\[ \] read: travel_preferences/);
  assert.match(lines[2]!, /^\[ \] Purpose: Book trips that match how you like to travel \(https:\/\/purposes\.example\/travel-booking\)/);
  assert.match(lines[3]!, /up to 1 h/);
  assert.match(lines[4]!, /^\[ \] Temporary access, ends /);
  assert.match(lines[5]!, /Does not follow your directives/);
});

test("consent: effects in any order, with an unknown kind, give the same checklist plus its summary", async () => {
  const shuffled = (ask: Parameters<typeof defaultEffects>[0], client: Parameters<typeof defaultEffects>[1], expiresAt: string): Effect[] => [
    { kind: "hcpHostedBy", summary: "Your VTA is hosted by Example Community" },
    ...defaultEffects(ask, client, expiresAt).reverse(),
  ];
  const texts: string[] = [];
  const s = setup({ vta: { effectsFor: shuffled }, standin: { policy: (v) => (texts.push(v.text), { decision: "approve" }) } });
  assert.equal((await pairAndAsk(s)).kind, "granted");
  const plain: string[] = [];
  const t = setup({ standin: { policy: (v) => (plain.push(v.text), { decision: "approve" }) } });
  await pairAndAsk(t);
  assert.equal(texts[0], `${plain[0]}\n[ ] Your VTA is hosted by Example Community`);
});

test("consent: declined by policy, the agent's request is refused permissionDenied", async () => {
  const s = setup({ standin: { policy: declineAll("Not now.") } });
  const outcome = await pairAndAsk(s);
  assert.equal(outcome.kind, "refused");
  assert.equal(outcome.kind === "refused" && outcome.code, "permissionDenied");
  const decision = s.standinSent.find((d) => d.type.includes("task-consent/decision"))!;
  assert.equal(decision.payload.decision, "deny");
  assert.equal(decision.payload.reason, "Not now.");
});

test("consent: a request on a thread the person did not scan is refused and never shown", async () => {
  const s = setup();
  const outcome = await s.client.requestGrant(ASK, { maxHoldSeconds: 20 }); // nobody scanned
  assert.equal(outcome.kind, "held");
  assert.equal(s.vta.consentLog[0]!.status, "refused");
  assert.equal(s.standin.pending().length, 0);
});

test("consent: the wrong number typed is refused at the scan", async () => {
  const s = setup();
  await assert.rejects(pairAndAsk(s, ASK, (n) => (n === "0000" ? "0001" : "0000")), /number does not match/);
});

test("scan: the QR is read as Keyring reads it, the HCP connect link; the old JSON QR and other text are refused", async () => {
  const s = setup();
  const vid = s.client.vid;
  const uuid = "7c2a9e41-5b3d-4f6a-8e1c-0a9b8d7c6e51";
  const link = `https://link.trustoverip.org/t#_from=${vid}&_id=${uuid}&_type=/vti/flow/hcp-connect/0.1`;
  const number = pairingNumber(`urn:uuid:${uuid}`, vid);
  assert.deepEqual(s.standin.scanned(link, number), { vid, threadId: `urn:uuid:${uuid}`, number });
  assert.throws(() => s.standin.scanned(JSON.stringify({ vid, threadId: `urn:uuid:${uuid}`, vtaDid: "did:webvh:Qm:example.org" })), /not an HCP connect link/);
  assert.throws(() => s.standin.scanned(`${link}&_vta=did:web:example.org`), /not an HCP connect link/);
  assert.throws(() => s.standin.scanned(link, number === "0000" ? "0001" : "0000"), /number does not match/);
});

test("consent: the hcpClient must be the scanned agent", async () => {
  const other = (ask: Parameters<typeof defaultEffects>[0], client: Parameters<typeof defaultEffects>[1], expiresAt: string) =>
    defaultEffects(ask, { ...client, id: "did:key:z6MkFakeOtherAgent" }, expiresAt);
  const s = setup({ vta: { effectsFor: other } });
  const outcome = await s.client.requestGrant(ASK, { maxHoldSeconds: 20, onPairing: (p) => void s.standin.scanned(p.qr) });
  assert.equal(outcome.kind, "held");
  assert.equal(s.vta.consentLog[0]!.status, "refused");
});

test("consent: a choose: true purpose (VTI A3 names the purpose approving allows) is approved like any other", async () => {
  const noPurpose = (ask: Parameters<typeof defaultEffects>[0], client: Parameters<typeof defaultEffects>[1], expiresAt: string) =>
    defaultEffects({ ...ask, access: ask.access.map((a) => ({ ...a, purposes: [] })) } as unknown as typeof ask, client, expiresAt);
  const t = setup({ vta: { effectsFor: noPurpose }, standin: { policy: approveAll() } });
  let decided: unknown;
  const granted = await t.client.requestGrant(ASK, {
    onPairing: (p) => void t.standin.scanned(p.qr),
    onHeld: async ({ threadId: th }) => {
      if (t.standin.pending().length > 0) decided = await t.standin.decide(th);
    },
  });
  assert.equal(granted.kind, "granted");
  assert.deepEqual(decided, { kind: "approved", threadId: granted.threadId, status: "granted" });
  const request = t.vta.consentLog[0]!.request.payload.effects as Effect[];
  assert.deepEqual(request.filter((e) => e.kind === "hcpPurpose").map((e) => e.detail?.choose), [true]);
  const decision = t.standinSent.find((d) => d.type.includes("task-consent/decision"))!;
  assert.deepEqual(Object.keys(decision.payload as object).sort(), ["challenge", "decision", "payloadDigest"]);
});

test("seed, query, revoke, Telling…, notice, told", async () => {
  const s = setup();
  const created = await s.standin.createEntry({ text: "Prefers vegetarian meals on flights.", categories: ["travel_preferences"] });
  assert.equal(created.kind, "created");
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  const answer = await s.client.query(granted.grantId, QUERY);
  assert.ok(answer.kind === "entries");
  assert.equal(answer.entries[0]!.text, "Prefers vegetarian meals on flights.");

  const revoked = await s.standin.revoke(granted.grantId);
  assert.equal(revoked.kind, "revoked");
  const input = { grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.kind === "revoked" ? revoked.revokedAt : "" };
  assert.equal((await s.standin.telling(input)).state, "telling");
  const refused = await s.client.query(granted.grantId, QUERY);
  assert.equal(refused.kind === "refused" && refused.code, "hcp:invalidToken");

  assert.equal(await s.vta.deliverNotices(), 1);
  assert.equal(s.client.processedNotices().length, 1);
  const told = await s.standin.telling(input);
  assert.equal(told.state, "told");
});

test("watchTelling: Telling… until the notice is delivered, then told", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  const states: string[] = [];
  const final = await s.standin.watchTelling(
    { grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt },
    { onState: (st) => states.push(st.state), beforePoll: async (n) => void (n === 2 && (await s.vta.deliverNotices())) },
  );
  assert.deepEqual(states, ["telling", "told"]);
  assert.equal(final.state, "told");
});

test("nothing to tell: revoked before the agent read anything, and no notice is sent", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  assert.equal(await s.vta.deliverNotices(), 0);
  assert.equal((await s.standin.telling({ grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt })).state, "nothingToTell");
});

test("not told: the notice was abandoned", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  await s.vta.deliverNotices({ abandon: true });
  const st = await s.standin.telling({ grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt });
  assert.equal(st.state, "notTold");
  // Since VTI #2935 (main 3a1abb27) the VTA's revocation.notified carries data.outcome, noticeId, attempts and
  // lastUseUntil (the latest useUntil disclosed under the grant): here the grant's one context.read. Given up before
  // any attempt, so attempts is 0.
  const read = await s.standin.audit({ client: s.client.vid, eventType: "revocation.notified" });
  assert.ok(read.kind === "events");
  assert.deepEqual(read.events.map((e) => Object.keys(e.data ?? {}).sort()), [["attempts", "lastUseUntil", "noticeId", "outcome"]]);
  assert.equal(read.events[0]!.data!.outcome, "abandoned");
  assert.equal(read.events[0]!.data!.attempts, 0);
  const reads = await s.standin.audit({ client: s.client.vid, eventType: "context.read" });
  assert.ok(reads.kind === "events");
  const latest = reads.events.flatMap((e) => (e.disclosed ?? []).map((d) => d.useUntil)).sort().at(-1);
  assert.ok(latest !== undefined);
  assert.equal(read.events[0]!.data!.lastUseUntil, latest);
  assert.equal(st.state === "notTold" && st.usableUntil, latest);
});

test("ended: revoking a grant that had already expired appends no grant.revoked and sends no notice (VTI hcp.md §8)", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  const expiresAt = granted.grant.expiresAt!;
  await s.clock.sleep((Date.parse(expiresAt) - s.clock.now()) / 1000 + 1);
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  assert.equal(await s.vta.deliverNotices(), 0);
  const log = await s.standin.audit({ client: s.client.vid, eventType: "grant.revoked" });
  assert.ok(log.kind === "events");
  assert.equal(log.events.length, 0);
  const input = { grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt, grantExpiresAt: expiresAt };
  assert.equal((await s.standin.telling(input)).state, "ended");
});

test("control: a live grant's revoke appends grant.revoked, and is not ended", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  const log = await s.standin.audit({ client: s.client.vid, eventType: "grant.revoked" });
  assert.ok(log.kind === "events");
  assert.equal(log.events.length, 1);
  const input = { grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt, grantExpiresAt: granted.grant.expiresAt! };
  assert.equal((await s.standin.telling(input)).state, "telling");
});

test("fallback: with audit/read refused, the summary gives Telling… and then told", async () => {
  const s = setup({ vta: { auditReadRefused: true } });
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  const revoked = await s.standin.revoke(granted.grantId);
  assert.ok(revoked.kind === "revoked");
  const input = { grantId: granted.grantId, client: s.client.vid, revokedAt: revoked.revokedAt };
  assert.deepEqual(await s.standin.telling(input), { state: "telling", source: "summary", revokedAt: revoked.revokedAt });
  await s.vta.deliverNotices();
  const told = await s.standin.telling(input);
  assert.equal(told.state, "told");
  assert.equal(told.source, "summary");
});

test("governance is tokenless and signed for authentication; another DID is refused", async () => {
  const s = setup();
  await s.standin.createEntry({ text: "Window seat.", categories: ["travel_preferences"] });
  await s.standin.audit({});
  await s.standin.summary({});
  for (const d of s.standinSent) {
    assert.equal(proofPurposeOf(d), "authentication", d.type);
    assert.ok(!("accessToken" in d.payload), d.type);
  }
  // The agent's own DID is not the enrolled admin DID.
  const C = s.world.contextClient;
  const impostor = new HcpManagementStandin({
    identity: identityFromKeys(C.sigPriv, C.encPriv),
    provider: { vid: s.world.provider.vid, signingKey: s.world.provider.sigPub, encryptionKey: s.world.provider.encPub },
    carrier: s.vta.mgmtCarrier,
    policy: approveAll(),
    clock: s.clock,
    newId: s.world.ids.next,
  });
  const refused = await impostor.revoke("urn:uuid:00000000-0000-4000-8000-000000000999");
  assert.deepEqual(refused, { kind: "refused", code: "permissionDenied", message: "The request is not authorized." });
});

test("the audit read's `to` is inclusive: an event at exactly `to` is listed", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  const all = await s.standin.audit({ client: s.client.vid });
  assert.ok(all.kind === "events");
  const issued = all.events.find((e) => e.eventType === "grant.issued")!;
  const upTo = await s.standin.audit({ client: s.client.vid, to: issued.timestamp });
  assert.ok(upTo.kind === "events");
  assert.ok(upTo.events.some((e) => e.eventId === issued.eventId));
});

test("a create that is not person-declared is refused malformedRequest, as the VTA refuses it (no invalidRequest)", async () => {
  const s = setup();
  // The stand-in only ever writes person-declared entries; send the others by hand.
  const raw = s.standin as unknown as {
    build(type: string, payload: unknown): TrustTaskDocument<unknown>;
    exchange(doc: TrustTaskDocument<unknown>): Promise<TrustTaskDocument<any>>;
  };
  for (const [declarationType, message] of [
    ["model-inferred", MODEL_INFERRED_REFUSED],
    ["issuer-attested", PERSON_DECLARED_ONLY],
  ] as const) {
    const payload = {
      schema: "https://hcp.example/spec/entry/2.0",
      subject: { id: s.standin.vid },
      content: { profile: "https://hcp.example/spec/profiles/general-context/2.0", value: "Aisle seat.", language: "en" },
      classification: { categories: ["travel_preferences"] },
      assertion: { declarationType },
      record: { provenance: { source: ENTRY_SOURCE } },
    };
    const reply = await raw.exchange(raw.build(`${create.TYPE_URI}#request`, payload));
    assert.equal(reply.type, error.TYPE_URI, declarationType);
    assert.deepEqual([reply.payload.code, reply.payload.message], ["malformedRequest", message]);
  }
});

test("the audit read follows nextCursor across pages", async () => {
  const s = setup();
  const granted = await pairAndAsk(s);
  assert.ok(granted.kind === "granted");
  await s.client.query(granted.grantId, QUERY);
  await s.client.query(granted.grantId, QUERY);
  const read = await s.standin.audit({ client: s.client.vid });
  assert.ok(read.kind === "events");
  assert.deepEqual(read.events.map((e) => e.eventType), ["grant.issued", "context.read", "context.read"]);
  assert.ok(s.standinSent.filter((d) => d.type.includes("audit/read")).length >= 2, "more than one page");
});

// ── The subject.id of a tokenless create is the VTA's (VTI demo contract item 9; Glenn, 2026-11-30) ──────────────────

const UUID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sentSubjects = (s: Setup) =>
  s.standinSent.filter((d) => d.type === `${create.TYPE_URI}#request`).map((d) => d.payload.subject.id as string);

test("create: the first sends a placeholder, not the admin DID; the answered pairwise id is kept and sent from then on", async () => {
  const s = setup();
  assert.equal(s.standin.subjectId, undefined);
  const first = await s.standin.createEntry({ text: "Window seat.", categories: ["travel_preferences"] });
  const pairwise = pairwiseSubjectId(s.standin.vid);
  assert.ok(first.kind === "created");
  assert.deepEqual(first.created, { id: (first.entry as { id: string }).id, subjectId: pairwise, version: 1 });
  assert.equal(s.standin.subjectId, pairwise);
  await s.standin.createEntry({ text: "Aisle seat.", categories: ["travel_preferences"] });
  const sent = sentSubjects(s);
  assert.match(sent[0]!, UUID);
  assert.notEqual(sent[0], s.standin.vid);
  assert.equal(sent[1], pairwise);
  assert.deepEqual(s.vta.createdSubjects.map((c) => c.stored), [pairwise, pairwise]);
  for (const d of s.standinSent.filter((d) => d.type === `${create.TYPE_URI}#request`)) {
    assert.ok(!JSON.stringify(d.payload).includes(s.standin.vid), "no create payload names the admin DID");
  }
});

test("create, as VTI 684fc0b6f before #2905: the sent placeholder is stored as given, kept, and sent again", async () => {
  const s = setup({ vta: { createKeepsSentSubject: true } });
  await s.standin.createEntry({ text: "Window seat.", categories: ["travel_preferences"] });
  await s.standin.createEntry({ text: "Aisle seat.", categories: ["travel_preferences"] });
  const [a, b] = sentSubjects(s);
  assert.match(a!, UUID);
  assert.equal(b, a);
  assert.equal(s.standin.subjectId, a);
});

test("create: the answer wins over a subject.id kept from an earlier run", async () => {
  const s = setup({ standin: { subjectId: "urn:uuid:00000000-0000-4000-8000-0000000000aa" } });
  await s.standin.createEntry({ text: "Window seat.", categories: ["travel_preferences"] });
  assert.deepEqual(sentSubjects(s), ["urn:uuid:00000000-0000-4000-8000-0000000000aa"]);
  assert.equal(s.standin.subjectId, pairwiseSubjectId(s.standin.vid));
});

test("create responses captured from the VTA (A9 golden, lab run) validate and are read as whole Entries", () => {
  const captured = JSON.parse(readFileSync(new URL("./fixtures/vta-create-responses.json", import.meta.url), "utf8"));
  for (const name of ["a9Golden", "labRun1"]) {
    const payload = captured[name];
    assert.deepEqual(schemaErrors(create.RESPONSE_PAYLOAD_SCHEMA, payload), [], name);
    assert.equal("ref" in payload.entry, false, `${name}: a Management Client gets the Entry, not a Disclosure`);
    assert.deepEqual(readCreatedEntry(payload.entry), { id: payload.entry.id, subjectId: payload.entry.subject.id, version: 1 }, name);
  }
  // control: a Disclosure (a ref, no id), what a create under a token answers, is not read as an Entry.
  assert.equal(readCreatedEntry({ ref: "r1", version: 1, content: {} }), undefined);
  assert.equal(readCreatedEntry(undefined), undefined);
});
