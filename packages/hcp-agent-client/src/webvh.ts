// A did:webvh resolver to pass as `resolveDid`: fetches the DID's log and
// verifies it before any key in it is used. The last line is never trusted on
// its own.
//
// The resolver makes its own checks on every entry first, then hands the log
// to `didwebvh-ts` for the rest (the SCID, update-key authorisation and
// pre-rotation, portability, witness thresholds):
//
//   - every entry carries a proof (a non-empty object or array);
//   - its entry hash is recomputed from the previous entry's `versionId` (the
//     SCID for the first) and must match its own `versionId`, whose number
//     must be its position;
//   - `versionTime` increases strictly and is not in the future;
//   - entry proofs are checked with strict Ed25519.
//
// They are made here, whatever the library version, so the log's integrity
// does not rest on one library alone.
// A deactivated DID is refused, and a log that names witnesses gets its
// witness proofs from the injected fetcher only (none means none).
//
// The fetch is injected, so the client never assumes a host or a container:
// the log lives where the DID says (the VTA's own host, or the VTC that hosts
// it). Any other DID method needs its own resolver; compose them in your
// `resolveDid`.

import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes } from "@openvtc/trust-tasks-proof";
import { base58 } from "@scure/base";
import { resolveDIDFromLog } from "didwebvh-ts";

import type { DidDocument, ResolveDid } from "./provider.js";
import { ed25519VerifyStrict } from "./verifier.js";

/** Fetches a URL's body as text, or `undefined` when it does not exist (HTTP 404). Throws on anything else. */
export type FetchText = (url: string) => Promise<string | undefined>;

/**
 * Where a did:webvh's files live: `did:webvh:<scid>:<host>[:<path>...]` ->
 * `https://<host>/.well-known/did.jsonl`, or `https://<host>/<path>/did.jsonl`
 * with a path. The host may carry a percent-encoded port. `file` swaps the
 * name, for `did-witness.json`.
 */
export function didWebvhUrl(did: string, file = "did.jsonl"): string {
  const parts = did.split(":");
  if (parts[0] !== "did" || parts[1] !== "webvh" || parts.length < 4 || !parts[2] || !parts[3]) throw new Error(`${did} is not a did:webvh`);
  const host = decodeURIComponent(parts[3]);
  const path = parts.slice(4).map((p) => encodeURIComponent(decodeURIComponent(p)));
  return `https://${host}/${path.length ? `${path.join("/")}/` : ".well-known/"}${file}`;
}

/**
 * A log entry's hash as the did:webvh spec defines it: the entry without `proof`, its `versionId` set to the previous
 * entry's `versionId` (the SCID for the first entry), JCS-canonicalised, SHA-256, as a multihash in base58btc.
 */
export function didWebvhEntryHash(entry: Record<string, unknown>, previousVersionId: string): string {
  const { proof: _proof, ...rest } = entry;
  const digest = sha256(canonicalBytes({ ...rest, versionId: previousVersionId }));
  return base58.encode(new Uint8Array([0x12, 0x20, ...digest]));
}

const verifier = {
  verify: async (sig: Uint8Array, msg: Uint8Array, key: Uint8Array) => {
    try {
      return ed25519VerifyStrict(sig, msg, key);
    } catch {
      return false;
    }
  },
};

/** How far in the future an entry's `versionTime` may be (the library's own allowance). */
export const MAX_VERSION_TIME_SKEW_MS = 5 * 60_000;

export interface DidWebvhOptions {
  /** The clock for the `versionTime` check (epoch ms). Defaults to `Date.now`. */
  now?: () => number;
}

const VERSION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** The checks made on every entry before the library sees the log. Throws with the first that fails. */
export function checkDidWebvhEntries(log: unknown[], options: DidWebvhOptions = {}): void {
  const now = (options.now ?? Date.now)();
  if (log.length === 0) throw new Error("the did:webvh log is empty");
  let previousVersionId: string | undefined;
  let previousTime = -Infinity;
  log.forEach((raw, i) => {
    const n = i + 1;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`entry ${n} is not an object`);
    const entry = raw as Record<string, unknown>;
    const proof = entry.proof;
    const proofs = Array.isArray(proof) ? proof : proof === undefined || proof === null ? [] : [proof];
    if (proofs.length === 0 || proofs.some((p) => p === null || typeof p !== "object" || Array.isArray(p) || Object.keys(p).length === 0)) {
      throw new Error(`entry ${n} carries no proof`);
    }
    const versionId = entry.versionId;
    if (typeof versionId !== "string") throw new Error(`entry ${n} has no versionId`);
    const dash = versionId.indexOf("-");
    if (dash < 0 || versionId.slice(0, dash) !== String(n)) throw new Error(`entry ${n} has the version number of ${versionId}`);
    if (i === 0) {
      const scid = (entry.parameters as { scid?: unknown } | undefined)?.scid;
      if (typeof scid !== "string") throw new Error("the first entry names no scid");
      previousVersionId = scid;
    }
    if (didWebvhEntryHash(entry, previousVersionId!) !== versionId.slice(dash + 1)) throw new Error(`the hash chain is broken at entry ${n} (${versionId})`);
    const versionTime = entry.versionTime;
    const at = typeof versionTime === "string" && VERSION_TIME.test(versionTime) ? Date.parse(versionTime) : NaN;
    if (Number.isNaN(at)) throw new Error(`entry ${n} has no valid versionTime`);
    if (at <= previousTime) throw new Error(`entry ${n}'s versionTime is not after the previous entry's`);
    if (at > now + MAX_VERSION_TIME_SKEW_MS) throw new Error(`entry ${n}'s versionTime is in the future`);
    previousTime = at;
    previousVersionId = versionId;
  });
}

/**
 * Resolve a did:webvh from the text of its log (and witness file), verifying the log: the checks above, then the
 * library. Throws when it does not verify or the DID is deactivated. With no witness file, the witness proofs are
 * none, so a log that names witnesses fails its threshold rather than being fetched from elsewhere.
 */
export async function resolveDidWebvhLog(did: string, logText: string, witnessText?: string, options: DidWebvhOptions = {}): Promise<DidDocument> {
  const log = logText.trim().split("\n").map((line) => JSON.parse(line) as unknown);
  checkDidWebvhEntries(log, options);
  const witnessProofs: unknown = witnessText === undefined ? [] : JSON.parse(witnessText);
  if (!Array.isArray(witnessProofs)) throw new Error("did-witness.json is not an array");
  const resolved = await resolveDIDFromLog(log as never, { verifier, requestedDid: did, witnessProofs } as never);
  if (resolved.did !== did) throw new Error(`the log resolves to ${resolved.did}, not ${did}`);
  if ((resolved.meta as { deactivated?: boolean } | undefined)?.deactivated === true) throw new Error(`${did} is deactivated`);
  return resolved.doc as unknown as DidDocument;
}

/** A `resolveDid` for did:webvh: fetch the log (and witness file, if there is one) with `fetchText`, then verify it. */
export function didWebvhResolver(fetchText: FetchText, options: DidWebvhOptions = {}): ResolveDid {
  return async (did) => {
    const log = await fetchText(didWebvhUrl(did));
    if (log === undefined) throw new Error(`${did} has no did.jsonl`);
    const witness = await fetchText(didWebvhUrl(did, "did-witness.json"));
    return resolveDidWebvhLog(did, log, witness, options);
  };
}
