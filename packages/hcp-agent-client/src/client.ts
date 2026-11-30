// The HCP agent client: the Context Client's side of hcp/* over TSP.
//
//   requestGrant  hcp/grants/request, held with trust-task-next-step while the
//                 person decides, resubmitted on the same thread (HCP 6.1.6)
//   resubmit      one resubmission on a thread: after approval, a new token
//                 under the same grant (earlier tokens stay valid)
//   query         hcp/entries/query under the grant's token (HCP 5.2.1, 7)
//   receive       hcp/grants/revoked pushed by the provider: deduplicate on
//                 noticeId, purge, acknowledge (HCP 6.2.3, 9.9); and
//                 task-consent/granted, the provider's fire-and-forget
//                 "approved, re-submit now" doorbell: no reply, advisory only
//
// Every document the client issues is signed with `proofPurpose:
// authentication` and sealed as a Direct TSP 1.0 message. Every reply is
// checked before use: from the provider, on the thread, signed (unless the
// library pipeline built it), with an authentication proof that verifies, and
// valid against its schema.
//
// The access token stays inside this module and the wallet. Nothing this class
// returns carries it (HCP 10.5); see tools.ts for the model-facing layer.

import { rejectWith, respondWith, type ProofVerifier, type TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import { DataIntegrityProofVerifier, DEFAULT_CLOCK_SKEW_MS, signTrustTask } from "@openvtc/trust-tasks-proof";
import { TspConsumer, packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad } from "@scure/base";
import * as discovery from "@openvtc/trust-tasks/trust-task-discovery/0.4/payload";
import * as error from "@openvtc/trust-tasks/trust-task-error/0.6/payload";
import * as nextStep from "@openvtc/trust-tasks/trust-task-next-step/0.1/payload";
import * as consentGranted from "@openvtc/trust-tasks/task-consent/granted/0.1/payload";

import { iso, randomId, systemClock, type Clock, type NewId } from "./clock.js";
import { pairingFor, type AgentIdentity, type Pairing, type PeerKeys } from "./identity.js";
import type { ResolveDid } from "./provider.js";
import type { Carrier } from "./transport.js";
import { HcpEntriesQuery_v0_1 as query, HcpGrantsRequest_v0_1 as grantRequest, HcpGrantsRevoked_v0_1 as revoked } from "./trust-tasks/index.js";
import { payloadErrors, retryAfterOf, schemaValidator, validateReply } from "./validate.js";
import { ResolvingProofVerifier } from "./verifier.js";
import { Wallet, type Copy, type GrantObject, type GrantView } from "./wallet.js";

export type GrantAsk = grantRequest.Payload;

/** The proof purpose every hcp/* proof carries, both ways (VTI design, question 53). */
export const PROOF_PURPOSE = "authentication";

/** The longest a disclosed copy may be used, from the response that disclosed it (V0 `maxUseSeconds`). */
export const MAX_USE_SECONDS = 3600;

/** How long a processed `noticeId` is remembered (hcp/grants/revoked "Deduplication": at least 25 hours). */
export const NOTICE_RETENTION_SECONDS = 25 * 3600;

/** How many `task-consent/granted` digests the client remembers, to report each approval once (the oldest go first). */
export const MAX_SEEN_CONSENT_GRANTS = 1000;

/** How many reply ids the client remembers to refuse a replayed reply (the oldest are dropped first). */
export const MAX_SEEN_REPLIES = 10_000;

/** The codes the receiving end's SPEC §7.2 pipeline raises before any handler runs; the library sends them unsigned. */
export const PIPELINE_CODES: ReadonlySet<string> = new Set([
  "malformedRequest",
  "unsupportedType",
  "unsupportedVersion",
  "unsupportedExtension",
  "expired",
  "proofRequired",
  "proofInvalid",
  "wrongRecipient",
  "identityMismatch",
  "idConflict",
]);

/** Where a grant request stands. */
export type GrantOutcome =
  | { kind: "granted"; threadId: string; grantId: string; grant: GrantObject; tokenExpiresAt: string; tokenCount: number }
  | { kind: "held"; threadId: string; retryAfter: number }
  /** The provider's refusal, or {@link GRANT_REVOKED} when the grant had already been revoked by a notice. */
  | { kind: "refused"; threadId: string; code: string; message: string };

/**
 * The client's own refusal code for a grant response that arrives after a revocation notice for the same grant: the
 * token is dropped, never stored (HCP 6.2.2).
 */
export const GRANT_REVOKED = "grantRevoked";

/** A disclosed entry as the client returns it: no token, provider order kept. */
export interface DisclosedEntry {
  ref: string;
  text?: string;
  categories: string[];
  /** The provider's `useUntil`, capped at min(response + 1 h, grant `expiresAt`). */
  useUntil: string;
}

export type QueryOutcome =
  | {
      kind: "entries";
      grantId: string;
      purpose: string;
      retrievalId: string;
      /** In the provider's relevance order; never filtered, reordered or padded by the client. */
      entries: DisclosedEntry[];
      categoriesSearched: string[];
      minimization: unknown;
      /** For the host to apply in code, never to place in a model's context (HCP 6.4, 10.5). */
      directives: unknown[];
    }
  | { kind: "refused"; grantId: string; code: string; message: string; grantForgotten: boolean }
  | { kind: "no-grant"; grantId: string };

/** How the provider answered {@link HcpAgentClient.confirmRevoked}. */
export type RevokedProbe =
  | { kind: "refused"; grantId: string; code: string; message: string }
  /** The provider answered with entries: a fault on its side. They were dropped unread. */
  | { kind: "accepted"; grantId: string }
  /** No notice revoked this grant, or its one probe was already made. Nothing was sent. */
  | { kind: "unavailable"; grantId: string };

/** How many revoked grants keep a token for {@link HcpAgentClient.confirmRevoked} (the oldest go first). */
export const MAX_REVOKED_PROBES = 100;

export interface QueryInput {
  query: string;
  purpose: string;
  categories?: string[];
  maxEntries?: number;
}

/**
 * A notice the client has processed, kept as its record of why it stopped. The client keeps it for 25 hours, for
 * de-duplication only; a host that must account for the revocation for longer keeps the signed `notice` itself (it
 * is handed to `onRevoked`).
 */
export interface ProcessedNotice {
  noticeId: string;
  grantId: string;
  revokedAt: string;
  processedAt: number;
  /** The signed notice, as received. */
  notice: TrustTaskDocument<revoked.Payload>;
}

/**
 * A `task-consent/granted` notice the client accepted: the provider says a held request of this agent's was approved,
 * so a resubmission will now succeed. ADVISORY ONLY (task-consent/granted 0.1 consumer rule 1): it is unsigned, it
 * authorizes nothing, and the client acts on nothing in it. The grant arrives only through a resubmission's response.
 *
 * The provider threads it on its own consent correlator and carries its salted wire digest, neither of which the
 * client holds for an HCP grant request, so it cannot be matched to one thread: `heldThreads` lists the threads
 * `requestGrant` is still waiting on when it arrives.
 */
export interface ConsentGrantedNotice {
  /** The approved task's Type URI (for an HCP grant, `…/hcp/grants/request/0.1`). */
  taskType: string;
  /** The provider's salted wire digest of the approved task. */
  payloadDigest: string;
  /** The notice's `threadId`: the provider's consent correlator, not the grant request's thread. */
  threadId?: string;
  /** The notice's `issuedAt`, as sent. */
  issuedAt?: string;
  /** When the client accepted it (ms, the client's clock). */
  receivedAt: number;
  /** The threads `requestGrant` is still holding on, oldest first. */
  heldThreads: string[];
}

/**
 * Hooks for code that watches the traffic (logs, a transcript). Each sees a copy of the document with every
 * `accessToken` replaced by its `accessTokenDigest` (hcp/entries/query "Retained copies"), so a log never holds a
 * token; that copy's proof no longer verifies. Never feed them to a model.
 */
export interface Observer {
  /** A request the client is about to seal and send. */
  sent?(doc: TrustTaskDocument<unknown>): void;
  /** A reply to one of the client's requests, after it passed every check. */
  received?(doc: TrustTaskDocument<unknown>): void;
  /**
   * UNTRUSTED: a message the provider's TSP key sealed, as opened, BEFORE any check of the document (issuer,
   * freshness, replay, proof, schema). For logs only; never act on it. `onRevoked` is the checked event.
   */
  notice?(doc: TrustTaskDocument<unknown>): void;
}

/** A token's digest as a kept copy records it: the SHA-256 multihash of its UTF-8 bytes, base64url multibase (`u`). */
export function accessTokenDigest(token: string): string {
  return `u${base64urlnopad.encode(new Uint8Array([0x12, 0x20, ...sha256(new TextEncoder().encode(token))]))}`;
}

/** A copy of `value` with every string `accessToken` member replaced by `accessTokenDigest`. */
export function redactTokens<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redactTokens) as T;
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "accessToken" && typeof v === "string") out.accessTokenDigest = accessTokenDigest(v);
    else out[k] = redactTokens(v);
  }
  return out as T;
}

