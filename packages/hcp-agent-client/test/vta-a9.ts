// A fake VTA built from VTI's own demo transcript (A9, test/vectors/vta-a9/, pinned in SOURCE.json), not from the
// reference provider or StubHcp's fixtures. Every document it answers is a copy of the transcript's document for
// that step, with only the placeholders filled in (`<agent>`, `<vta>`, `<time>`, ids, the token, the ref), then
// signed by the fake's own key. So the agent client is checked against the shapes the VTA really sends.
//
// What it does, as the VTA does (VTI main, vta-hcp; the demo contract §2):
//   - a reply's threadId is the request's threadId when it has one, else its id (TrustTask::respond_with; VTI #2906);
//   - hcp/grants/request: held with trust-task-next-step (retryAfter 5) until the person decides; once approved, each
//     resubmission on the thread gets the same grantId and a newly minted token, earlier tokens staying valid until
//     the grant ends; a decline or a hold that lapsed answers permissionDenied and no grant;
//   - hcp/entries/query, checked in the VTA's order (VTI #2939, trust-tasks #1427): an unknown token is
//     hcp:invalidToken whoever sends it; any token of another VID's grant, live, revoked or expired, is
//     permissionDenied; only the owner hears hcp:invalidToken for a revoked or expired one; then a purpose the grant
//     does not cover is permissionDenied; entries are capped at the lesser of maxEntries (default 5) and 20, never
//     padded, each with useUntil = min(now + 1 h, the grant's expiresAt);
//   - the revocation notice: bare type, threadId = noticeId, a fresh document per attempt; only an acknowledgement
//     (a #response on that thread, from the VID the notice was sent to) counts as delivered.
// DEMO ONLY keys: fixed seeds, for the tests and nothing else.

import { readFileSync } from "node:fs";

import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import type { TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import { signerFromPrivateKey, signTrustTask, type Signer } from "@openvtc/trust-tasks-proof";
import { advertisedSender, packTrustTask, unpackTrustTask } from "@openvtc/trust-tasks-tsp";

import type { Carrier } from "../src/index.js";
import { Clock, Ids } from "./reference/demo.js";

export const A9_GOLDEN = new URL("vectors/vta-a9/hcp_demo.transcript.golden.txt", import.meta.url);

export interface A9Document {
  section: number;
  from: string;
  to: string;
  carrier: string;
  type: string;
  doc: TrustTaskDocument<any>;
}

/** The transcript's documents, in order, each with its section number and direction. */
export function readA9(text = readFileSync(A9_GOLDEN, "utf8")): A9Document[] {
  const out: A9Document[] = [];
  let section = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const heading = /^=== (\d+)\. /.exec(lines[i]!);
    if (heading) section = Number(heading[1]);
    const arrow = /^--> (.+?) -> (.+?) \((\w+)\) (\S+)$/.exec(lines[i]!);
    if (!arrow) continue;
    let j = i + 1;
    while (lines[j] !== "}") j++;
    out.push({ section, from: arrow[1]!, to: arrow[2]!, carrier: arrow[3]!, type: arrow[4]!, doc: JSON.parse(lines.slice(i + 1, j + 1).join("\n")) });
    i = j;
  }
  return out;
}

export interface Party {
  vid: string;
  signer: Signer;
  sigPriv: Uint8Array;
  sigPub: Uint8Array;
  encPriv: Uint8Array;
  encPub: Uint8Array;
}

export function party(signingSeed: number, encryptionSeed: number): Party {
  const sigPriv = new Uint8Array(32).fill(signingSeed); // DEMO ONLY
  const encPriv = new Uint8Array(32).fill(encryptionSeed); // DEMO ONLY
  const signer = signerFromPrivateKey("ed25519", sigPriv);
  return { vid: signer.did, signer, sigPriv, sigPub: ed25519.getPublicKey(sigPriv), encPriv, encPub: x25519.getPublicKey(encPriv) };
}

const GRANT_REQUEST = "https://trusttasks.org/spec/hcp/grants/request/0.1";
const QUERY = "https://trusttasks.org/spec/hcp/entries/query/0.1";
const REVOKED = "https://trusttasks.org/spec/hcp/grants/revoked/0.1";
/** The VTA's hold lifetime before the person decides (the consent request's `expiresAt`). */
export const HOLD_SECONDS = 300;
const GRANT_SECONDS = 4 * 3600;
const USE_SECONDS = 3600;
const CAP = 20;
const DEFAULT_MAX = 5;

