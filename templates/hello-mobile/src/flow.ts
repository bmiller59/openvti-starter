// The phone's half of the approvals demo, as plain functions with the I/O passed in, so it is unit-tested without a phone,
// a camera or a VTA. Same protocol as `npm run approver` (scripts/approver.ts): pick the request addressed to this approver,
// verify it against the VTA's verified did:webvh log, make the person type the requester's match code, then sign and send
// a task-consent/decision. What is new here is the order: the code is checked BEFORE the biometric prompt, so the phone never
// asks for a fingerprint to approve something that does not match, and the biometric gates only approvals.
import { buildDecision, extractRequests, verifyConsentRequest, type Identity, type VerifiedConsentRequest } from "@starter/vta-client";

/** Path the dev server serves `.vta/refusal.json` on (vite.config.ts). DEV ONLY. */
export const REFUSAL_PATH = "/__refusal";

/** What a scanned (or pasted) QR said: the request documents themselves, or where to fetch them. */
export type Scanned = { kind: "requests"; requests: unknown[] } | { kind: "url"; url: string };

/** Read the text of a QR code (or a paste). Accepts a request, an array, a refusal (`{details:{consentRequests}}`), or a URL. */
export function parseScanned(text: string): Scanned {
  const t = text.trim();
  if (!t) throw new Error("nothing scanned");
  if (t.startsWith("{") || t.startsWith("[")) {
    let json: unknown;
    try { json = JSON.parse(t); } catch { throw new Error("the code holds text that starts like JSON but does not parse (a partial scan?)"); }
    const requests = extractRequests(json);
    if (!requests.length) throw new Error("the code holds JSON, but no task-consent request");
    return { kind: "requests", requests };
  }
  if (/^https?:\/\//i.test(t) || t.startsWith("/")) return { kind: "url", url: t };
  throw new Error("the code is neither a consent request nor a link to one");
}

/** Where to fetch a scanned link from. The laptop's own `/__refusal` is fetched from THIS page's origin: on a phone over
 *  `adb reverse` (or the emulator's 10.0.2.2) that is the same dev server, and the laptop's `localhost` would mean the phone. */
export function fetchUrlFor(url: string, origin: string): string {
  const u = new URL(url, origin);
  return u.pathname === REFUSAL_PATH ? origin + REFUSAL_PATH : u.href;
}

/** The one request addressed to this approver, or an error that says who the requests were for. */
export function requestFor(requests: unknown[], approverDid: string): unknown {
  const mine = requests.find((r: any) => r?.recipient === approverDid);
  if (mine) return mine;
  const to = [...new Set(requests.map((r: any) => String(r?.recipient)))].join(", ");
  throw new Error(`no request addressed to this phone's approver (${approverDid}); it was for: ${to || "nobody"}. Is this the key from .vta/approver.json?`);
}

export interface VerifyDeps {
  approver: Identity;
  /** The VTA's DID document, after verifying its did:webvh log (`fetchVtaDocument`). */
  vtaDocument: () => Promise<any>;
  /** Fetch text from a URL (the scanned link case). */
  fetchText: (url: string) => Promise<string>;
  origin: string;
  now?: Date;
}

/** Scanned text -> a verified request for this approver. Throws with the reason when anything does not check out. */
export async function verifyScanned(text: string, d: VerifyDeps): Promise<{ v: VerifiedConsentRequest; vtaDid: string }> {
  let s = parseScanned(text);
  if (s.kind === "url") {
    s = parseScanned(await d.fetchText(fetchUrlFor(s.url, d.origin)));
    if (s.kind !== "requests") throw new Error("the link did not lead to a consent request");
  }
  const doc = await d.vtaDocument();
  const req = requestFor(s.requests, d.approver.did);
  const v = verifyConsentRequest(req, { vtaDid: doc.id, approverDid: d.approver.did, vtaDocument: doc, now: d.now });
  return { v, vtaDid: doc.id };
}

/** The outcome of the biometric (or fallback) prompt; `method` is shown, so the demo never hides that a fallback was used. */
export interface GateResult { ok: boolean; method: string; detail?: string }

export interface DecideDeps {
  approver: Identity;
  /** Ask the person to prove presence (biometric, passkey, or an explicit fallback). */
  gate: (reason: string) => Promise<GateResult>;
  /** Open a REST session as the approver; returns the bearer token. */
  authenticate: () => Promise<string>;
  /** POST the decision (`submitDecision`). */
  submit: (decision: unknown, token: string) => Promise<{ status: number; body: any; reply: { kind: string } }>;
}

export type Choice = { approve: true; typedCode: string } | { approve: false; reason?: string };

export interface Decided { decision: "approve" | "deny"; gate?: GateResult; status: string; detail: string }

/** Check the code, gate an approval behind the prompt, sign, send. Throws (and signs nothing) on a wrong code or a refused prompt. */
export async function decide(v: VerifiedConsentRequest, vtaDid: string, choice: Choice, d: DecideDeps): Promise<Decided> {
  let gate: GateResult | undefined;
  if (choice.approve) {
    if (choice.typedCode.trim().toLowerCase() !== v.matchCode) throw new Error("the code you typed does not match this request; do not approve something you cannot match");
    gate = await d.gate(`Approve request ${v.matchCode}`);
    if (!gate.ok) throw new Error(`not approved: ${gate.method} was not confirmed${gate.detail ? ` (${gate.detail})` : ""}`);
  }
  const decision = buildDecision(v, d.approver, vtaDid, choice);
  const token = await d.authenticate();
  const r = await d.submit(decision, token);
  const p = r.body?.payload;
  if (r.reply.kind !== "response") throw new Error(`the VTA did not accept the decision (${r.reply.kind}, HTTP ${r.status}): ${JSON.stringify(p ?? r.body)}`);
  return {
    decision: choice.approve ? "approve" : "deny",
    gate,
    status: String(p?.status ?? "accepted"),
    detail: p?.needed ? `${p.approvals ?? 0}/${p.needed} approvals` : JSON.stringify(p ?? {}),
  };
}