export interface HcpAgentClientOptions {
  identity: AgentIdentity;
  /** The provider (the person's VTA): its VID and TSP public keys. */
  provider: PeerKeys;
  /** Carries a sealed request to the provider and returns the sealed reply. */
  carrier: Carrier;
  clock?: Clock;
  newId?: NewId;
  /**
   * Resolves the provider's DID when it is not a did:key (a did:webvh VTA, say), so its proofs verify. Used by the
   * default verifier; see {@link ResolvingProofVerifier} and `didWebvhResolver`.
   */
  resolveDid?: ResolveDid;
  /**
   * Verifies proofs on replies and notices. Defaults to {@link ResolvingProofVerifier} over `resolveDid` when one is
   * given, else to the did:key Data Integrity verifier.
   */
  proofVerifier?: ProofVerifier;
  /** Stop waiting on a held request after this many seconds (default 600). A `retryAfter` past it is not waited out. */
  maxHoldSeconds?: number;
  /** Allowance on a reply's `issuedAt` against the request's and the client's clock (default 60 000 ms). */
  clockSkewMs?: number;
  observer?: Observer;
  /** Called once a notice has been processed (not on a duplicate). */
  onRevoked?(notice: ProcessedNotice): void;
  /**
   * Called once per approval the provider announces with `task-consent/granted` (a repeat of the same digest is not
   * reported again). Advisory: `requestGrant` keeps resubmitting on its own schedule either way. A throw here is
   * caught and ignored, since the notice has no reply to carry it.
   */
  onConsentGranted?(notice: ConsentGrantedNotice): void;
}