interface Hold {
  state: "pending" | "approved" | "declined";
  heldAt: number;
  grantId?: string;
}

export interface FakeGrant {
  grantId: string;
  client: string;
  threadId: string;
  purposes: string[];
  categories: string[];
  expiresAt: string;
  revoked: boolean;
  /** Every token minted under the grant, oldest first. The real VTA keeps only their hashes. */
  tokens: string[];
}

export interface NoticeAttempt {
  notice: TrustTaskDocument<any>;
  ack?: TrustTaskDocument<any>;
}

/** The fake VTA. `carrier(agent)` is the agent client's carrier; `revoke` and `sendNotice` act as Keyring and the push engine. */
export class A9Vta {
  readonly clock: Clock;
  readonly ids = new Ids();
  readonly vta = party(0x31, 0x32);
  readonly agent = party(0x41, 0x42);
  readonly otherAgent = party(0x51, 0x52);
  readonly golden = readA9();
  readonly grants: FakeGrant[] = [];
  /** The entries the person holds: text and category, newest first. */
  entries: { text: string; category: string }[] = [{ text: "Prefers a window seat", category: "preferences" }];
  /** Every request received, with the threadId its reply carried. */
  readonly received: { request: TrustTaskDocument<any>; replyThreadId: string; replyType: string }[] = [];
  /** Per grant: the noticeId (minted once), every attempt, and whether an acknowledgement settled it. */
  readonly notices = new Map<string, { noticeId: string; attempts: NoticeAttempt[]; delivered: boolean }>();
  private readonly holds = new Map<string, Hold>();
  private tokenCount = 0;

  constructor(clock = new Clock()) {
    this.clock = clock;
  }

  private byVid(vid: string): Party {
    const p = [this.agent, this.otherAgent].find((x) => x.vid === vid);
    if (p === undefined) throw new Error(`the fake VTA does not know ${vid}`);
    return p;
  }

  /** The transcript's VTA document of `type` in `section` (the n-th, from 0). */
  template(section: number, type: string, n = 0): TrustTaskDocument<any> {
    const found = this.golden.filter((d) => d.section === section && d.from === "VTA" && d.type === type)[n];
    if (found === undefined) throw new Error(`A9 has no VTA ${type} in section ${section}`);
    return structuredClone(found.doc);
  }

  /** The grant request the transcript's agent sends (§1). */
  ask(): Record<string, unknown> {
    return structuredClone(this.golden.find((d) => d.section === 1 && d.from === "Agent client")!.doc.payload);
  }

  // ── The person ────────────────────────────────────────────────────────────

  approve(threadId: string): void {
    this.decide(threadId, "approved");
  }

  decline(threadId: string): void {
    this.decide(threadId, "declined");
  }

  private decide(threadId: string, state: Hold["state"]): void {
    const hold = this.holds.get(threadId);
    if (hold === undefined || hold.state !== "pending" || this.lapsed(hold)) return; // too late: nothing changes
    hold.state = state;
  }

  private lapsed(hold: Hold): boolean {
    return hold.state === "pending" && this.clock.now() - hold.heldAt > HOLD_SECONDS * 1000;
  }

  /** Keyring's revoke (tokenless, from the Management Client DID): every token under the grant stops working. */
  revoke(grantId: string): void {
    this.grants.find((g) => g.grantId === grantId)!.revoked = true;
  }

  /** Whether `token` would be accepted now for `client`. */
  tokenWorks(token: string, client = this.agent.vid): boolean {
    const g = this.grants.find((x) => x.tokens.includes(token));
    return g !== undefined && !g.revoked && g.client === client && Date.parse(g.expiresAt) > this.clock.now();
  }

  // ── The agent's carrier ───────────────────────────────────────────────────

  readonly carrier: Carrier = async (wire) => {
    const sender = this.byVid(advertisedSender(wire)!);
    const { document } = await unpackTrustTask(wire, { recipientVid: this.vta.vid, keys: { receiverDecryptionKey: this.vta.encPriv, senderSigningKey: sender.sigPub } });
    const request = document as unknown as TrustTaskDocument<any>;
    if (request.issuer !== sender.vid) throw new Error("the issuer is not the sender");
    if ((request.proof as { proofPurpose?: string } | undefined)?.proofPurpose !== "authentication") throw new Error("not an authentication proof");
    const reply = this.answer(request);
    this.received.push({ request, replyThreadId: reply.threadId!, replyType: reply.type });
    return packTrustTask(reply as unknown as Record<string, unknown>, {
      senderVid: this.vta.vid,
      receiverVid: sender.vid,
      keys: { senderSigningKey: this.vta.sigPriv, receiverEncryptionKey: sender.encPub },
    });
  };

