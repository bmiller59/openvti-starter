// The did:webvh log checks the resolver makes itself, before it hands the log
// to `didwebvh-ts`: a non-empty proof on every entry, each entry hash recomputed
// from the previous `versionId`, `versionTime` strictly increasing, deactivated
// DIDs refused, and witness proofs read through the injected fetcher only.
// Hermetic: logs are built here from a fixed DEMO ONLY seed; no network.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes } from "@openvtc/trust-tasks-proof";
import { base58 } from "@scure/base";

import { didWebvhEntryHash, didWebvhResolver, didWebvhUrl, resolveDidWebvhLog } from "../src/index.js";

// DEMO ONLY keys: fixed seeds, for these tests and nothing else.
const UPDATE_SEED = new Uint8Array(32).fill(0x51);
const OTHER_SEED = new Uint8Array(32).fill(0x52);

const multikey = (seed: Uint8Array) => `z${base58.encode(new Uint8Array([0xed, 0x01, ...ed25519.getPublicKey(seed)]))}`;
const UPDATE_KEY = multikey(UPDATE_SEED);
const UPDATE_VM = `did:key:${UPDATE_KEY}#${UPDATE_KEY}`;

type Entry = { versionId: string; versionTime: string; parameters: Record<string, unknown>; state: Record<string, any>; proof?: unknown };
type Method = "did:webvh:0.5" | "did:webvh:1.0";

const lib = () => import("didwebvh-ts");
const verify = { verify: async (s: Uint8Array, m: Uint8Array, k: Uint8Array) => ed25519.verify(s, m, k) };

async function signer() {
  const { multibaseEncode, MultibaseEncoding, prepareDataForSigning } = await lib();
  return {
    getVerificationMethodId: () => UPDATE_VM,
    sign: async (input: { document: unknown; proof: Record<string, unknown> }) => ({
      proofValue: multibaseEncode(ed25519.sign(await prepareDataForSigning(input.document as never, input.proof as never), UPDATE_SEED), MultibaseEncoding.BASE58_BTC),
    }),
  };
}

/**
 * A two-entry log signed with the update key. For 1.0 the update is the library's own; for 0.5 it is built here, so
 * that its entry hash follows the spec's chain from the previous `versionId`.
 */
async function makeLog(method: Method, extra: Record<string, unknown> = {}): Promise<{ did: string; log: Entry[] }> {
  const { createDID, updateDID } = await lib();
  const s = await signer();
  const vms = [{ type: "Multikey", publicKeyMultibase: UPDATE_KEY, purpose: "authentication" }];
  const made = await createDID({ address: "vta.example.test", method, signer: s as never, verifier: verify, updateKeys: [UPDATE_KEY], verificationMethods: vms as never, ...extra } as never);
  const first = made.log[0] as unknown as Entry;
  if (method === "did:webvh:1.0") {
    const updated = await updateDID({ log: made.log, signer: s as never, verifier: verify, updateKeys: [UPDATE_KEY], verificationMethods: vms as never, ...extra } as never);
    return { did: made.did, log: updated.log as unknown as Entry[] };
  }
  return { did: made.did, log: [first, chained(first, { versionTime: later(first.versionTime, 1), parameters: {}, state: structuredClone(first.state) })] };
}

/** The next entry after `previous`, with its spec entry hash, signed with `seed`. */
function chained(previous: Entry, body: Omit<Entry, "proof" | "versionId">, seed = UPDATE_SEED): Entry {
  const n = Number(previous.versionId.split("-")[0]) + 1;
  return signEntry({ versionId: `${n}-${didWebvhEntryHash({ ...body }, previous.versionId)}`, ...body }, seed);
}

/** Sign an entry the way a did:webvh controller does (eddsa-jcs-2022, assertionMethod) with `seed`. */
function signEntry(entry: Omit<Entry, "proof">, seed = UPDATE_SEED, vm = UPDATE_VM): Entry {
  const proof = { type: "DataIntegrityProof", cryptosuite: "eddsa-jcs-2022", verificationMethod: vm, created: entry.versionTime, proofPurpose: "assertionMethod" };
  const hash = new Uint8Array([...sha256(canonicalBytes(proof)), ...sha256(canonicalBytes(entry))]);
  return { ...entry, proof: [{ ...proof, proofValue: `z${base58.encode(ed25519.sign(hash, seed))}` }] };
}