export interface RequestGrantOptions {
  /**
   * Called with the pairing before the first document is sent, to show the QR (the HCP
   * connect link) and the number. Asking for a pairing needs an Ed25519 `did:key` agent.
   */
  onPairing?(pairing: Pairing): void | Promise<void>;
  /** Called on each hold, before the client waits and resubmits. */
  onHeld?(held: { threadId: string; attempt: number; retryAfter: number }): void | Promise<void>;
  maxHoldSeconds?: number;
}

interface Thread {
  ask: GrantAsk;
}

export class HcpAgentClient {
  readonly vid: string;
  private readonly identity: AgentIdentity;
  private readonly provider: PeerKeys;
  private readonly carrier: Carrier;
  private readonly clock: Clock;
  private readonly newId: NewId;
  private readonly verifier: ProofVerifier;
  private readonly maxHoldSeconds: number;
  private readonly observer: Observer;
  private readonly onRevoked?: (notice: ProcessedNotice) => void;
  private readonly onConsentGranted?: (notice: ConsentGrantedNotice) => void;
  /** Threads `requestGrant` is waiting on (insertion order = oldest first). */
  private readonly holding = new Set<string>();
  /** `task-consent/granted` digests already reported, so a redelivery is not reported twice. */
  private readonly seenConsentGrants = new Set<string>();
  private readonly wallet = new Wallet();
  private readonly threads = new Map<string, Thread>();
  private readonly notices = new Map<string, ProcessedNotice>();
  /** Every grant a notice revoked: a late reply under one is dropped. Grant ids only, kept for the client's life. */
  private readonly revokedGrants = new Set<string>();
  /** The last token of each grant a notice revoked, for one {@link HcpAgentClient.confirmRevoked} probe; bounded. */
  private readonly revokedTokens = new Map<string, string>();
  /** Reply ids already accepted, with their `issuedAt` (ms): a replayed reply is refused. */
  private readonly seenReplies = new Map<string, number>();
  private readonly clockSkewMs: number;
  private readonly consumer: TspConsumer;

