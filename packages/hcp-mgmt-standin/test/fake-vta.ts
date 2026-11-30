// A fake VTA for the stand-in's tests and the end-to-end example. It answers
// as VTI main's merged HCP provider does (A3 #2867, A5 #2871, A4 #2880, the
// sweep #2875, the A9 transcript #2874) and as A6 (#2882, open) reads the log.
//
// The agent's side is the vendored reference provider (examples/hcp-demo-ts,
// in the agent client's test/reference/), used as it is: grants/request with
// its hold, entries/query, and the person's approve or decline. The reference
// provider has no consent request, audit/read, summary, tokenless revoke or
// create, so this fake adds them around it, in the VTA's shapes:
//
//   - a held grant request raises a task-consent/request to the Management
//     Client: VTA-signed (authentication), `parentThreadId` = the held thread,
//     the six VTI hcp.md §5.1 effect kinds, no grantId; where an access detail
//     names no purpose, one hcpPurpose with `choose: true` that names the
//     purpose approving allows (the first configured); the term's `expiresAt`
//     is the latest the grant can end (the hold's end plus 4 hours);
//   - a task-consent/decision (assertionMethod, by the admin DID, echoing the
//     challenge and digest) approves or declines the hold: `granted` with
//     `approvals`, or `denied`; a digest with no live pending request is
//     `task-consent/decision:noPending`, a wrong challenge `permissionDenied`;
//   - tokenless governance from the admin DID only (question 56): revoke,
//     audit/read, disclosures/summary, entries/create (person-declared);
//   - audit events in hcp/_shared/0.1 AuditEvent shape, as A6 projects them:
//     grant.issued (`data.modality` and `acr`), context.read (`disclosed`,
//     `data.categoriesSearched`, `participants.retrievalId`), context.created,
//     grant.revoked, revocation.notified (`data.outcome`, `noticeId`, and
//     since VTI #2935 `attempts` and `lastUseUntil`; the agent initiates a
//     `delivered` or a refusal's `abandoned`, the provider a give-up);
//     `participants.clientOperator` for a registered client; a cursor works
//     only with the filters it was issued for;
//   - VTI A2's revoke rules: an unknown grantId is permissionDenied; an
//     already-revoked or expired grant is revoked with no event and no notice;
//   - a create that is not person-declared is malformedRequest, with A4's
//     messages; the stored entry's provenance is A4's;
//   - a tokenless create answers the whole Entry, stored, asserted and audited
//     under the person's pairwise id whatever subject.id was sent, the
//     Management Client's operator being that id too (VTI #2905); a
//     re-delivered create gets the same answer and no second event; a create
//     under a token answers a Disclosure with its ref (demo contract item 9);
//   - the revocation notice (threadId = its noticeId, the same on every
//     attempt, a fresh document each time, settled only by an acknowledgement
//     from the VID it was sent to) goes to the agent only when something was disclosed under the
//     grant, and only when the test says (`deliverNotices`), so "Telling…" can
//     be seen first; a non-retryable error in answer abandons it (A5).
//
// Entries the Management Client creates are added to the reference provider's
// query answers here (its store is not reachable): the reply is re-signed by
// the VTA's own key.

import { createHash } from "node:crypto";

