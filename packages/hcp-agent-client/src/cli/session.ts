// The demo's agent side as a state machine over HcpAgentClient, printing as it goes: pair (QR + number), wait while
// the person decides (one line per hold), answer questions from the entries the VTA returns, and on a revocation
// notice print it, purge, and show that the old token is refused. Transport-free, so the tests drive it with the
// reference provider and a fixed clock; src/cli/main.ts wires it to a live VTA.

import type { ConsentGrantedNotice, GrantAsk, GrantOutcome, HcpAgentClient, ProcessedNotice } from "../client.js";
import { answerLines, consentGrantedLine, grantLines, heldLine, noticeLines, pairingLines, probeLines } from "./format.js";

export type SessionClient = Pick<HcpAgentClient, "requestGrant" | "query" | "confirmRevoked">;

export interface DemoSessionOptions {
  out(line: string): void;
  /** Draws the pairing QR for a link, as terminal lines. */
  qr(text: string): string[];
  purpose: string;
  purposeDescription: string;
  category: string;
  maxEntries?: number;
  maxHoldSeconds?: number;
}

export type SessionState = "new" | "pairing" | "granted" | "revoked" | "stopped";

/** The grant the demo asks for: read, the one category, the one purpose (with the words the person will see). */
export function demoAsk(category: string, purpose: string, purposeDescription: string): GrantAsk {
  return {
    access: [{
      type: "https://hcp.example/spec/authorization/context-access",
      actions: ["read"],
      categories: [category],
      purposes: [{ code: purpose, description: purposeDescription }],
    }],
  } as GrantAsk;
}

export class DemoSession {
  state: SessionState = "new";
  grantId: string | undefined;
  /** Resolves with the first revocation notice for the session's grant. */
  readonly revoked: Promise<ProcessedNotice>;
  private resolveRevoked!: (n: ProcessedNotice) => void;
  private client: SessionClient | undefined;
  /** Entry refs cited so far under the grant: what "new" is measured against. */
  private readonly seen = new Set<string>();
  /** Copies the client was handed under the grant (every entry of every answer). */
  private copies = 0;
  private lastQuestion: string | undefined;

  constructor(private readonly options: DemoSessionOptions) {
    this.revoked = new Promise((resolve) => (this.resolveRevoked = resolve));
  }

  /** The client, attached after construction so its `onRevoked` / `onConsentGranted` can call back into the session. */
  attach(client: SessionClient): this {
    this.client = client;
    return this;
  }

  private get c(): SessionClient {
    if (this.client === undefined) throw new Error("no client attached");
    return this.client;
  }

  /** Steps 2-5: ask for the grant, show the pairing, wait out each hold. */
  async pair(): Promise<GrantOutcome> {
    const o = this.options;
    this.state = "pairing";
    const outcome = await this.c.requestGrant(demoAsk(o.category, o.purpose, o.purposeDescription), {
      onPairing: (p) => {
        for (const l of pairingLines(p, o.qr(p.qr))) o.out(l);
        o.out("Steps 3-4. The person checks the number and approves in Keyring.");
      },
      onHeld: (h) => o.out(heldLine(h)),
      ...(o.maxHoldSeconds !== undefined ? { maxHoldSeconds: o.maxHoldSeconds } : {}),
    });
    for (const l of grantLines(outcome)) o.out(l);
    if (outcome.kind === "granted") {
      this.grantId = outcome.grantId;
      this.state = "granted";
    } else this.state = "stopped";
    return outcome;
  }

  /** Steps 5 and 7: one question, answered from the entries the VTA returns. After a notice, step 9's refused query. */
  async answer(question: string): Promise<void> {
    const o = this.options;
    if (this.state === "revoked") return this.afterRevocation(question);
    if (this.grantId === undefined || this.state !== "granted") {
      o.out(`Q: ${question}`);
      o.out("A: I hold no grant now, so I can't look anything up. Pair again to ask.");
      return;
    }
    this.lastQuestion = question;
    const outcome = await this.c.query(this.grantId, { query: question, purpose: o.purpose, categories: [o.category], maxEntries: o.maxEntries ?? 5 });
    // A notice may have landed while the query was in flight: then the answer is already void.
    if (this.state !== "granted") {
      o.out(`Q: ${question}`);
      o.out("A: (dropped: the grant was revoked while I asked)");
      return;
    }
    for (const l of answerLines(outcome, { question, purpose: o.purpose, purposeDescription: o.purposeDescription, seen: this.seen })) o.out(l);
    if (outcome.kind === "entries") {
      this.copies += outcome.entries.length;
      for (const e of outcome.entries) this.seen.add(e.ref);
    } else if (outcome.kind === "refused" && outcome.grantForgotten) this.state = "stopped";
  }

  /** The client's `onRevoked`: print the notice, purge what the session kept (the client has already dropped token and copies). */
  noticeReceived(notice: ProcessedNotice): void {
    if (notice.grantId !== this.grantId || (this.state !== "granted" && this.state !== "pairing")) return;
    for (const l of noticeLines(notice, { copies: this.copies })) this.options.out(l);
    this.seen.clear();
    this.copies = 0;
    this.state = "revoked";
    this.resolveRevoked(notice);
  }

  /** The client's `onConsentGranted`: advisory, a line while the person's approval travels. */
  consentGranted(notice: ConsentGrantedNotice): void {
    if (this.state === "pairing") this.options.out(consentGrantedLine(notice));
  }

  /** Step 9's last line: the next query, with the old token, is refused. Then the session stops. */
  async afterRevocation(question = this.lastQuestion ?? "What do you know about me?"): Promise<void> {
    if (this.state !== "revoked" || this.grantId === undefined) return;
    this.state = "stopped";
    const probe = await this.c.confirmRevoked(this.grantId, { query: question, purpose: this.options.purpose, categories: [this.options.category] });
    for (const l of probeLines(question, probe)) this.options.out(l);
    this.options.out("Stopped: the person ended this agent's access.");
  }
}
