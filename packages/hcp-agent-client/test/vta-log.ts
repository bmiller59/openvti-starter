// A did:webvh 1.0 log in the shape a VTA publishes, built here by hand from the
// did:webvh 1.0 specification, independently of the resolver's code and of the
// libraries: the create entry (portable, pre-rotation on, a VTARest service,
// signing, key-agreement and sealed-transfer keys) and one update that enables
// TSP (adds a TSPTransport service) and rotates the update key under
// pre-rotation, signed with the new key. The hosting address is localhost:8100,
// as for a VTA run locally.
// DEMO ONLY keys: fixed seeds, for the tests and nothing else.

import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes } from "@openvtc/trust-tasks-proof";
import { base58 } from "@scure/base";

export type LogEntry = {
  versionId: string;
  versionTime: string;
  parameters: Record<string, unknown>;
  state: Record<string, any>;
  proof?: unknown;
};

const seed = (byte: number) => new Uint8Array(32).fill(byte);
const UPDATE_SEED_1 = seed(0x61);
const UPDATE_SEED_2 = seed(0x62);
const UPDATE_SEED_3 = seed(0x63);
const SIGNING_SEED = seed(0x64);
const AGREEMENT_SEED = seed(0x65);
const TRANSFER_SEED = seed(0x66);

const ed25519Multikey = (s: Uint8Array) => `z${base58.encode(new Uint8Array([0xed, 0x01, ...ed25519.getPublicKey(s)]))}`;
const x25519Multikey = (s: Uint8Array) => `z${base58.encode(new Uint8Array([0xec, 0x01, ...x25519.getPublicKey(s)]))}`;
/** SHA-256 multihash (0x12 0x20), base58btc, without the multibase prefix: the spec's SCID, entry hash and key hash. */
const multihash = (bytes: Uint8Array) => base58.encode(new Uint8Array([0x12, 0x20, ...sha256(bytes)]));
const hashOf = (value: unknown) => multihash(canonicalBytes(value));

/** The spec's entry hash: the entry without its proof, `versionId` set to `previous`. */
function entryHash(entry: Omit<LogEntry, "proof">, previous: string): string {
  return hashOf({ ...entry, versionId: previous });
}

/** An eddsa-jcs-2022 Data Integrity proof by the update key `s`, as a did:webvh controller signs an entry. */
function sign(entry: Omit<LogEntry, "proof">, s: Uint8Array): LogEntry {
  const key = ed25519Multikey(s);
  const proof = {
    type: "DataIntegrityProof",
    cryptosuite: "eddsa-jcs-2022",
    verificationMethod: `did:key:${key}#${key}`,
    created: entry.versionTime,
    proofPurpose: "assertionMethod",
  };
  const data = new Uint8Array([...sha256(canonicalBytes(proof)), ...sha256(canonicalBytes(entry))]);
  return { ...entry, proof: [{ ...proof, proofValue: `z${base58.encode(ed25519.sign(data, s))}` }] };
}

function state(did: string, services: { id: string; type: string; serviceEndpoint: string }[]): Record<string, unknown> {
  return {
    "@context": ["https://www.w3.org/ns/did/v1", "https://www.w3.org/ns/cid/v1"],
    assertionMethod: [`${did}#key-0`, `${did}#sealed-transfer-0`],
    authentication: [`${did}#key-0`],
    id: did,
    keyAgreement: [`${did}#key-1`],
    service: services.map((s) => ({ ...s, id: `${did}#${s.id}` })),
    verificationMethod: [
      { controller: did, id: `${did}#key-0`, publicKeyMultibase: ed25519Multikey(SIGNING_SEED), type: "Multikey" },
      { controller: did, id: `${did}#key-1`, publicKeyMultibase: x25519Multikey(AGREEMENT_SEED), type: "Multikey" },
      { controller: did, id: `${did}#sealed-transfer-0`, publicKeyMultibase: ed25519Multikey(TRANSFER_SEED), type: "Multikey" },
    ],
  };
}

const VTA_REST = { id: "vta-rest", type: "VTARest", serviceEndpoint: "http://localhost:8100" };
const TSP = { id: "tsp", type: "TSPTransport", serviceEndpoint: "did:web:mediator.example.test" };

/** The two-entry VTA-shaped log, its DID, and the entries. */
export function vtaShapedLog(): { did: string; entries: [LogEntry, LogEntry]; text: string } {
  const placeholder = "did:webvh:{SCID}:localhost%3A8100";
  const preliminary = {
    versionId: "{SCID}",
    versionTime: "2026-07-31T22:17:14Z",
    parameters: {
      method: "did:webvh:1.0",
      scid: "{SCID}",
      updateKeys: [ed25519Multikey(UPDATE_SEED_1)],
      portable: true,
      nextKeyHashes: [multihash(new TextEncoder().encode(ed25519Multikey(UPDATE_SEED_2)))],
    },
    state: state(placeholder, [VTA_REST]),
  };
  const scid = hashOf(preliminary);
  const created = JSON.parse(JSON.stringify(preliminary).split("{SCID}").join(scid)) as Omit<LogEntry, "proof">;
  const first = sign({ ...created, versionId: `1-${entryHash(created, scid)}` }, UPDATE_SEED_1);
  const did = placeholder.replace("{SCID}", scid);

  const update = {
    versionId: "",
    versionTime: "2026-07-31T22:19:50Z",
    parameters: {
      updateKeys: [ed25519Multikey(UPDATE_SEED_2)],
      nextKeyHashes: [multihash(new TextEncoder().encode(ed25519Multikey(UPDATE_SEED_3)))],
    },
    state: state(did, [TSP, VTA_REST]),
  };
  const second = sign({ ...update, versionId: `2-${entryHash(update, first.versionId)}` }, UPDATE_SEED_2);
  const entries: [LogEntry, LogEntry] = [first, second];
  return { did, entries, text: `${entries.map((e) => JSON.stringify(e)).join("\n")}\n` };
}