  constructor(options: HcpAgentClientOptions) {
    this.identity = options.identity;
    this.vid = options.identity.vid;
    this.provider = options.provider;
    this.carrier = options.carrier;
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomId;
    const now = () => this.clock.now();
    this.verifier =
      options.proofVerifier ??
      (options.resolveDid !== undefined
        ? new ResolvingProofVerifier({ resolveDid: options.resolveDid, now })
        : new DataIntegrityProofVerifier({ now }));
    this.maxHoldSeconds = options.maxHoldSeconds ?? 600;
    this.clockSkewMs = options.clockSkewMs ?? DEFAULT_CLOCK_SKEW_MS;
    this.observer = options.observer ?? {};
    this.onRevoked = options.onRevoked;
    this.onConsentGranted = options.onConsentGranted;
    this.consumer = new TspConsumer({
      recipientVid: this.vid,
      decryptionKey: this.identity.decryptionKey,
      signingKey: this.identity.signingKey,
      allowedSenders: new Set([this.provider.vid]),
      resolveSender: () => ({ encryptionKey: this.provider.encryptionKey, signingKey: this.provider.signingKey }),
      proofVerifier: this.verifier,
      payloadValidator: schemaValidator,
      now: () => this.clock.now(),
      newErrorId: () => this.newId(),
    });
  }

  // ── Discovery ──────────────────────────────────────────────────────────────

  /** The provider's `hcp/*` Type URIs (trust-task-discovery 0.4). */
  async discover(): Promise<string[]> {
    const reply = await this.exchange(this.build(discovery.TYPE_URI, { patterns: ["hcp/*"] }));
    if (reply.type !== discovery.RESPONSE_TYPE_URI) throw new Error(`discovery answered ${reply.type}`);
    return (reply.payload as discovery.Response).supportedTypes as string[];
  }

  // ── Grants (B2) ────────────────────────────────────────────────────────────

  /**
   * Ask for a grant and wait through the hold: each next step is followed, no
   * sooner than its `retryAfter`, by a resubmission (a new document, fresh
   * `id`, same `threadId` and payload). Ends with the grant, a refusal, or
   * `held` once `maxHoldSeconds` has passed. A `retryAfter` that reaches past
   * `maxHoldSeconds` is waited only until then, and `held` is returned.
   */
  async requestGrant(ask: GrantAsk, options: RequestGrantOptions = {}): Promise<GrantOutcome> {
    const threadId = this.newId();
    this.threads.set(threadId, { ask });
    this.holding.add(threadId);
    try {
      return await this.holdThrough(threadId, ask, options);
    } finally {
      this.holding.delete(threadId);
    }
  }

  private async holdThrough(threadId: string, ask: GrantAsk, options: RequestGrantOptions): Promise<GrantOutcome> {
    if (options.onPairing !== undefined) await options.onPairing(pairingFor(this.vid, threadId));
    const startedAt = this.clock.now();
    const limit = (options.maxHoldSeconds ?? this.maxHoldSeconds) * 1000;
    let outcome = await this.sendGrantRequest(threadId, ask, threadId);
    for (let attempt = 1; outcome.kind === "held"; attempt++) {
      const heldAt = this.clock.now();
      if (heldAt - startedAt >= limit) return outcome;
      await options.onHeld?.({ threadId, attempt, retryAfter: outcome.retryAfter });
      // Not sooner than retryAfter, counted from receipt of the next step, and never past the hold limit.
      const waitMs = Math.min(heldAt + outcome.retryAfter * 1000, startedAt + limit) - this.clock.now();
      if (waitMs > 0) await this.clock.sleep(waitMs / 1000);
      if (this.clock.now() - startedAt >= limit) return outcome;
      outcome = await this.sendGrantRequest(threadId, ask);
    }
    return outcome;
  }

  /**
   * Send one resubmission on `threadId`. After approval it returns the same
   * grant with a newly issued token, which the wallet adds; earlier tokens stay
   * valid until the grant ends. Use this, never a re-sent copy of an earlier
   * document, to recover a lost response: the client does not rely on a replay
   * record to return the earlier response.
   */
  async resubmit(threadId: string, ask?: GrantAsk): Promise<GrantOutcome> {
    const thread = this.threads.get(threadId);
    const payload = ask ?? thread?.ask;
    if (payload === undefined) throw new Error(`no grant request on thread ${threadId}`);
    return this.sendGrantRequest(threadId, payload);
  }

