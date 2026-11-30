// The demo agent's identity: an Ed25519 did:key from a 32-byte seed kept in a file, so the same agent comes back on
// every start and the person need not pair again with a new one within a run. The file is the agent's private key:
// mode 0600, under `.vta/` by default (never committed).

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

export interface SeedFile {
  seed: Uint8Array;
  /** Whether this call created the file. */
  created: boolean;
}

/** 64 hex characters (an optional trailing newline and surrounding space are ignored). */
export function parseSeed(text: string): Uint8Array {
  const hex = text.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("the seed file must hold 64 hex characters (a 32-byte Ed25519 seed)");
  return Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));
}

export function formatSeed(seed: Uint8Array): string {
  return `${Buffer.from(seed).toString("hex")}\n`;
}

/** Read the seed at `path`, or make a fresh one there (mode 0600) when there is none. */
export function loadOrCreateSeed(path: string, random: (n: number) => Uint8Array = (n) => new Uint8Array(randomBytes(n))): SeedFile {
  if (existsSync(path)) return { seed: parseSeed(readFileSync(path, "utf8")), created: false };
  mkdirSync(dirname(path), { recursive: true });
  const seed = random(32);
  writeFileSync(path, formatSeed(seed), { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600); // explicit: a default ACL on a shared directory can widen the mode `writeFileSync` asked for
  return { seed, created: true };
}
