// What the demo CLI prints, as pure functions of what the client returns: deterministic (no model, no randomness,
// times as the provider and client give them), plain text, and never a token (nothing here is handed one).

import type { ConsentGrantedNotice, DisclosedEntry, GrantOutcome, ProcessedNotice, QueryOutcome, RevokedProbe } from "../client.js";
import type { Pairing } from "../identity.js";

/** Human labels for the DTG registry's draft purposes (hcp-demo-plan "Purposes"). */
export const PURPOSE_LABELS: Readonly<Record<string, string>> = {
  "https://registry.trustoverip.org/dtg/purpose/task-execution/1": "Doing a task you asked for",
  "https://registry.trustoverip.org/dtg/purpose/personalisation/1": "Personalising what you get",
};

/**
 * A purpose's human label: the registry's label when it is one we know, else a readable form of the IRI's last named
 * segment (`…/travel-booking` -> "Travel booking"), else the code itself. The person's own words for it (the
 * `description` the agent asked with, shown on the approve screen) follow in quotes.
 */
export function purposeLabel(code: string, description?: string): string {
  let label = PURPOSE_LABELS[code];
  if (label === undefined) {
    const segment = code.split(/[/#:]/).filter((s) => s !== "" && !/^\d+$/.test(s)).pop();
    label = segment === undefined ? code : (segment.charAt(0).toUpperCase() + segment.slice(1)).replace(/[-_]+/g, " ");
  }
  return description ? `${label} ("${description}")` : label;
}

export function pairingLines(pairing: Pairing, qr: readonly string[]): string[] {
  return [
    "Step 2. Pair with the person's Keyring",
    "  Scan this with Keyring:",
    ...qr.map((l) => `  ${l}`),
    `  Link:   ${pairing.link}`,
    `  Number: ${pairing.number}   (the person types this number into Keyring)`,
    `  Agent:  ${pairing.vid}`,
  ];
}

export function heldLine(held: { attempt: number; retryAfter: number }): string {
  return `  … waiting for the person to approve in Keyring (held ${held.attempt}; asking again in ${held.retryAfter} s)`;
}

export function consentGrantedLine(notice: ConsentGrantedNotice): string {
  return `  … the VTA says the person approved${notice.heldThreads.length ? "; asking again now" : ""}`;
}

export function grantLines(outcome: GrantOutcome): string[] {
  if (outcome.kind === "granted") {
    const expires = (outcome.grant as { expiresAt?: string }).expiresAt;
    return [`Step 5. Granted: grant ${outcome.grantId}${expires ? `, until ${expires}` : ""} (the token stays inside the client)`];
  }
  if (outcome.kind === "held") return [`Stopped waiting: the person has not decided yet (thread ${outcome.threadId}). Run again to ask anew.`];
  return [`Refused: ${outcome.code}${outcome.message ? `: ${outcome.message}` : ""}`];
}

export interface AnswerContext {
  question: string;
  purpose: string;
  purposeDescription?: string;
  /** Entry refs cited in earlier answers: once there are any, an entry not among them is marked new. */
  seen: ReadonlySet<string>;
}

/** The quoted text of an entry, or its ref when the provider disclosed no text. */
function said(entry: DisclosedEntry): string {
  return entry.text !== undefined ? `"${entry.text}"` : `(entry ${entry.ref})`;
}

/**
 * The answer to `question` from what the query returned: deterministic, in the provider's relevance order (the client
 * never reorders). The first entry leads the answer, the rest are "also noted"; every entry is cited by its number,
 * and listed with its purpose and how long the agent may use it.
 */
export function answerLines(outcome: QueryOutcome, ctx: AnswerContext): string[] {
  const lines = [`Q: ${ctx.question}`];
  if (outcome.kind === "no-grant") return [...lines, "A: I hold no grant now, so I can't look anything up. Pair again to ask."];
  if (outcome.kind === "refused") return [...lines, ...refusalLines(outcome)];
  const entries = outcome.entries;
  if (entries.length === 0) return [...lines, "A: Nothing in your context speaks to that, so I have nothing to go on."];
  // The first answer has nothing to be new against: marks start with the second.
  const isNew = (e: DisclosedEntry) => ctx.seen.size > 0 && !ctx.seen.has(e.ref);
  const tag = (e: DisclosedEntry, i: number) => `[${i + 1}${isNew(e) ? ", new" : ""}]`;
  const [first, ...rest] = entries;
  let answer = `A: Going by what you've told me: ${said(first!)} ${tag(first!, 0)}.`;
  if (rest.length > 0) answer += ` Also noted: ${rest.map((e, i) => `${said(e)} ${tag(e, i + 1)}`).join(", ")}.`;
  lines.push(answer);
  const label = purposeLabel(outcome.purpose, ctx.purposeDescription);
  entries.forEach((e, i) => {
    lines.push(`   [${i + 1}] ${e.text ?? "(no text disclosed)"}${isNew(e) ? "   <- new since the last answer" : ""}`);
    lines.push(`       purpose:   ${label}`);
    lines.push(`       use until: ${e.useUntil}`);
  });
  return lines;
}

export function refusalLines(outcome: Extract<QueryOutcome, { kind: "refused" }>): string[] {
  return [
    `A: The VTA refused: ${outcome.code}${outcome.message ? ` (${outcome.message})` : ""}`,
    ...(outcome.grantForgotten ? ["   The grant is gone: I dropped its token and everything I held under it."] : []),
  ];
}

export function noticeLines(notice: ProcessedNotice, purged: { copies: number }): string[] {
  return [
    "Step 9. Revocation notice from the VTA (hcp/grants/revoked)",
    `  grant ${notice.grantId} was revoked at ${notice.revokedAt}`,
    `  notice ${notice.noticeId}, acknowledged`,
    `  Purged: the token and ${purged.copies} cop${purged.copies === 1 ? "y" : "ies"} held under the grant.`,
  ];
}

export function probeLines(question: string, probe: RevokedProbe): string[] {
  const lines = [`Q: ${question}   (the next query, sent once with the old token)`];
  if (probe.kind === "refused") lines.push(`A: The VTA refused it: ${probe.code}${probe.message ? ` (${probe.message})` : ""}`);
  else if (probe.kind === "accepted") lines.push("A: UNEXPECTED: the VTA answered under a revoked grant. Nothing was kept.");
  else lines.push("A: Not sent: no token of the revoked grant is left to show.");
  return lines;
}