  private answer(request: TrustTaskDocument<any>): TrustTaskDocument<any> {
    const type = request.type.split("#")[0]!;
    if (type === GRANT_REQUEST) return this.grantRequest(request);
    if (type === QUERY) return this.query(request);
    throw new Error(`the fake VTA does not serve ${request.type}`);
  }

  private grantRequest(request: TrustTaskDocument<any>): TrustTaskDocument<any> {
    const thread = request.threadId ?? request.id;
    let hold = this.holds.get(thread);
    if (hold === undefined) {
      hold = { state: "pending", heldAt: this.clock.now() };
      this.holds.set(thread, hold);
    }
    if (hold.state === "pending" && !this.lapsed(hold)) return this.reply(request, this.template(1, "https://trusttasks.org/spec/trust-task-next-step/0.1"));
    // VTI A9 §14 (declined) and §15 (lapsed): permissionDenied, no grant.
    if (hold.state !== "approved") return this.refuse(request, hold.state === "declined" ? 14 : 15);
    let grant = this.grants.find((g) => g.grantId === hold.grantId);
    if (grant === undefined) {
      const access = (request.payload.access ?? []) as { categories?: string[]; purposes?: { code: string }[] }[];
      grant = {
        grantId: this.ids.next(),
        client: request.issuer!,
        threadId: thread,
        purposes: access.flatMap((a) => (a.purposes ?? []).map((p) => p.code)),
        categories: access.flatMap((a) => a.categories ?? []),
        expiresAt: this.clock.plus(GRANT_SECONDS),
        revoked: false,
        tokens: [],
      };
      hold.grantId = grant.grantId;
      this.grants.push(grant);
    }
    if (grant.revoked) return this.refuse(request, 13, 1); // a resubmission on a revoked grant's thread: permissionDenied
    const token = `hcp_at_fake_${++this.tokenCount}`; // a newly minted token per resubmission (contract item 4)
    grant.tokens.push(token);
    const response = this.template(4, `${GRANT_REQUEST}#response`);
    const p = response.payload;
    p.accessToken = token;
    p.tokenExpiresAt = grant.expiresAt;
    Object.assign(p.grant, { grantId: grant.grantId, expiresAt: grant.expiresAt, access: request.payload.access });
    return this.reply(request, response);
  }

  private query(request: TrustTaskDocument<any>): TrustTaskDocument<any> {
    const p = request.payload;
    const grant = this.grants.find((g) => g.tokens.includes(p.accessToken));
    // The VTA's order since VTI #2939 (trust-tasks #1427): token, grant, binding, then tombstone and expiry, then
    // scope. The binding comes before the token's status, so another VID learns nothing about a token's state.
    if (grant === undefined) return this.refuse(request, 13, 0); // unknown token: hcp:invalidToken, whoever sends it
    if (grant.client !== request.issuer) return this.refuse(request, 6); // another VID's token, live or dead: permissionDenied
    if (grant.revoked || Date.parse(grant.expiresAt) <= this.clock.now()) return this.refuse(request, 13, 0); // the owner's dead token
    if (!grant.purposes.includes(p.purpose)) return this.refuse(request, 7);
    const response = this.template(5, `${QUERY}#response`);
    const shape = response.payload.entries[0];
    const useUntil = new Date(Math.min(this.clock.now() + USE_SECONDS * 1000, Date.parse(grant.expiresAt))).toISOString().replace(/\.\d{3}Z$/, "Z");
    const asked = (p.categories as string[] | undefined) ?? grant.categories;
    const cap = Math.min(p.maxEntries ?? DEFAULT_MAX, CAP);
    response.payload.entries = this.entries
      .filter((e) => asked.includes(e.category))
      .slice(0, cap)
      .map((e, i) => ({ ...structuredClone(shape), ref: `hcp-ref-${i + 1}`, content: { ...shape.content, value: e.text }, classification: { categories: [e.category] }, useUntil }));
    response.payload.categoriesSearched = asked;
    response.payload.retrievalId = this.ids.next();
    response.payload.respondedAt = this.clock.iso();
    return this.reply(request, response);
  }