  private async sendGrantRequest(threadId: string, ask: GrantAsk, id?: string): Promise<GrantOutcome> {
    const reply = await this.exchange(this.build(`${grantRequest.TYPE_URI}#request`, ask, threadId, id));
    if (reply.type === nextStep.TYPE_URI) {
      const step = reply.payload as nextStep.Payload;
      const expected = step.expects.find((e) => e.typeUri === `${grantRequest.TYPE_URI}#request`);
      if (expected === undefined || step.continuation !== "resubmit") throw new Error("a next step this client cannot follow");
      return { kind: "held", threadId, retryAfter: retryAfterOf(expected.hint) };
    }
    if (reply.type === grantRequest.RESPONSE_TYPE_URI) {
      const { accessToken, tokenExpiresAt, grant } = reply.payload as grantRequest.Response;
      if (grant.client.id !== this.vid) throw new Error("the grant names another client");
      // A notice revoked this grant while the request was in flight: drop the response, never store the token.
      if (this.revokedGrants.has(grant.grantId)) {
        return { kind: "refused", threadId, code: GRANT_REVOKED, message: "The grant was revoked before its response arrived." };
      }
      this.wallet.addToken(threadId, grant, accessToken, tokenExpiresAt);
      const view = this.wallet.view(grant.grantId)!;
      return { kind: "granted", threadId, grantId: grant.grantId, grant, tokenExpiresAt, tokenCount: view.tokenCount };
    }
    const refusal = this.refusal(reply);
    return { kind: "refused", threadId, ...refusal };
  }

  // ── Query (B3) ─────────────────────────────────────────────────────────────

  /**
   * Query the person's context under `grantId`. Entries come back in the
   * provider's order, never filtered, reordered or padded here. Each copy's
   * `useUntil` is capped at min(the response + 1 hour, the grant's
   * `expiresAt`), the response time being the earlier of the provider's
   * `respondedAt` and the client's clock. On `hcp:invalidToken` the client
   * forgets the grant at once (hcp/grants/revoked "Independence"). A reply
   * that arrives after the grant was forgotten (a revocation notice came in
   * while the query was in flight) is dropped: `no-grant` (HCP 6.2.2).
   */
  async query(grantId: string, input: QueryInput): Promise<QueryOutcome> {
    const token = this.wallet.tokenFor(grantId);
    if (token === undefined) return { kind: "no-grant", grantId };
    const payload: query.Payload = { query: input.query, purpose: input.purpose, accessToken: token };
    if (input.categories !== undefined) payload.categories = input.categories as query.Payload["categories"];
    if (input.maxEntries !== undefined) payload.maxEntries = input.maxEntries;
    const reply = await this.exchange(this.build(`${query.TYPE_URI}#request`, payload));
    if (reply.type !== query.RESPONSE_TYPE_URI) {
      const refusal = this.refusal(reply);
      const grantForgotten = refusal.code === "hcp:invalidToken" && this.wallet.forget(grantId);
      return { kind: "refused", grantId, ...refusal, grantForgotten };
    }
    // Revoked (or forgotten) while the query was in flight: nothing disclosed under it may be used.
    const grant = this.wallet.view(grantId)?.grant;
    if (grant === undefined) return { kind: "no-grant", grantId };
    const r = reply.payload as query.Response;
    const now = this.clock.now();
    const responded = Date.parse(r.respondedAt);
    const base = Number.isNaN(responded) ? now : Math.min(responded, now);
    const cap = Math.min(base + MAX_USE_SECONDS * 1000, grant.expiresAt ? Date.parse(grant.expiresAt) : Infinity);
    const entries: DisclosedEntry[] = (r.entries as unknown[]).map((raw) => {
      const e = raw as { ref?: string; id?: string; content?: { value?: unknown }; classification?: { categories?: string[] }; useUntil?: string };
      const useUntil = e.useUntil === undefined ? cap : Math.min(Date.parse(e.useUntil), cap);
      const entry: DisclosedEntry = { ref: e.ref ?? e.id ?? "", categories: e.classification?.categories ?? [], useUntil: iso(Math.floor(useUntil / 1000) * 1000) };
      if (typeof e.content?.value === "string") entry.text = e.content.value;
      return entry;
    });
    const copies: Copy[] = entries.map((e) => ({ ...e, purpose: input.purpose, retrievalId: r.retrievalId }));
    const directives = ((r as { directives?: unknown[] }).directives ?? []) as unknown[];
    this.wallet.addCopies(grantId, copies, directives);
    return {
      kind: "entries",
      grantId,
      purpose: input.purpose,
      retrievalId: r.retrievalId,
      entries,
      categoriesSearched: (r.categoriesSearched ?? []) as string[],
      minimization: r.minimization,
      directives,
    };
  }

