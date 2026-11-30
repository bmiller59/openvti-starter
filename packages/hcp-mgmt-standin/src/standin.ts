// A stand-in for the person's HCP Management Client: the role Keyring plays.
//
//   receive       the VTA's task-consent/request for a held hcp/grants/request:
//                 checked, matched to what the person scanned on the thread,
//                 answered `prompted` (or `refused`)
//   decide        the checklist to a policy or a prompt, then a signed
//                 task-consent/decision (assertionMethod) back to the VTA
//   createEntry   hcp/entries/create, person-declared, under no grant; the
//                 VTA stores and answers the person's pairwise subject.id
//                 (urn:vti:hcp:subject:<hex>), cached and sent from then on
//   revoke        hcp/grants/revoke
//   telling       whether the agent was told: hcp/audit/read for the grant's
//                 revocation.notified event, hcp/disclosures/summary for
//                 "nothing to tell" and as the fallback (telling.ts)
//
// Every governance request is tokenless (question 56; VTI hcp.md §4.4): no
// `accessToken`; the request proof, made for `authentication` by the DID the
// person enrolled as their Management Client, is the authentication. The
// decision's proof is made for `assertionMethod` (VTI hcp.md §5.1).

import { rejectWith, respondWith, type ProofVerifier, type TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import { DataIntegrityProofVerifier, signTrustTask } from "@openvtc/trust-tasks-proof";
import { TspConsumer, packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";
import * as error from "@openvtc/trust-tasks/trust-task-error/0.6/payload";
import * as auditRead from "@openvtc/trust-tasks/hcp/audit/read/0.1/payload";
import * as summaryTask from "@openvtc/trust-tasks/hcp/disclosures/summary/0.1/payload";
import * as create from "@openvtc/trust-tasks/hcp/entries/create/0.1/payload";
import * as grantRequest from "@openvtc/trust-tasks/hcp/grants/request/0.1/payload";
import * as revoke from "@openvtc/trust-tasks/hcp/grants/revoke/0.1/payload";
import * as consentDecision from "@openvtc/trust-tasks/task-consent/decision/0.2/payload";
import * as consentRequest from "@openvtc/trust-tasks/task-consent/request/0.1/payload";
import {
  ResolvingProofVerifier,
  pairingNumber,
  readHcpConnectLink,
  randomId,
  systemClock,
  type AgentIdentity,
  type Carrier,
  type Clock,
  type NewId,
  type PeerKeys,
  type ResolveDid,
} from "@starter/hcp-agent-client";

import { readChecklist, renderChecklist, type Checklist, type Effect } from "./effects.js";
import type { ConsentAnswer, ConsentPolicy } from "./policy.js";
import { FINAL_STATES, tellingState, type AuditEvent, type ClientSummary, type TellingState } from "./telling.js";
import { schemaErrors, schemaValidator } from "./validate.js";

/** Governance requests and the VTA's replies and consent requests. */
export const PROOF_PURPOSE = "authentication";
/** The consent decision is an assertion by the person (VTI hcp.md §5.1; task-consent/decision 0.2). */
export const DECISION_PROOF_PURPOSE = "assertionMethod";
/** The content profile of a plain-text entry. */
export const GENERAL_CONTEXT_PROFILE = "https://hcp.example/spec/profiles/general-context/2.0";
/** `record.provenance.source` of an entry the person types into the stand-in (free text in the suite). */
export const ENTRY_SOURCE = "management-client";

const PIPELINE_CODES = new Set(["malformedRequest", "unsupportedType", "unsupportedVersion", "unsupportedExtension", "expired", "proofRequired", "proofInvalid", "wrongRecipient", "identityMismatch", "idConflict"]);

const REPLY_SCHEMAS: Record<string, object> = {
  [error.TYPE_URI]: error.PAYLOAD_SCHEMA,
  [revoke.RESPONSE_TYPE_URI]: revoke.RESPONSE_PAYLOAD_SCHEMA,
  [auditRead.RESPONSE_TYPE_URI]: auditRead.RESPONSE_PAYLOAD_SCHEMA,
  [summaryTask.RESPONSE_TYPE_URI]: summaryTask.RESPONSE_PAYLOAD_SCHEMA,
  [create.RESPONSE_TYPE_URI]: create.RESPONSE_PAYLOAD_SCHEMA,
  [consentDecision.RESPONSE_TYPE_URI]: consentDecision.RESPONSE_PAYLOAD_SCHEMA,
};

/**
 * What the person scanned from the agent's QR, read from the HCP connect link
 * (`readHcpConnectLink`: `_from` is the VID, `threadId` is `urn:uuid:<_id>`), and the number they typed.
 */
export interface Scan {
  vid: string;
  threadId: string;
  /** The four-digit number the person typed; checked against the thread and VID when given. */
  number?: string;
}

/** A consent request accepted and waiting for the person. */
export interface PendingConsent {
  /** The held `hcp/grants/request`'s thread: the consent request's `parentThreadId`, equal to the scanned `threadId`. */
  threadId: string;
  clientVid: string;
  checklist: Checklist;
  text: string;
  expiresAt: string;
  /** The signed consent request, as received. */
  request: TrustTaskDocument<consentRequest.Payload>;
}

export type DecideOutcome =
  | { kind: "approved"; threadId: string; status: string }
  | { kind: "declined"; threadId: string; status: string }
  | { kind: "refused"; threadId: string; code: string; message: string };

export type GovernanceRefusal = { kind: "refused"; code: string; message: string };

export interface StandinObserver {
  sent?(doc: TrustTaskDocument<unknown>): void;
  received?(doc: TrustTaskDocument<unknown>): void;
}

export interface StandinOptions {
  /** The DID the person enrolled as their Management Client (the VTA's admin DID), with its TSP keys. */
  identity: AgentIdentity;
  /** The person's VTA. */
  provider: PeerKeys;
  /** Carries a sealed request to the VTA and returns the sealed reply. */
  carrier: Carrier;
  /** Decides each consent request. */
  policy: ConsentPolicy;
  clock?: Clock;
  newId?: NewId;
  resolveDid?: ResolveDid;
  proofVerifier?: ProofVerifier;
  observer?: StandinObserver;
  /**
   * The person's `subject.id` a create on this VTA answered before (e.g. kept by the caller from an earlier run's
   * `subjectId`). Without one, the first create sends a placeholder and learns it from the answer.
   */
  subjectId?: string;
}

/** The whole `Entry` a tokenless create answers (HCP 4.2, 5.2.3; VTI demo contract item 9), as far as it is read. */
export interface CreatedEntry {
  id: string;
  /** The canonical `subject.id` the VTA stored, when the answer names one. */
  subjectId?: string;
  version?: number;
}

/** The `Entry` in a create answer, or undefined when it is not one (absent, or a `Disclosure`: a `ref` and no `id`). */
export function readCreatedEntry(entry: unknown): CreatedEntry | undefined {
  const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
  const isId = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  if (!isObject(entry) || !isId(entry.id)) return undefined;
  const subjectId = isObject(entry.subject) && isId(entry.subject.id) ? entry.subject.id : undefined;
  const version = isObject(entry.record) && typeof entry.record.version === "number" ? entry.record.version : undefined;
  return { id: entry.id, ...(subjectId !== undefined ? { subjectId } : {}), ...(version !== undefined ? { version } : {}) };
}

export class HcpManagementStandin {
  readonly vid: string;
  private readonly identity: AgentIdentity;
  private readonly provider: PeerKeys;
  private readonly carrier: Carrier;
  private readonly policy: ConsentPolicy;
  private readonly clock: Clock;
  private readonly newId: NewId;
  private readonly verifier: ProofVerifier;
  private readonly observer: StandinObserver;
  private readonly consumer: TspConsumer;
  private readonly scans = new Map<string, Scan>();
  private readonly pendingByThread = new Map<string, PendingConsent>();
  private subject: string | undefined;

  constructor(options: StandinOptions) {
    this.identity = options.identity;
    this.vid = options.identity.vid;
    this.provider = options.provider;
    this.carrier = options.carrier;
    this.policy = options.policy;
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomId;
    this.subject = options.subjectId;
    const now = () => this.clock.now();
    this.verifier =
      options.proofVerifier ??
      (options.resolveDid !== undefined ? new ResolvingProofVerifier({ resolveDid: options.resolveDid, now }) : new DataIntegrityProofVerifier({ now }));
    this.observer = options.observer ?? {};
    this.consumer = new TspConsumer({
      recipientVid: this.vid,
      decryptionKey: this.identity.decryptionKey,
      signingKey: this.identity.signingKey,
      allowedSenders: new Set([this.provider.vid]),
      resolveSender: () => ({ encryptionKey: this.provider.encryptionKey, signingKey: this.provider.signingKey }),
      proofVerifier: this.verifier,
      payloadValidator: schemaValidator,
      now,
      newErrorId: () => this.newId(),
    });
  }

  // ── Consent ────────────────────────────────────────────────────────────────

  /**
   * The person scanned the agent's QR (and typed its number). As Keyring does,
   * the QR text is read as the HCP connect link
   * (`https://link.trustoverip.org/t#_from=<did:key>&_id=<uuid>&_type=/vti/flow/hcp-connect/0.1`);
   * anything else throws. A `Scan` already read from a link is taken as it is.
   * Only a consent request whose `parentThreadId` is the link's `threadId` and
   * whose client is its VID is shown. A typed number that does not match is
   * refused here. Returns what was read.
   */
  scanned(qr: string | Scan, number?: string): Scan {
    let scan: Scan;
    if (typeof qr === "string") {
      const link = readHcpConnectLink(qr);
      if (link === undefined) throw new Error("not an HCP connect link");
      scan = { vid: link.clientVid, threadId: link.threadId, ...(number !== undefined ? { number } : {}) };
    } else {
      scan = { vid: qr.vid, threadId: qr.threadId, ...((number ?? qr.number) !== undefined ? { number: number ?? qr.number } : {}) };
    }
    if (scan.number !== undefined && scan.number !== pairingNumber(scan.threadId, scan.vid)) {
      throw new Error("the number does not match the code that was scanned");
    }
    this.scans.set(scan.threadId, scan);
    return scan;
  }

  /**
   * One sealed message from the VTA: a `task-consent/request`. Runs the SPEC
   * §7.2 pipeline (sender, freshness, replay, proof, schema), then the
   * consent checks: an `authentication` proof by the VTA, addressed to this
   * DID, not expired, for an `hcp/grants/request`, its `parentThreadId` a
   * thread the person scanned and its `hcpClient` that thread's VID. No
   * grantId is expected or read: the VTA assigns it only when it issues the
   * grant. Returns the sealed `prompted` or `refused` response.
   */
  async receive(wire: Uint8Array): Promise<Uint8Array | undefined> {
    const unpacked = await unpackTrustTask(wire, {
      recipientVid: this.vid,
      keys: { receiverDecryptionKey: this.identity.decryptionKey, senderSigningKey: this.provider.signingKey },
    });
    if (unpacked.document.type.split("#")[0] !== consentRequest.TYPE_URI) throw new Error(`no handler for ${unpacked.document.type}`);
    const received = await this.consumer.consume(unpacked, consentRequest.SPEC, (doc) => this.onConsentRequest(doc as TrustTaskDocument<consentRequest.Payload>));
    if (received.reply === undefined) return undefined;
    return this.consumer.packReply(received);
  }

  private onConsentRequest(doc: TrustTaskDocument<consentRequest.Payload>): TrustTaskDocument<unknown> {
    const answer = (status: "prompted" | "refused", reason?: string) =>
      this.sign(respondWith(doc, this.newId(), reason === undefined ? { status } : { status, reason }, () => this.clock.issue()), PROOF_PURPOSE) as TrustTaskDocument<unknown>;
    if (doc.issuer !== this.provider.vid || proofPurposeOf(doc) !== PROOF_PURPOSE) {
      return this.sign(rejectWith(doc, this.newId(), { code: "permissionDenied", message: "The request is not authorized.", retryable: false }, () => this.clock.issue()) as TrustTaskDocument<unknown>, PROOF_PURPOSE);
    }
    const p = doc.payload;
    if (Date.parse(p.expiresAt) <= this.clock.now()) return answer("refused", "The request has expired.");
    if (p.taskType.split("#")[0] !== grantRequest.TYPE_URI) return answer("refused", "This app approves only HCP grant requests.");
    const parent = (doc as { parentThreadId?: unknown }).parentThreadId;
    const scan = typeof parent === "string" ? this.scans.get(parent) : undefined;
    if (scan === undefined) return answer("refused", "No scanned request matches this one.");
    const checklist = readChecklist((p.effects ?? []) as Effect[]);
    if (checklist.client === undefined || checklist.client.clientId !== scan.vid) return answer("refused", "The agent is not the one that was scanned.");
    if (p.requester !== undefined && p.requester !== scan.vid) return answer("refused", "The agent is not the one that was scanned.");
    this.pendingByThread.set(scan.threadId, {
      threadId: scan.threadId,
      clientVid: scan.vid,
      checklist,
      text: renderChecklist(checklist),
      expiresAt: p.expiresAt,
      request: doc,
    });
    return answer("prompted");
  }

  /** Consent requests waiting for the person. */
  pending(): PendingConsent[] {
    return [...this.pendingByThread.values()];
  }

  /**
   * Show the pending request on `threadId` to the policy and send the
   * decision. A `choose: true` purpose needs nothing more: it names the
   * purpose approving allows (VTI A3), and the decision carries no purpose.
   */
  async decide(threadId: string): Promise<DecideOutcome> {
    const pending = this.pendingByThread.get(threadId);
    if (pending === undefined) throw new Error(`no consent request is pending on thread ${threadId}`);
    const answer: ConsentAnswer = await this.policy({
      checklist: pending.checklist,
      text: pending.text,
      threadId,
      clientVid: pending.clientVid,
      expiresAt: pending.expiresAt,
    });
    const p = pending.request.payload;
    const payload: consentDecision.Payload = { challenge: p.challenge, payloadDigest: p.payloadDigest, decision: answer.decision } as consentDecision.Payload;
    if (answer.decision === "deny" && answer.reason !== undefined) (payload as { reason?: string }).reason = answer.reason;
    const reply = await this.exchange(this.build(`${consentDecision.TYPE_URI}#request`, payload, DECISION_PROOF_PURPOSE));
    this.pendingByThread.delete(threadId);
    if (reply.type !== consentDecision.RESPONSE_TYPE_URI) return { kind: "refused", threadId, ...refusalOf(reply) };
    const status = (reply.payload as { status: string }).status;
    if (answer.decision === "deny") return { kind: "declined", threadId, status };
    return { kind: "approved", threadId, status };
  }

  // ── Governance ─────────────────────────────────────────────────────────────

  /** Revoke a grant (`hcp/grants/revoke`). `revokedAt` is the response's `issuedAt`, until the audit log gives the VTA's own instant. */
  async revoke(grantId: string): Promise<{ kind: "revoked"; grantId: string; revokedAt: string } | GovernanceRefusal> {
    const reply = await this.exchange(this.build(`${revoke.TYPE_URI}#request`, { grantId } as revoke.Payload));
    if (reply.type !== revoke.RESPONSE_TYPE_URI) return { kind: "refused", ...refusalOf(reply) };
    return { kind: "revoked", grantId, revokedAt: reply.issuedAt ?? this.clock.issue() };
  }

  /** Every audit event matching `filter`, following `nextCursor` (at most `maxPages`). */
  async audit(filter: Omit<auditRead.Payload, "accessToken" | "cursor"> = {}, maxPages = 20): Promise<{ kind: "events"; events: AuditEvent[] } | GovernanceRefusal> {
    const events: AuditEvent[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const payload = { ...filter, ...(cursor === undefined ? {} : { cursor }) } as auditRead.Payload;
      const reply = await this.exchange(this.build(`${auditRead.TYPE_URI}#request`, payload));
      if (reply.type !== auditRead.RESPONSE_TYPE_URI) return { kind: "refused", ...refusalOf(reply) };
      const r = reply.payload as { events: AuditEvent[]; nextCursor?: string };
      events.push(...r.events);
      if (r.nextCursor === undefined) return { kind: "events", events };
      cursor = r.nextCursor;
    }
    throw new Error(`the audit log had more than ${maxPages} pages`);
  }

  /** The disclosures summary (`hcp/disclosures/summary`), one page. */
  async summary(filter: Omit<summaryTask.Payload, "accessToken"> = {}): Promise<{ kind: "summary"; clients: ClientSummary[] } | GovernanceRefusal> {
    const reply = await this.exchange(this.build(`${summaryTask.TYPE_URI}#request`, filter as summaryTask.Payload));
    if (reply.type !== summaryTask.RESPONSE_TYPE_URI) return { kind: "refused", ...refusalOf(reply) };
    return { kind: "summary", clients: (reply.payload as { clients: ClientSummary[] }).clients };
  }

  /**
   * One read of "Telling…" for a revoked grant: the audit log for the grant's
   * `revocation.notified` event (and what was disclosed under it), then, when
   * that has no answer yet, the summary. See telling.ts for the rule.
   */
  async telling(input: { grantId: string; client: string; revokedAt: string; approvedAt?: string; grantExpiresAt?: string }): Promise<TellingState> {
    const filter: Record<string, string> = { client: input.client };
    if (input.approvedAt !== undefined) filter.from = input.approvedAt;
    let audit: { ok: true; events: AuditEvent[] } | { ok: false; reason: string };
    try {
      const read = await this.audit(filter);
      audit = read.kind === "events" ? { ok: true, events: read.events } : { ok: false, reason: read.code };
    } catch (e) {
      audit = { ok: false, reason: (e as Error).message };
    }
    const base = { grantId: input.grantId, client: input.client, localRevokedAt: input.revokedAt, now: this.clock.now(), audit };
    const withExpiry = input.grantExpiresAt === undefined ? base : { ...base, grantExpiresAt: input.grantExpiresAt };
    const first = tellingState(withExpiry);
    if (FINAL_STATES.has(first.state) && first.source !== "bound") return first;
    let summary: { ok: true; clients: ClientSummary[] } | { ok: false; reason: string };
    try {
      const read = await this.summary({ client: input.client });
      summary = read.kind === "summary" ? { ok: true, clients: read.clients } : { ok: false, reason: read.code };
    } catch (e) {
      summary = { ok: false, reason: (e as Error).message };
    }
    return tellingState({ ...withExpiry, summary });
  }

  /**
   * Poll `telling` until a final state, `intervalSeconds` apart (default 5),
   * for at most `maxPolls` reads. Calls `onState` on each change.
   */
  async watchTelling(
    input: Parameters<HcpManagementStandin["telling"]>[0],
    options: { intervalSeconds?: number; maxPolls?: number; onState?(s: TellingState): void; beforePoll?(poll: number): void | Promise<void> } = {},
  ): Promise<TellingState> {
    let last: TellingState | undefined;
    const maxPolls = options.maxPolls ?? 24;
    for (let poll = 0; poll < maxPolls; poll++) {
      await options.beforePoll?.(poll);
      const s = await this.telling(input);
      if (last?.state !== s.state) options.onState?.(s);
      last = s;
      if (FINAL_STATES.has(s.state)) return s;
      await this.clock.sleep(options.intervalSeconds ?? 5);
    }
    return last!;
  }

  /**
   * The person's `subject.id` as the VTA last answered it to this Management Client: its pairwise id
   * (`pairwise_subject_id(<this VID>)`), which a client cannot compute. Undefined until a create answers one.
   */
  get subjectId(): string | undefined {
    return this.subject;
  }

  /**
   * Add an entry for the person (`hcp/entries/create`): person-declared, under
   * no grant, written by the Management Client for the person who enrolled it.
   *
   * The `subject.id` is the VTA's, not this DID: since VTI #2905 (main 1cb1ab7f0a) the VTA ignores the one a
   * tokenless create carries, stores the person's own pairwise id for this Management Client
   * (`urn:vti:hcp:subject:<hex>`) and answers it in the whole `Entry` (VTI demo contract item 9). So the first
   * create sends a fresh `urn:uuid:` placeholder, the stand-in caches the `subject.id` that create's `Entry` answers,
   * and every later create sends the cached one (the answer still wins over a cached one).
   */
  async createEntry(entry: { text: string; categories: string[]; language?: string }): Promise<{ kind: "created"; entry: unknown; created?: CreatedEntry } | GovernanceRefusal> {
    const payload = {
      schema: "https://hcp.example/spec/entry/2.0",
      subject: { id: this.subject ?? randomId() },
      content: { profile: GENERAL_CONTEXT_PROFILE, value: entry.text, language: entry.language ?? "en" },
      classification: { categories: entry.categories },
      assertion: { declarationType: "person-declared" },
      record: { provenance: { source: ENTRY_SOURCE } },
    } as unknown as create.Payload;
    const reply = await this.exchange(this.build(`${create.TYPE_URI}#request`, payload));
    if (reply.type !== create.RESPONSE_TYPE_URI) return { kind: "refused", ...refusalOf(reply) };
    const answered = (reply.payload as { entry: unknown }).entry;
    const created = readCreatedEntry(answered);
    if (created?.subjectId !== undefined) this.subject = created.subjectId;
    return created ? { kind: "created", entry: answered, created } : { kind: "created", entry: answered };
  }

  // ── Documents ──────────────────────────────────────────────────────────────

  /**
   * Every request is from this DID (the enrolled Management Client) and carries no `accessToken`: governance and a
   * create are tokenless, the request proof being the authentication (VTI demo contract item 3, question 56). A token a
   * caller slipped into a filter is dropped, never sent.
   */
  private build<P>(type: string, payload: P, purpose: string = PROOF_PURPOSE): TrustTaskDocument<P> {
    const id = this.newId();
    const { accessToken: _never, ...tokenless } = payload as Record<string, unknown>;
    const doc: TrustTaskDocument<P> = { id, type, issuer: this.vid, recipient: this.provider.vid, issuedAt: this.clock.issue(), threadId: id, payload: tokenless as P };
    return this.sign(doc, purpose);
  }

  private sign<P>(doc: TrustTaskDocument<P>, purpose: string): TrustTaskDocument<P> {
    return signTrustTask(doc, this.identity.signer, { proofPurpose: purpose, created: new Date(Date.parse(doc.issuedAt!)) });
  }

  private async exchange(doc: TrustTaskDocument<unknown>): Promise<TrustTaskDocument<any>> {
    this.observer.sent?.(doc);
    const wire = await packTrustTask(doc as unknown as Record<string, unknown>, {
      senderVid: this.vid,
      receiverVid: this.provider.vid,
      keys: { senderSigningKey: this.identity.signingKey, receiverEncryptionKey: this.provider.encryptionKey },
    });
    const replyWire = await this.carrier(wire, { id: doc.id, threadId: doc.threadId ?? doc.id });
    const opened = await unpackTrustTask(replyWire, {
      recipientVid: this.vid,
      keys: { receiverDecryptionKey: this.identity.decryptionKey, senderSigningKey: this.provider.signingKey },
    });
    const reply = opened.document as unknown as TrustTaskDocument<any>;
    await this.checkReply(reply, doc.threadId ?? doc.id);
    this.observer.received?.(reply);
    return reply;
  }

  /** From the VTA, on the thread, signed for `authentication` unless a pipeline refusal, valid against its schema. */
  async checkReply(reply: TrustTaskDocument<any>, threadId: string): Promise<void> {
    if (reply.issuer !== this.provider.vid) throw new Error(`reply issuer ${reply.issuer} is not the VTA`);
    if (reply.threadId !== threadId) throw new Error(`reply threadId ${reply.threadId} is not ${threadId}`);
    const libraryError = reply.type === error.TYPE_URI && PIPELINE_CODES.has(reply.payload?.code);
    if (reply.proof === undefined) {
      if (!libraryError) throw new Error(`reply ${reply.type} carries no proof`);
    } else {
      if (proofPurposeOf(reply) !== PROOF_PURPOSE) throw new Error(`reply proof purpose is not ${PROOF_PURPOSE}`);
      if (!(await this.verifier.verify(reply))) throw new Error("reply proof does not verify");
    }
    const schema = REPLY_SCHEMAS[reply.type];
    if (schema === undefined) throw new Error(`unexpected reply type ${reply.type}`);
    const errors = schemaErrors(schema, reply.payload);
    if (errors.length > 0) throw new Error(`reply ${reply.type} fails its schema: ${errors.join("; ")}`);
  }
}

function refusalOf(reply: TrustTaskDocument<any>): { code: string; message: string } {
  if (reply.type !== error.TYPE_URI) throw new Error(`unexpected reply ${reply.type}`);
  return { code: reply.payload.code, message: reply.payload.message ?? "" };
}

export function proofPurposeOf(doc: TrustTaskDocument<unknown>): string | undefined {
  const proof = doc.proof as { proofPurpose?: string } | { proofPurpose?: string }[] | undefined;
  return Array.isArray(proof) ? proof[0]?.proofPurpose : proof?.proofPurpose;
}
