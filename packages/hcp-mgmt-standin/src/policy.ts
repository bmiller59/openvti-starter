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
  | { decision: "approve" }
  | { decision: "deny"; reason?: string };

export type ConsentPolicy = (view: ConsentView) => ConsentAnswer | Promise<ConsentAnswer>;

/** Approves everything. */
export function approveAll(): ConsentPolicy {
  return () => ({ decision: "approve" });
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
 * Prints the checklist and asks. There is no purpose to pick: where the agent
 * named none, the VTA's `choose: true` effect already names the purpose
 * approving allows (VTI A3), and the checklist shows it.
 */
export function promptPolicy(io: LineIo): ConsentPolicy {
  return async (view) => {
    io.write(`\n${view.checklist.client?.name ?? view.clientVid} asks for access:\n${renderChecklist(view.checklist)}\n`);
    const yes = (await io.question("Approve? [y/N] ")).trim().toLowerCase();
    return yes === "y" || yes === "yes" ? { decision: "approve" } : { decision: "deny" };
  };
}