  // ── Revocation notices (B4) ────────────────────────────────────────────────

  /**
   * Receive one sealed TSP message from the provider.
   *
   * An `hcp/grants/revoked` notice runs the SPEC §7.2 pipeline (sender,
   * freshness, replay, proof, schema), then is deduplicated on `noticeId`: a
   * notice not seen before makes the client forget the grant; a later attempt
   * is only acknowledged. Returns the sealed acknowledgement to send back.
   *
   * A `task-consent/granted` notice has no response form (task-consent/granted
   * 0.1, "There is no `#response` form"), so nothing is returned for it; see
   * {@link HcpAgentClientOptions.onConsentGranted}. One that is not addressed
   * to this agent, names another issuer, or fails its schema throws (the
   * receive loop logs it as dropped), and nothing is sent back either way.
   */
  async receive(wire: Uint8Array): Promise<Uint8Array | undefined> {
    const unpacked = await unpackTrustTask(wire, {
      recipientVid: this.vid,
      keys: { receiverDecryptionKey: this.identity.decryptionKey, senderSigningKey: this.provider.signingKey },
    });
    const type = unpacked.document.type.split("#")[0];
    if (type === consentGranted.TYPE_URI && !unpacked.document.type.includes("#response")) {
      this.onGrantedNotice(unpacked.document as unknown as TrustTaskDocument<unknown>);
      return undefined;
    }
    if (type !== revoked.TYPE_URI) throw new Error(`no handler for ${unpacked.document.type}`);
    this.observer.notice?.(redactTokens(unpacked.document as unknown as TrustTaskDocument<unknown>));
    const received = await this.consumer.consume(unpacked, revoked.SPEC, (doc) => this.onNotice(doc as TrustTaskDocument<revoked.Payload>));
    if (received.reply === undefined) return undefined;
    return this.consumer.packReply(received);
  }

  /**
   * task-consent/granted 0.1, consumer rules: the TSP envelope already authenticates the provider as the sender
   * (rule 2); the document must also be addressed to this agent and, if it names an issuer, name the provider. Advisory
   * only (rule 1): nothing here changes a thread, the wallet or a hold. A repeat digest is dropped quietly (rule 3).
   */
  private onGrantedNotice(doc: TrustTaskDocument<unknown>): void {
    this.observer.notice?.(redactTokens(doc));
    if (doc.recipient !== this.vid) throw new Error("a task-consent/granted notice addressed to someone else");
    if (doc.issuer !== undefined && doc.issuer !== this.provider.vid) throw new Error("a task-consent/granted notice issued by someone other than the provider");
    const errors = payloadErrors(consentGranted.PAYLOAD_SCHEMA, doc.payload);
    if (errors.length > 0) throw new Error(`a task-consent/granted notice that fails its schema: ${errors.join("; ")}`);
    const payload = doc.payload as consentGranted.Payload;
    if (this.seenConsentGrants.has(payload.payloadDigest)) return;
    this.seenConsentGrants.add(payload.payloadDigest);
    if (this.seenConsentGrants.size > MAX_SEEN_CONSENT_GRANTS) this.seenConsentGrants.delete(this.seenConsentGrants.values().next().value!);
    const notice: ConsentGrantedNotice = {
      taskType: payload.taskType,
      payloadDigest: payload.payloadDigest,
      receivedAt: this.clock.now(),
      heldThreads: [...this.holding],
    };
    if (typeof doc.threadId === "string") notice.threadId = doc.threadId;
    if (typeof doc.issuedAt === "string") notice.issuedAt = doc.issuedAt;
    try {
      this.onConsentGranted?.(notice);
    } catch {
      // Advisory: a host's failure here must not turn into a dropped frame or a reply.
    }
  }