const text = (log: Entry[]) => log.map((e) => JSON.stringify(e)).join("\n");
const later = (t: string, s: number) => new Date(Date.parse(t) + s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

/** A third entry naming another key, with a correct entry hash, then `finish` applied (no proof, a bad hash, ...). */
async function withThirdEntry(log: Entry[], finish: (e: Omit<Entry, "proof">) => Entry): Promise<Entry[]> {
  const last = log[log.length - 1]!;
  const state = structuredClone(last.state);
  state.verificationMethod = [{ id: `${state.id}#other`, controller: state.id, type: "Multikey", publicKeyMultibase: multikey(OTHER_SEED) }];
  state.authentication = [`${state.id}#other`];
  const body = { versionTime: later(last.versionTime, 1), parameters: {}, state };
  const versionId = `${log.length + 1}-${didWebvhEntryHash({ ...body, versionId: "" }, last.versionId)}`;
  return [...log, finish({ versionId, ...body })];
}

for (const method of ["did:webvh:0.5", "did:webvh:1.0"] as const) {
  test(`${method}: a two-entry log signed by the update key resolves, and the entry hashes match the library's`, async () => {
    const { did, log } = await makeLog(method);
    assert.equal((await resolveDidWebvhLog(did, text(log))).id, did);
    assert.equal(didWebvhEntryHash(log[1]!, log[0]!.versionId), log[1]!.versionId.split("-")[1]);
    assert.equal(didWebvhEntryHash(log[0]!, log[0]!.parameters.scid as string), log[0]!.versionId.split("-")[1]);
  });

  test(`${method}: an entry with no proof (proof [], {} or none) is refused`, async () => {
    const { did, log } = await makeLog(method);
    await assert.rejects(resolveDidWebvhLog(did, text(await withThirdEntry(log, (e) => ({ ...e, proof: [] })))), /no proof/);
    await assert.rejects(resolveDidWebvhLog(did, text(await withThirdEntry(log, (e) => ({ ...e, proof: {} })))), /no proof/);
    await assert.rejects(resolveDidWebvhLog(did, text(await withThirdEntry(log, (e) => ({ ...e })))), /no proof/);
  });

  test(`${method}: an entry signed by the update key but off the hash chain is refused`, async () => {
    const { did, log } = await makeLog(method);
    // Entry 2 re-signed with a versionId whose hash does not follow from entry 1.
    const [first, second] = log as [Entry, Entry];
    const { proof: _p, ...body } = second;
    const broken = signEntry({ ...body, versionId: `2-${didWebvhEntryHash(body, "1-QmNotThePreviousEntry")}` });
    await assert.rejects(resolveDidWebvhLog(did, text([first, broken])), /hash chain/i);
    // And a wrong version number.
    const renumbered = signEntry({ ...body, versionId: `3-${didWebvhEntryHash(body, first.versionId)}` });
    await assert.rejects(resolveDidWebvhLog(did, text([first, renumbered])), /version|hash chain/i);
  });

  test(`${method}: versionTime must increase strictly and not be in the future`, async () => {
    const { did, log } = await makeLog(method);
    const [first, second] = log as [Entry, Entry];
    const { proof: _p, ...body } = second;
    const resign = (versionTime: string) => {
      const b = { ...body, versionTime };
      return signEntry({ ...b, versionId: `2-${didWebvhEntryHash(b, first.versionId)}` });
    };
    await assert.rejects(resolveDidWebvhLog(did, text([first, resign(first.versionTime)])), /versionTime/);
    await assert.rejects(resolveDidWebvhLog(did, text([first, resign(later(first.versionTime, -60))])), /versionTime/);
    await assert.rejects(resolveDidWebvhLog(did, text([first, resign(later(first.versionTime, 3600))]), undefined, { now: () => Date.parse(first.versionTime) + 60_000 }), /versionTime/);
  });

  test(`${method}: a deactivated DID is refused`, async () => {
    const { did, log } = await makeLog(method);
    const last = log[log.length - 1]!;
    let deactivated: Entry[];
    if (method === "did:webvh:1.0") {
      const { deactivateDID } = await lib();
      deactivated = (await deactivateDID({ log: log as never, signer: (await signer()) as never, verifier: verify } as never)).log as unknown as Entry[];
    } else {
      deactivated = [...log, chained(last, { versionTime: later(last.versionTime, 1), parameters: { deactivated: true }, state: structuredClone(last.state) })];
    }
    await assert.rejects(resolveDidWebvhLog(did, text(deactivated)), /deactivated/);
  });
}

test("did:webvh:0.5: an update hashed over the {SCID} placeholder does not chain, and is refused", async () => {
  const { createDID, updateDID } = await lib();
  const s = await signer();
  const vms = [{ type: "Multikey", publicKeyMultibase: UPDATE_KEY, purpose: "authentication" }];
  const made = await createDID({ address: "vta.example.test", method: "did:webvh:0.5", signer: s as never, verifier: verify, updateKeys: [UPDATE_KEY], verificationMethods: vms as never } as never);
  const updated = await updateDID({ log: made.log, signer: s as never, verifier: verify, updateKeys: [UPDATE_KEY], verificationMethods: vms as never } as never);
  await assert.rejects(resolveDidWebvhLog(made.did, text(updated.log as unknown as Entry[])), /hash chain/i);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a log that names witnesses, with no did-witness.json: refused, and the global fetch is never used", async () => {
  const { createDID } = await lib();
  const made = await createDID({
    address: "vta.example.test",
    signer: (await signer()) as never,
    verifier: verify,
    updateKeys: [UPDATE_KEY],
    verificationMethods: [{ type: "Multikey", publicKeyMultibase: UPDATE_KEY, purpose: "authentication" }] as never,
    witness: { threshold: 1, witnesses: [{ id: `did:key:${multikey(OTHER_SEED)}` }] },
  } as never);
  const did = made.did;
  const log = made.log as unknown as Entry[];
  let globalCalls = 0;
  globalThis.fetch = (async () => {
    globalCalls++;
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  const fetched: string[] = [];
  const resolve = didWebvhResolver(async (url) => {
    fetched.push(url);
    return url === didWebvhUrl(did) ? text(log) : undefined;
  });
  await assert.rejects(resolve(did), /[Ww]itness/);
  assert.equal(globalCalls, 0, "no fall-back to the global fetch");
  assert.deepEqual(fetched, [didWebvhUrl(did), didWebvhUrl(did, "did-witness.json")]);
});