import { base58 } from "@scure/base";
import { rejectWith, respondWith, type SpecPolicy, type TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import { canonicalize, DataIntegrityProofVerifier, signTrustTask } from "@openvtc/trust-tasks-proof";
import { TspConsumer, advertisedSender, packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";
import * as auditRead from "@openvtc/trust-tasks/hcp/audit/read/0.1/payload";
import * as summaryTask from "@openvtc/trust-tasks/hcp/disclosures/summary/0.1/payload";
import * as create from "@openvtc/trust-tasks/hcp/entries/create/0.1/payload";
import * as query from "@openvtc/trust-tasks/hcp/entries/query/0.1/payload";
import * as grantRequest from "@openvtc/trust-tasks/hcp/grants/request/0.1/payload";
import * as revoke from "@openvtc/trust-tasks/hcp/grants/revoke/0.1/payload";
import * as revoked from "@openvtc/trust-tasks/hcp/grants/revoked/0.1/payload";
import * as consentDecision from "@openvtc/trust-tasks/task-consent/decision/0.2/payload";
import * as consentRequest from "@openvtc/trust-tasks/task-consent/request/0.1/payload";
import type { Carrier } from "@starter/hcp-agent-client";

import { proofPurposeOf, schemaValidator, type AuditEvent, type Effect } from "../src/index.js";
// The reference provider and its harness, from the agent client's tests (see README, "Shared pieces").
import { World, referenceCarrier } from "../../hcp-agent-client/test/harness.js";

export { ASK, PURPOSE, World } from "../../hcp-agent-client/test/harness.js";

const NEUTRAL_DENIAL = "The request is not authorized.";
/** The VTA's refusal of a model-inferred create (VTI A4, vta-hcp entries.rs; HCP 15.1). */
export const MODEL_INFERRED_REFUSED = "this provider does not accept model-inferred entries (HCP 15.1)";
/** The VTA's refusal of any other declaration type (VTI A4; V0 is person-declared only). */
export const PERSON_DECLARED_ONLY = "this provider accepts person-declared entries only";
/** The VTA's refusal of a cursor issued for other filters, or expired (VTI A6, cursor.rs). */
export const CURSOR_REFUSED = "the cursor was not issued for this request, or it has expired";
/** The purpose a `choose: true` effect names: the VTA's first configured purpose (VTI A3, `[hcp] purposes`). */
export const DEFAULT_PURPOSE = { code: "https://registry.trustoverip.org/dtg/purpose/task-execution/1", description: "Carry out a task you asked the agent to do" };
const ENTRY_SCHEMA = "https://hcp.example/spec/entry/2.0";
const GRANT_LIFETIME = 4 * 3600;
const CONSENT_LIFETIME = 300;
const MAX_USE_SECONDS = 3600;

/** Builds the effects for a held request; the default is the §5.1 contract in the contract's order. */
export type EffectsFor = (ask: grantRequest.Payload, client: { id: string; name: string; operator: { id: string; name: string } }, expiresAt: string) => Effect[];

export const defaultEffects: EffectsFor = (ask, client, expiresAt) => {
  const effects: Effect[] = [
    { kind: "hcpClient", summary: `${client.name}, run by ${client.operator.name}`, detail: { clientId: client.id, name: client.name, operator: client.operator } },
  ];
  const purposes = new Map<string, string>();
  let unnamed = false;
  for (const a of ask.access as { actions?: string[]; categories?: string[]; purposes?: { code: string; description: string }[] }[]) {
    for (const c of a.categories ?? []) effects.push({ kind: "hcpCategory", summary: `${(a.actions ?? ["read"]).join(", ")}: ${c.replace(/_/g, " ")}.`, detail: { category: c, description: c.replace(/_/g, " "), actions: a.actions ?? ["read"] } });
    if ((a.purposes ?? []).length === 0) unnamed = true;
    for (const p of a.purposes ?? []) purposes.set(p.code, p.description);
  }
  for (const [purpose, description] of purposes) effects.push({ kind: "hcpPurpose", summary: `For: ${description}.`, detail: { purpose, description } });
  // VTI A3: one choice where a detail names none, naming the purpose approving allows; nothing is left to pick.
  if (unnamed) {
    effects.push({
      kind: "hcpPurpose",
      summary: `The agent named no purpose for some of what it asks. Approving allows: ${DEFAULT_PURPOSE.description}.`,
      detail: { purpose: DEFAULT_PURPOSE.code, description: DEFAULT_PURPOSE.description, choose: true },
    });
  }
  effects.push(
    { kind: "hcpUseUntil", summary: "Each answer usable for up to 1 hour", detail: { maxUseSeconds: 3600 } },
    { kind: "hcpGrantTerm", summary: `Temporary, until ${expiresAt}`, detail: { persistence: "temporary", expiresAt } },
    { kind: "hcpDirectives", summary: "Does not follow your directives yet", detail: { followsDirectives: false } },
  );
  return effects;
};

interface PendingConsent {
  threadId: string;
  clientVid: string;
  challenge: string;
  payloadDigest: string;
  expiresAt: number;
}

export interface FakeVtaOptions {
  effectsFor?: EffectsFor;
  /** Refuse hcp/audit/read (an older VTA): the stand-in then falls back to the summary. */
  auditReadRefused?: boolean;
  /**
   * Store a tokenless create's subject.id as sent, as VTI 684fc0b6f did before #2905. By default the fake stores
   * and answers the person's pairwise id instead, as the VTA has since VTI #2905 (main 1cb1ab7f0a).
   */
  createKeepsSentSubject?: boolean;
  /**
   * Leave `attempts` and `lastUseUntil` out of revocation.notified's `data`, as the VTA did before VTI #2935 (main
   * 3a1abb27): the stand-in then takes the latest useUntil from the grant's context.read events.
   */
  noticeDataBefore2935?: boolean;
}

/** The person's pairwise subject.id for `clientVid` (vta-service `pairwise_subject_id`: an HMAC; a hash here). */
export const pairwiseSubjectId = (clientVid: string) =>
  `urn:vti:hcp:subject:${createHash("sha256").update(`fake-vta-subject|${clientVid}`).digest("hex")}`;

export class FakeVta {
  readonly world: World;
  readonly events: AuditEvent[] = [];
  /** Every consent request sent, and the Management Client's answer to it. */
  readonly consentLog: { request: TrustTaskDocument<consentRequest.Payload>; status: string | undefined }[] = [];
  /** Where a consent request is pushed: the Management Client's `receive`. */
  pushConsent?: (wire: Uint8Array) => Promise<Uint8Array | undefined>;
  /** Where a revocation notice is pushed: the agent client's `receive`. */
  pushNotice?: (wire: Uint8Array) => Promise<Uint8Array | undefined>;
  readonly agentCarrier: Carrier;
  readonly mgmtCarrier: Carrier;

  private readonly options: FakeVtaOptions;
  /** Each tokenless create's subject.id, as sent and as stored. */
  readonly createdSubjects: { sent: string | undefined; stored: string }[] = [];
  /** Pending consent requests by payloadDigest (the VTA finds one by the decision's digest, then checks the challenge). */
  private readonly pending = new Map<string, PendingConsent>();
  private readonly raised = new Set<string>();
  private readonly created: { entryId: string; category: string; content: Record<string, unknown> }[] = [];
  /** Each tokenless create's answer, by the document's id: a re-delivery gets it again. */
  private readonly createAnswers = new Map<string, unknown>();
  /** Each revoked grant's noticeId, minted once: every attempt carries it (VTI A5). */
  private readonly noticeIds = new Map<string, string>();
  /** The attempts each revoked grant's notice has taken so far (VTI notify.rs `NoticeState::Pending { attempts }`). */
  private readonly noticeAttempts = new Map<string, number>();
  /** The useUntil of each entry a create under a token answered, by grant (the VTA's context.created `use_until`). */
  private readonly createdUseUntil: { grantId: string; useUntil: string }[] = [];
  private readonly consumer: TspConsumer;
  private readonly specs: Record<string, SpecPolicy> = {
    [revoke.TYPE_URI]: revoke.SPEC,
    [auditRead.TYPE_URI]: auditRead.SPEC,
    [summaryTask.TYPE_URI]: summaryTask.SPEC,
    [create.TYPE_URI]: create.SPEC,
    [consentDecision.TYPE_URI]: consentDecision.SPEC,
  };

  constructor(world = new World(), options: FakeVtaOptions = {}) {
    this.world = world;
    this.options = options;
    const P = world.provider;
    const M = world.management;
    this.consumer = new TspConsumer({
      recipientVid: P.vid,
      decryptionKey: P.encPriv,
      signingKey: P.sigPriv,
      resolveSender: (vid) => {
        const p = world.byVid(vid);
        return { encryptionKey: p.encPub, signingKey: p.sigPub };
      },
      proofVerifier: new DataIntegrityProofVerifier({ now: world.clock.now }),
      payloadValidator: schemaValidator,
      now: world.clock.now,
      newErrorId: world.ids.next,
    });
    const reference = referenceCarrier(world);
    this.agentCarrier = async (wire, context) => this.fromAgent(wire, await reference(wire, context));
    this.mgmtCarrier = async (wire) => {
      const sender = world.byVid(advertisedSender(wire)!);
      const unpacked = await unpackTrustTask(wire, { recipientVid: P.vid, keys: { receiverDecryptionKey: P.encPriv, senderSigningKey: sender.sigPub } });
      const spec = this.specs[unpacked.document.type.split("#")[0]!];
      if (spec === undefined) throw new Error(`the fake VTA has no Management Client handler for ${unpacked.document.type}`);
      const received = await this.consumer.consume(unpacked, spec, (doc) => this.governance(doc as TrustTaskDocument<any>, M.vid) as never);
      if (received.reply === undefined) throw new Error(`no reply: ${received.outcome.kind}`);
      return this.consumer.packReply(received);
    };
  }

  // ── The agent's side: the reference provider, watched ──────────────────────

  private async fromAgent(requestWire: Uint8Array, replyWire: Uint8Array): Promise<Uint8Array> {
    const { provider: P, contextClient: C } = this.world;
    const request = (await unpackTrustTask(requestWire, { recipientVid: P.vid, keys: { receiverDecryptionKey: P.encPriv, senderSigningKey: C.sigPub } })).document as unknown as TrustTaskDocument<any>;
    const reply = (await unpackTrustTask(replyWire, { recipientVid: C.vid, keys: { receiverDecryptionKey: C.encPriv, senderSigningKey: P.sigPub } })).document as unknown as TrustTaskDocument<any>;
    const type = request.type.split("#")[0];
    const threadId = request.threadId ?? request.id;
    const agentVid = request.issuer!;

    if (type === grantRequest.TYPE_URI) {
      const hold = this.world.held.get(threadId);
      if (hold?.state === "pending" && !this.raised.has(threadId)) {
        this.raised.add(threadId);
        await this.raiseConsent(threadId, agentVid, request.payload as grantRequest.Payload);
      }
      if (reply.type === grantRequest.RESPONSE_TYPE_URI) {
        const grant = (reply.payload as grantRequest.Response).grant;
        if (!this.events.some((e) => e.eventType === "grant.issued" && e.grantId === grant.grantId)) {
          this.audit("grant.issued", { role: "context-client", id: agentVid }, grant.grantId, { data: { modality: "task-consent", acr: null } });
        }
      }
      return replyWire;
    }

    if (type === query.TYPE_URI && reply.type === query.RESPONSE_TYPE_URI) {
      const p = request.payload as query.Payload;
      const grant = this.world.grants.find((g) => g.client === request.issuer && g.status === "active" && g.purposes.includes(p.purpose))!;
      const asked = (p.categories ?? grant.categories) as string[];
      const payload = structuredClone(reply.payload) as { entries: Record<string, unknown>[]; retrievalId: string };
      // VTI A4: useUntil = min(retrieval + 1 h, the grant's expiresAt); a person-declared entry with no
      // confirmation record is disclosed `confirmed: false` (HCP 7.4).
      const useUntil = new Date(Math.min(Date.parse(this.world.clock.plus(MAX_USE_SECONDS)), Date.parse(grant.expiresAt))).toISOString().replace(/\.\d{3}Z$/, "Z");
      for (const c of this.created.filter((e) => asked.includes(e.category))) {
        payload.entries.unshift({
          ref: `hcp-ref-${c.entryId.slice(-4)}`,
          version: 1,
          content: c.content,
          assertion: { declarationType: "person-declared" },
          classification: { categories: [c.category] },
          standing: { assurance: "authenticated", confirmed: false },
          useUntil,
        });
      }
      const disclosed = payload.entries.map((e) => ({ entryId: entryIdOf(String(e.ref)), version: 1, useUntil: String(e.useUntil) }));
      this.audit("context.read", { role: "context-client", id: agentVid }, grant.grantId, {
        categories: asked,
        purpose: p.purpose,
        disclosed,
        participants: { retrievalId: payload.retrievalId },
        data: { categoriesSearched: asked },
      });
      if (payload.entries.length === (reply.payload as { entries: unknown[] }).entries.length) return replyWire;
      const { proof: _proof, ...unsigned } = reply;
      const resigned = signTrustTask({ ...unsigned, payload }, P.signer, { proofPurpose: "authentication", created: new Date(Date.parse(reply.issuedAt!)) });
      return packTrustTask(resigned as unknown as Record<string, unknown>, { senderVid: P.vid, receiverVid: C.vid, keys: { senderSigningKey: P.sigPriv, receiverEncryptionKey: C.encPub } });
    }
    return replyWire;
  }

  /** The VTA raises a task-consent/request to the person's Management Client for a newly held request. */
  private async raiseConsent(threadId: string, clientVid: string, ask: grantRequest.Payload): Promise<void> {
    const { world } = this;
    const P = world.provider;
    const M = world.management;
    const registration = world.registeredClients.get(clientVid)!;
    const challenge = createHash("sha256").update(`challenge:${threadId}`).digest("hex");
    const digest = createHash("sha256").update(challenge).update(canonicalize(ask as unknown as Record<string, unknown>)).digest();
    const payloadDigest = `z${base58.encode(Uint8Array.from([0x12, 0x20, ...digest]))}`;
    const expiresAt = world.clock.plus(CONSENT_LIFETIME);
    // The latest the grant can end: a hold approved at its last moment, plus the lifetime (VTI A3 `latest_expiry`).
    const grantExpiresAt = new Date(Date.parse(expiresAt) + GRANT_LIFETIME * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const effects = (this.options.effectsFor ?? defaultEffects)(ask, { id: clientVid, ...registration }, grantExpiresAt);
    const payload: consentRequest.Payload = {
      challenge,
      taskType: grantRequest.TYPE_URI,
      payloadDigest,
      sideEffects: "mutating",
      exposure: { discloses: "secret", actsAsSubject: false },
      effects,
      requester: clientVid,
      approverSet: "org.openvtc.hcp-management-client",
      minApprovals: 1,
      excludeRequester: true,
      expiresAt,
    } as consentRequest.Payload;
    const id = world.ids.next();
    const doc = signTrustTask(
      { id, type: consentRequest.TYPE_URI, issuer: P.vid, recipient: M.vid, issuedAt: world.clock.tick(), parentThreadId: threadId, payload } as TrustTaskDocument<consentRequest.Payload>,
      P.signer,
      { proofPurpose: "authentication", created: new Date(world.clock.now()) },
    );
    this.pending.set(payloadDigest, { threadId, clientVid, challenge, payloadDigest, expiresAt: Date.parse(expiresAt) });
    const entry: { request: TrustTaskDocument<consentRequest.Payload>; status: string | undefined } = { request: doc, status: undefined };
    this.consentLog.push(entry);
    if (this.pushConsent === undefined) return;
    const wire = await packTrustTask(doc as unknown as Record<string, unknown>, { senderVid: P.vid, receiverVid: M.vid, keys: { senderSigningKey: P.sigPriv, receiverEncryptionKey: M.encPub } });
    const replyWire = await this.pushConsent(wire);
    if (replyWire === undefined) return;
    const reply = (await unpackTrustTask(replyWire, { recipientVid: P.vid, keys: { receiverDecryptionKey: P.encPriv, senderSigningKey: M.sigPub } })).document as unknown as TrustTaskDocument<any>;
    entry.status = reply.payload?.status ?? reply.payload?.code;
  }

  // ── The Management Client's side ───────────────────────────────────────────

  private governance(doc: TrustTaskDocument<any>, adminVid: string): TrustTaskDocument<unknown> {
    const { world } = this;
    const P = world.provider;
    const reply = (payload: unknown) => signTrustTask(respondWith(doc, world.ids.next(), payload, world.clock.tick), P.signer, { proofPurpose: "authentication", created: new Date(world.clock.now()) }) as TrustTaskDocument<unknown>;
    const refuse = (code: string, message = NEUTRAL_DENIAL) =>
      signTrustTask(rejectWith(doc, world.ids.next(), { code, message, retryable: false }, world.clock.tick) as TrustTaskDocument<unknown>, P.signer, { proofPurpose: "authentication", created: new Date(world.clock.now()) });
    const type = doc.type.split("#")[0];
    const p = doc.payload;

    // A create under a token (a Context Client's write): a Disclosure with the entry's grant-scoped ref (VTI demo
    // contract item 9, vta-hcp entries.rs `respond`), never the whole Entry.
    if (type === create.TYPE_URI && p.accessToken !== undefined) return this.createUnderToken(doc, reply, refuse);
    // Only the enrolled admin DID, by its request proof (question 56; VTI hcp.md §4.4).
    if (doc.issuer !== adminVid) return refuse("permissionDenied");
    if (type === consentDecision.TYPE_URI) {
      if (proofPurposeOf(doc) !== "assertionMethod") return refuse("permissionDenied");
      // VTI task_consent.rs: an expired (or swept, #2875) pending reads as absent; then the challenge must match.
      const pending = this.pending.get(p.payloadDigest);
      if (pending === undefined || world.clock.now() >= pending.expiresAt) return refuse("task-consent/decision:noPending", "no pending request for this payloadDigest");
      if (pending.challenge !== p.challenge) return refuse("permissionDenied", "challenge does not match the pending request");
      this.pending.delete(p.payloadDigest);
      if (p.decision === "approve") world.personApproves(pending.threadId);
      else world.personDeclines(pending.threadId);
      return reply(p.decision === "approve" ? { approvals: 1, payloadDigest: p.payloadDigest, status: "granted" } : { payloadDigest: p.payloadDigest, status: "denied" });
    }
    if (proofPurposeOf(doc) !== "authentication") return refuse("permissionDenied");
    if (p.accessToken !== undefined) return refuse("permissionDenied"); // this fake takes the tokenless path only

    switch (type) {
      case revoke.TYPE_URI: {
        const grant = world.grants.find((g) => g.grantId === p.grantId);
        if (grant === undefined) return refuse("permissionDenied");
        // VTI hcp.md §8 ("Repeats and unknown grants"): revoking an already-revoked or an expired grant succeeds with
        // the empty response, appends no event and sends no notice.
        if (grant.status === "active" && Date.parse(grant.expiresAt) > world.clock.now()) {
          grant.status = "revoked";
          grant.revokedAt = world.clock.iso();
          this.audit("grant.revoked", { role: "management-client", id: adminVid }, grant.grantId, {});
        }
        return reply({});
      }
      case auditRead.TYPE_URI: {
        if (this.options.auditReadRefused) return refuse("unsupportedType", "hcp/audit/read is not served.");
        const matching = this.events.filter(
          (e) =>
            (p.client === undefined || this.clientOf(e) === p.client) &&
            (p.eventType === undefined || e.eventType === p.eventType) &&
            (p.from === undefined || Date.parse(e.timestamp) >= Date.parse(p.from)) &&
            (p.to === undefined || Date.parse(e.timestamp) <= Date.parse(p.to)), // both bounds inclusive (hcp/audit/read)
        );
        // VTI A6: a cursor is bound to the filters it was issued for (never `limit`).
        const filters = JSON.stringify([p.client ?? null, p.category ?? null, p.eventType ?? null, p.from ?? null, p.to ?? null]);
        const bound = createHash("sha256").update(filters).digest("hex").slice(0, 16);
        let start = 0;
        if (p.cursor !== undefined) {
          const [position, binding] = String(p.cursor).slice(4).split(".");
          if (!p.cursor.startsWith("cur:") || binding !== bound || !/^\d+$/.test(position ?? "")) return refuse("malformedRequest", CURSOR_REFUSED);
          start = Number(position);
        }
        const limit = p.limit ?? 2; // small pages, so the client's cursor handling is exercised
        const page = matching.slice(start, start + limit);
        return reply(start + limit < matching.length ? { events: page, nextCursor: `cur:${start + limit}.${bound}` } : { events: page });
      }
      case summaryTask.TYPE_URI:
        return reply({ clients: this.summary(p.client) });
      case create.TYPE_URI: {
        // As the VTA refuses them (VTI A4): HCP "invalid request" is malformedRequest; there is no invalidRequest code.
        if (p.schema !== ENTRY_SCHEMA) return refuse("malformedRequest", `schema is ${ENTRY_SCHEMA}`);
        if (p.assertion?.declarationType === "model-inferred") return refuse("malformedRequest", MODEL_INFERRED_REFUSED);
        if (p.assertion?.declarationType !== "person-declared") return refuse("malformedRequest", PERSON_DECLARED_ONLY);
        // A re-delivered create (the same document id) gets the same answer and no second context.created (item 9).
        const again = this.createAnswers.get(doc.id!);
        if (again !== undefined) return reply(again);
        const entryId = world.ids.next();
        for (const category of p.classification.categories as string[]) this.created.push({ entryId, category, content: p.content });
        // VTI #2905: the sent subject.id is ignored; the entry is stored, asserted and audited under the person's pairwise
        // id for the Management Client's DID, and the Management Client's operator in the answer is that id too.
        const subject = this.options.createKeepsSentSubject ? p.subject : { id: pairwiseSubjectId(adminVid) };
        this.createdSubjects.push({ sent: p.subject?.id, stored: subject.id });
        this.audit("context.created", { role: "management-client", id: adminVid }, null, {
          entryId,
          categories: p.classification.categories,
          ...(this.options.createKeepsSentSubject ? {} : { participants: { authorizingPrincipal: { id: subject.id } } }),
        });
        // To a Management Client, the entry as stored (HCP 4.2), its provenance recorded by the provider (HCP 3.5), as
        // VTI A4 writes it (the A9 transcript, section 5).
        const now = world.clock.iso();
        const operator = this.options.createKeepsSentSubject ? adminVid : subject.id;
        const registration = { id: adminVid, name: "Management Client", operator: { id: operator, name: "Authorizing Principal" } };
        const answer = {
          entry: {
            schema: p.schema,
            id: entryId,
            type: ["ContextEntry"],
            subject,
            content: p.content,
            classification: p.classification,
            assertion: p.assertion,
            record: {
              status: "active",
              version: 1,
              provenance: {
                assertedBy: { id: subject.id, assurance: "authenticated" },
                assertedAt: now,
                source: p.record.provenance.source,
                submittedByClient: registration,
                authorizedUnder: adminVid,
                recordedByProvider: world.provider.vid,
                recordedAt: now,
              },
            },
          },
        };
        this.createAnswers.set(doc.id!, answer);
        return reply(answer);
      }
      default:
        return refuse("unsupportedType", `Not served: ${type}`);
    }
  }

  /**
   * `hcp/entries/create` under a token: the token must be a grant's, presented by its client, still live, and the grant must
   * cover `write` for every category. Answered with a Disclosure (ref, version, content, assertion, classification,
   * standing, useUntil), as vta-hcp entries.rs `disclosure_json` builds it: no id, subject or record.
   */
  private createUnderToken(
    doc: TrustTaskDocument<any>,
    reply: (payload: unknown) => TrustTaskDocument<unknown>,
    refuse: (code: string, message?: string) => TrustTaskDocument<unknown>,
  ): TrustTaskDocument<unknown> {
    const { world } = this;
    const p = doc.payload;
    if (proofPurposeOf(doc) !== "authentication") return refuse("permissionDenied");
    const digest = createHash("sha256").update(String(p.accessToken)).digest("hex");
    const grant = world.grants.find((g) => g.tokenDigests.has(digest));
    // The VTA's order since VTI #2939 (trust-tasks #1427): token, grant, binding, then tombstone and expiry, then
    // scope. An unknown token is hcp:invalidToken whoever sends it; any token of another VID's grant, live or dead,
    // is permissionDenied; only the grant's own client hears hcp:invalidToken for a revoked or expired one.
    if (grant === undefined) return refuse("hcp:invalidToken", "the access token is not valid");
    if (grant.client !== doc.issuer) return refuse("permissionDenied");
    if (grant.status !== "active" || Date.parse(grant.expiresAt) <= world.clock.now()) return refuse("hcp:invalidToken", "the access token is not valid");
    const categories = p.classification.categories as string[];
    const writes = (grant.access as { actions?: string[]; categories?: string[] }[]).filter((a) => (a.actions ?? []).includes("write"));
    if (!categories.every((c) => writes.some((a) => (a.categories ?? []).includes(c)))) return refuse("permissionDenied");
    if (p.assertion?.declarationType !== "person-declared") return refuse("malformedRequest", PERSON_DECLARED_ONLY);
    const entryId = world.ids.next();
    for (const category of categories) this.created.push({ entryId, category, content: p.content });
    this.audit("context.created", { role: "context-client", id: doc.issuer! }, grant.grantId, { entryId, categories });
    const useUntil = new Date(Math.min(Date.parse(world.clock.plus(MAX_USE_SECONDS)), Date.parse(grant.expiresAt))).toISOString().replace(/\.\d{3}Z$/, "Z");
    this.createdUseUntil.push({ grantId: grant.grantId, useUntil });
    return reply({
      entry: {
        ref: `hcp-ref-${entryId.slice(-4)}`,
        version: 1,
        content: p.content,
        assertion: p.assertion,
        classification: p.classification,
        standing: { assurance: "authenticated", confirmed: false },
        useUntil,
      },
    });
  }

  /** The client an event belongs to: the grant's client (question 29's assumption). */
  private clientOf(e: AuditEvent): string | undefined {
    if (e.grantId === null) return undefined;
    return this.world.grants.find((g) => g.grantId === e.grantId)?.client;
  }

  private summary(client?: string): unknown[] {
    const out: unknown[] = [];
    for (const [vid, registration] of this.world.registeredClients) {
      if (client !== undefined && vid !== client) continue;
      const reads = this.events.filter((e) => e.eventType === "context.read" && this.clientOf(e) === vid && (e.disclosed?.length ?? 0) > 0);
      if (reads.length === 0) continue; // listed only once it received context
      // VTI A6: the grants disclosed under, each `revoked`, `expired` past its expiresAt, else `active`.
      const now = this.world.clock.now();
      const readGrants = new Set(reads.map((e) => e.grantId));
      const grants = this.world.grants.filter((g) => g.client === vid && readGrants.has(g.grantId));
      const status = (g: (typeof grants)[number]) => (g.status === "revoked" ? "revoked" : now >= Date.parse(g.expiresAt) ? "expired" : "active");
      const notices = this.events.filter((e) => e.eventType === "revocation.notified" && this.clientOf(e) === vid);
      const last = notices[notices.length - 1];
      const useUntils = reads.flatMap((e) => e.disclosed!.map((d) => d.useUntil)).sort();
      const latestUse = useUntils[useUntils.length - 1] ?? null;
      // usableUntil: the latest useUntil disclosed, or the delivery time if earlier (HCP 6.2.4).
      const delivered = last?.data?.outcome === "delivered" ? last.timestamp : undefined;
      const usableUntil = delivered !== undefined && (latestUse === null || Date.parse(delivered) < Date.parse(latestUse)) ? delivered : latestUse;
      out.push({
        client: { id: vid, name: registration.name, operator: registration.operator },
        grants: grants.map((g) => ({ grantId: g.grantId, status: status(g) })),
        categories: [...new Set(reads.flatMap((e) => (e.categories as string[]) ?? []))],
        purposes: [...new Set(reads.map((e) => e.purpose as string))],
        entries: new Set(reads.flatMap((e) => e.disclosed!.map((d) => d.entryId))).size,
        retrievals: reads.length,
        firstAt: reads[0]!.timestamp,
        lastAt: reads[reads.length - 1]!.timestamp,
        usableUntil,
        notification: (last?.data?.outcome as string | undefined) ?? "none",
      });
    }
    return out;
  }

  private audit(eventType: string, initiator: { role: string; id: string }, grantId: string | null, extra: { categories?: string[]; purpose?: string; disclosed?: AuditEvent["disclosed"]; data?: Record<string, unknown>; participants?: Record<string, unknown>; entryId?: string }): void {
    const event: AuditEvent = {
      eventId: this.world.ids.next(),
      eventType,
      timestamp: this.world.clock.iso(),
      participants: { initiator, provider: { id: this.world.provider.vid }, ...this.operatorOf(grantId), ...(extra.participants ?? {}) },
      entryId: extra.entryId ?? null,
      relatedEntryId: null,
      purpose: extra.purpose ?? null,
      purposeDescription: null,
      grantId,
    };
    if (extra.categories !== undefined) event.categories = extra.categories;
    if (extra.disclosed !== undefined) event.disclosed = extra.disclosed;
    if (extra.data !== undefined) event.data = extra.data;
    this.events.push(event);
  }

  /** `participants.clientOperator` for an event whose client is registered (VTI A6). */
  private operatorOf(grantId: string | null): { clientOperator?: { id: string } } {
    const client = grantId === null ? undefined : this.world.grants.find((g) => g.grantId === grantId)?.client;
    const registration = client === undefined ? undefined : this.world.registeredClients.get(client);
    return registration === undefined ? {} : { clientOperator: { id: registration.operator.id } };
  }

  // ── Notices ────────────────────────────────────────────────────────────────

  /**
   * Send the revocation notice for each revoked grant under which something
   * was disclosed and that has no final notice yet, and record the outcome.
   * `abandon` records `abandoned` instead of sending (the agent stayed offline).
   */
  async deliverNotices(options: { abandon?: boolean } = {}): Promise<number> {
    const { world } = this;
    const P = world.provider;
    const C = world.contextClient;
    let sent = 0;
    for (const grant of world.grants.filter((g) => g.status === "revoked")) {
      if (this.events.some((e) => e.eventType === "revocation.notified" && e.grantId === grant.grantId)) continue;
      const reads = this.events.filter((e) => e.eventType === "context.read" && e.grantId === grant.grantId && (e.disclosed?.length ?? 0) > 0);
      if (reads.length === 0) continue; // nothing disclosed, so no notice is due
      let noticeId = this.noticeIds.get(grant.grantId);
      if (noticeId === undefined) this.noticeIds.set(grant.grantId, (noticeId = world.ids.next()));
      // Since VTI #2935 (main 3a1abb27) the VTA's revocation.notified carries `data.outcome`, `noticeId`, `attempts`
      // (the attempts the notice took) and `lastUseUntil` (vta-hcp revoke.rs `last_use_until`: the latest useUntil
      // among the copies disclosed to the client under the grant, by context.read or a create under its token; absent
      // when there were none). `noticeDataBefore2935` leaves the last two out, as the VTA did before.
      const data = (outcome: string) => {
        const d: Record<string, unknown> = { outcome, noticeId };
        if (this.options.noticeDataBefore2935) return { data: d };
        d.attempts = this.noticeAttempts.get(grant.grantId) ?? 0;
        const lastUseUntil = this.lastUseUntil(grant.grantId);
        if (lastUseUntil !== undefined) d.lastUseUntil = lastUseUntil;
        return { data: d };
      };
      if (options.abandon || this.pushNotice === undefined) {
        // Given up after 24 hours: the provider's act.
        this.audit("revocation.notified", { role: "hcp-provider", id: P.vid }, grant.grantId, data("abandoned"));
        continue;
      }
      // Every attempt is a new document (fresh id and issuedAt) on the notice's thread, threadId = noticeId (VTI A5).
      const notice = world.request(P, C, revoked.TYPE_URI, { grantId: grant.grantId, noticeId, revokedAt: grant.revokedAt! }, noticeId);
      const wire = await packTrustTask(notice as unknown as Record<string, unknown>, { senderVid: P.vid, receiverVid: C.vid, keys: { senderSigningKey: P.sigPriv, receiverEncryptionKey: C.encPub } });
      this.noticeAttempts.set(grant.grantId, (this.noticeAttempts.get(grant.grantId) ?? 0) + 1);
      const ackWire = await this.pushNotice(wire);
      const ack = ackWire === undefined ? undefined : ((await unpackTrustTask(ackWire, { recipientVid: P.vid, keys: { receiverDecryptionKey: P.encPriv, senderSigningKey: C.sigPub } })).document as unknown as TrustTaskDocument<any>);
      // Only an acknowledgement on the notice's thread, from the VID the notice was sent to, counts: anything else (or
      // nothing) leaves the notice to be retried on the next call, as a fresh document.
      if (ack?.threadId !== noticeId || ack.issuer !== notice.recipient || ack.recipient !== P.vid) continue;
      if (ack.type !== revoked.RESPONSE_TYPE_URI) {
        // A non-retryable error from the client abandons the notice; `unavailable` (retryable) leaves it to be retried.
        if (ack.payload?.retryable === false) {
          world.clock.tick();
          this.audit("revocation.notified", { role: "context-client", id: C.vid }, grant.grantId, data("abandoned"));
        }
        continue;
      }
      world.clock.tick();
      // The acknowledgement is the client's act: the chain row's actor is its VID.
      this.audit("revocation.notified", { role: "context-client", id: C.vid }, grant.grantId, data("delivered"));
      sent++;
    }
    return sent;
  }

  /**
   * vta-hcp revoke.rs `last_use_until`: the latest useUntil among the copies disclosed under `grantId` (its successful
   * context.read events' `disclosed`, and the entries a create under its token answered), or undefined when none.
   */
  private lastUseUntil(grantId: string): string | undefined {
    const all = [
      ...this.events.filter((e) => e.eventType === "context.read" && e.grantId === grantId).flatMap((e) => (e.disclosed ?? []).map((d) => d.useUntil)),
      ...this.createdUseUntil.filter((c) => c.grantId === grantId).map((c) => c.useUntil),
    ];
    return all.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
  }
}

/** A stable urn:uuid for a reference entry's `ref` (the audit log names entries by id). */
function entryIdOf(ref: string): string {
  const h = createHash("sha256").update(ref).digest("hex");
  return `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