  private onNotice(doc: TrustTaskDocument<revoked.Payload>): TrustTaskDocument<unknown> {
    const now = this.clock.now();
    // hcp/grants/revoked "Errors": a missing or wrong proof is proofInvalid; a notice from anyone else is permissionDenied.
    if (doc.proof === undefined || proofPurposeOf(doc) !== PROOF_PURPOSE) {
      return rejectWith(doc, this.newId(), { code: "proofInvalid", message: "The proof is missing or is not an authentication proof.", retryable: false }, () => this.clock.issue()) as TrustTaskDocument<unknown>;
    }
    if (doc.issuer !== this.provider.vid) {
      return rejectWith(doc, this.newId(), { code: "permissionDenied", message: "The request is not authorized.", retryable: false }, () => this.clock.issue()) as TrustTaskDocument<unknown>;
    }
    for (const [id, n] of this.notices) if (now - n.processedAt > NOTICE_RETENTION_SECONDS * 1000) this.notices.delete(id);
    const { noticeId, grantId, revokedAt } = doc.payload;
    if (!this.notices.has(noticeId)) {
      const record: ProcessedNotice = { noticeId, grantId, revokedAt, processedAt: now, notice: doc };
      this.notices.set(noticeId, record);
      this.revokedGrants.add(grantId);
      const last = this.wallet.tokenFor(grantId);
      if (last !== undefined) {
        this.revokedTokens.set(grantId, last);
        if (this.revokedTokens.size > MAX_REVOKED_PROBES) this.revokedTokens.delete(this.revokedTokens.keys().next().value!);
      }
      this.wallet.forget(grantId);
      this.onRevoked?.(record);
    }
    return this.sign(respondWith(doc, this.newId(), {}, () => this.clock.issue()));
  }

  /**
   * DEMO / CONFORMANCE ONLY. Show that the provider refuses the token of a grant a revocation notice ended: present
   * that grant's last token once, in one `hcp/entries/query`, and report how the provider answered (the demo script's
   * step 9: "its next query, with the old token, is refused `hcp:invalidToken`"). Only a grant revoked by a processed
   * notice qualifies, and each such token can be presented once: the probe consumes it. Nothing a provider might
   * disclose here is kept or returned: an answer with entries is reported as `accepted` (a provider fault) and
   * dropped. The token never leaves this module.
   */
  async confirmRevoked(grantId: string, input: QueryInput): Promise<RevokedProbe> {
    const token = this.revokedTokens.get(grantId);
    if (token === undefined) return { kind: "unavailable", grantId };
    this.revokedTokens.delete(grantId);
    const payload: query.Payload = { query: input.query, purpose: input.purpose, accessToken: token };
    if (input.categories !== undefined) payload.categories = input.categories as query.Payload["categories"];
    const reply = await this.exchange(this.build(`${query.TYPE_URI}#request`, payload));
    if (reply.type === query.RESPONSE_TYPE_URI) return { kind: "accepted", grantId };
    return { kind: "refused", grantId, ...this.refusal(reply) };
  }

  // ── State ──────────────────────────────────────────────────────────────────

  /** The grants the client holds, without tokens. */
  grants(): GrantView[] {
    return this.wallet.list();
  }

  grant(grantId: string): GrantView | undefined {
    return this.wallet.view(grantId);
  }

  /** The notices processed and still remembered. */
  processedNotices(): ProcessedNotice[] {
    return [...this.notices.values()];
  }

  /** Stop using a grant: drop its tokens and copies. */
  forgetGrant(grantId: string): boolean {
    return this.wallet.forget(grantId);
  }

  /** Drop copies whose `useUntil` has passed. */
  purgeExpired(): number {
    return this.wallet.purgeExpired(this.clock.now());
  }

  /**
   * Whether `text` contains any token the client holds, or one of the last
   * tokens it dropped (kept in memory for this check only). The tool layer
   * checks every result with it before a model sees the result.
   */
  containsToken(text: string): boolean {
    return this.wallet.guardTokens().some((t) => text.includes(t));
  }

  // ── Documents ──────────────────────────────────────────────────────────────

  /** Build and sign a request to the provider. A resubmission passes the first document's `threadId`. */
  private build<P>(type: string, payload: P, threadId?: string, id?: string): TrustTaskDocument<P> {
    const docId = id ?? this.newId();
    const doc: TrustTaskDocument<P> = {
      id: docId,
      type,
      issuer: this.vid,
      recipient: this.provider.vid,
      issuedAt: this.clock.issue(),
      threadId: threadId ?? docId,
      payload,
    };
    return this.sign(doc);
  }