  /** A refusal copied from the transcript's error in `section`, answering `request`. */
  private refuse(request: TrustTaskDocument<any>, section: number, n = -1, type = "https://trusttasks.org/spec/trust-task-error/0.6"): TrustTaskDocument<any> {
    const all = this.golden.filter((d) => d.section === section && d.from === "VTA" && d.type === type);
    const error = structuredClone((n < 0 ? all[all.length - 1] : all[n])!.doc);
    error.payload.inResponseTo = { id: request.id, typeUri: request.type.split("#")[0] };
    return this.reply(request, error);
  }

  /** Fill a transcript document in as the VTA's answer to `request`: threadId = the request's threadId, else its id. */
  private reply(request: TrustTaskDocument<any>, template: TrustTaskDocument<any>): TrustTaskDocument<any> {
    if (template.payload?.inResponseTo !== undefined) template.payload.inResponseTo = { id: request.id, typeUri: request.type.split("#")[0] };
    const filled = this.fill(template, request.issuer!);
    const { proof: _proof, ...doc } = filled;
    return this.sign({ ...doc, id: this.ids.next(), issuedAt: this.clock.tick(), issuer: this.vta.vid, recipient: request.issuer, threadId: request.threadId ?? request.id });
  }

  private fill<T>(value: T, recipient: string): T {
    if (Array.isArray(value)) return value.map((v) => this.fill(v, recipient)) as T;
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.fill(v, recipient)])) as T;
    if (typeof value !== "string") return value;
    return value
      .replace(/^<agent>$/, recipient)
      .replace(/^<vta>$/, this.vta.vid)
      .replace(/^<time>$/, this.clock.iso())
      .replace(/^urn:vti:hcp:subject:<hex-(\d+)>$/, (_m, n) => `urn:vti:hcp:subject:${"0f".repeat(16)}${n}`) as T;
  }

  private sign(doc: TrustTaskDocument<any>): TrustTaskDocument<any> {
    return signTrustTask(doc, this.vta.signer, { proofPurpose: "authentication", created: new Date(Date.parse(doc.issuedAt!)) });
  }

  // ── The push engine ───────────────────────────────────────────────────────

  /**
   * One delivery attempt of `grantId`'s revocation notice to `receive` (the agent client's): a fresh document, the
   * transcript's §11, with threadId = noticeId. Delivered only by an acknowledgement: a #response on the notice's
   * thread, from the VID the notice was sent to, to the VTA. Anything else leaves it to be retried.
   */
  async sendNotice(grantId: string, receive: (wire: Uint8Array) => Promise<Uint8Array | undefined>, options: { loseAck?: boolean } = {}): Promise<NoticeAttempt> {
    const grant = this.grants.find((g) => g.grantId === grantId)!;
    let record = this.notices.get(grantId);
    if (record === undefined) this.notices.set(grantId, (record = { noticeId: this.ids.next(), attempts: [], delivered: false }));
    const template = this.template(11, REVOKED);
    template.payload = { grantId, noticeId: record.noticeId, revokedAt: this.clock.iso() };
    const { proof: _proof, ...doc } = this.fill(template, grant.client);
    const notice = this.sign({ ...doc, id: this.ids.next(), issuedAt: this.clock.tick(), threadId: record.noticeId });
    const to = this.byVid(grant.client);
    const wire = await packTrustTask(notice as unknown as Record<string, unknown>, { senderVid: this.vta.vid, receiverVid: to.vid, keys: { senderSigningKey: this.vta.sigPriv, receiverEncryptionKey: to.encPub } });
    const attempt: NoticeAttempt = { notice };
    record.attempts.push(attempt);
    const ackWire = await receive(wire);
    if (ackWire === undefined || options.loseAck) return attempt;
    const ack = (await unpackTrustTask(ackWire, { recipientVid: this.vta.vid, keys: { receiverDecryptionKey: this.vta.encPriv, senderSigningKey: to.sigPub } })).document as unknown as TrustTaskDocument<any>;
    attempt.ack = ack;
    if (ack.type === `${REVOKED}#response` && ack.threadId === record.noticeId && ack.issuer === notice.recipient && ack.recipient === this.vta.vid) record.delivered = true;
    return attempt;
  }
}
