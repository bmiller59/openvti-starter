// How the stand-in decides a consent request: a fixed policy (for tests and
// unattended demos) or a prompt on the terminal (for a person at the demo).

import { createInterface } from "node:readline/promises";

import { renderChecklist, type Checklist } from "./effects.js";

/** What the person is shown before deciding. */
export interface ConsentView {
  checklist: Checklist;
  /** The checklist as plain text. */
  text: string;
  /** The held `hcp/grants/request`'s thread (the consent request's `parentThreadId`). */
  threadId: string;
  /** The agent's VID, from the scan. */
  clientVid: string;
  expiresAt: string;
}

export type ConsentAnswer =
  | { decision: "approve"; /** Required when the checklist has a purpose with `choose: true`. */ purpose?: string }
  | { decision: "deny"; reason?: string };

export type ConsentPolicy = (view: ConsentView) => ConsentAnswer | Promise<ConsentAnswer>;

/** Approves everything. Pass `purpose` for a request whose purpose the person must choose. */
export function approveAll(options: { purpose?: string } = {}): ConsentPolicy {
  return () => (options.purpose === undefined ? { decision: "approve" } : { decision: "approve", purpose: options.purpose });
}

/** Declines everything. */
export function declineAll(reason?: string): ConsentPolicy {
  return () => (reason === undefined ? { decision: "deny" } : { decision: "deny", reason });
}

/** Minimal line I/O, so the prompt can be driven in tests. */
export interface LineIo {
  write(text: string): void;
  question(prompt: string): Promise<string>;
}

/** The process's terminal. Close it when done. */
export function terminalIo(): LineIo & { close(): void } {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return { write: (t) => process.stdout.write(t), question: (p) => rl.question(p), close: () => rl.close() };
}

/**
 * Prints the checklist and asks. A purpose with `choose: true` is asked for
 * explicitly, by number from `purposeChoices` or as an IRI: it is never
 * filled in for the person.
 */
export function promptPolicy(io: LineIo, purposeChoices: { purpose: string; description: string }[] = []): ConsentPolicy {
  return async (view) => {
    io.write(`\n${view.checklist.client?.name ?? view.clientVid} asks for access:\n${renderChecklist(view.checklist)}\n`);
    const yes = (await io.question("Approve? [y/N] ")).trim().toLowerCase();
    if (yes !== "y" && yes !== "yes") return { decision: "deny" };
    if (!view.checklist.mustChoosePurpose) return { decision: "approve" };
    purposeChoices.forEach((c, i) => io.write(`  ${i + 1}. ${c.description} (${c.purpose})\n`));
    const raw = (await io.question("Which purpose may it use your context for? ")).trim();
    const byNumber = /^\d+$/.test(raw) ? purposeChoices[Number(raw) - 1]?.purpose : undefined;
    const purpose = byNumber ?? (/^[a-zA-Z][a-zA-Z0-9+.-]*:\S+$/.test(raw) ? raw : undefined);
    if (purpose === undefined) {
      io.write("No purpose chosen, so the request is declined.\n");
      return { decision: "deny", reason: "No purpose was chosen." };
    }
    return { decision: "approve", purpose };
  };
}