  private sign<P>(doc: TrustTaskDocument<P>): TrustTaskDocument<P> {
    return signTrustTask(doc, this.identity.signer, { proofPurpose: PROOF_PURPOSE, created: new Date(Date.parse(doc.issuedAt!)) });
  }

  /** Seal `doc` to the provider, carry it, open the reply and check it before use. */
  private async exchange(doc: TrustTaskDocument<unknown>): Promise<TrustTaskDocument<any>> {
    this.observer.sent?.(redactTokens(doc));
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
    await this.checkReply(reply, doc.threadId ?? doc.id, doc);
    this.observer.received?.(redactTokens(reply));
    return reply;
  }

  /**
   * The checks on a reply before it is used: from the provider, to this
   * client, on the thread, fresh (`issuedAt` no earlier than the request's and
   * not ahead of the client's clock, each within the clock allowance), not a
   * reply already accepted, signed unless the library pipeline built it, the
   * proof an authentication proof that verifies, and the payload valid
   * against its schema. A reply that passes is remembered by `id`.
   */
  async checkReply(reply: TrustTaskDocument<any>, threadId: string, request?: { issuedAt?: string }): Promise<void> {
    if (reply.issuer !== this.provider.vid) throw new Error(`reply issuer ${reply.issuer} is not the provider`);
    if (reply.recipient !== this.vid) throw new Error(`reply recipient ${reply.recipient} is not this client`);
    if (reply.threadId !== threadId) throw new Error(`reply threadId ${reply.threadId} is not ${threadId}`);
    const now = this.clock.now();
    const issuedAt = typeof reply.issuedAt === "string" ? Date.parse(reply.issuedAt) : NaN;
    if (Number.isNaN(issuedAt)) throw new Error("reply has no valid issuedAt");
    if (issuedAt > now + this.clockSkewMs) throw new Error("reply issuedAt is in the future");
    const requested = request?.issuedAt === undefined ? NaN : Date.parse(request.issuedAt);
    if (!Number.isNaN(requested) && issuedAt < requested - this.clockSkewMs) throw new Error("reply issuedAt is before the request: a stale reply");
    if (typeof reply.id !== "string" || this.seenReplies.has(reply.id)) throw new Error(`reply ${String(reply.id)} was already seen: a replayed reply`);
    const libraryError = reply.type === error.TYPE_URI && PIPELINE_CODES.has(reply.payload?.code);
    if (reply.proof === undefined) {
      if (!libraryError) throw new Error(`reply ${reply.type} carries no proof`);
    } else {
      if (proofPurposeOf(reply) !== PROOF_PURPOSE) throw new Error(`reply proof purpose is not ${PROOF_PURPOSE}`);
      if (!(await this.verifier.verify(reply))) throw new Error("reply proof does not verify");
    }
    validateReply(reply);
    this.rememberReply(reply.id, issuedAt, now);
  }

  /**
   * Remember an accepted reply's id. A reply issued before now - 2 x skew can
   * no longer pass the freshness check for any later request, so its id is
   * dropped; at most {@link MAX_SEEN_REPLIES} are kept.
   */
  private rememberReply(id: string, issuedAt: number, now: number): void {
    for (const [seen, at] of this.seenReplies) if (at < now - 2 * this.clockSkewMs) this.seenReplies.delete(seen);
    this.seenReplies.set(id, issuedAt);
    while (this.seenReplies.size > MAX_SEEN_REPLIES) this.seenReplies.delete(this.seenReplies.keys().next().value!);
  }

  private refusal(reply: TrustTaskDocument<any>): { code: string; message: string } {
    if (reply.type !== error.TYPE_URI) throw new Error(`unexpected reply ${reply.type}`);
    const p = reply.payload as error.Payload;
    return { code: p.code, message: p.message ?? "" };
  }
}

function proofPurposeOf(doc: TrustTaskDocument<unknown>): string | undefined {
  const proof = doc.proof as { proofPurpose?: string } | { proofPurpose?: string }[] | undefined;
  return Array.isArray(proof) ? proof[0]?.proofPurpose : proof?.proofPurpose;
}
