// The agent's own identity (its VID, signing and TSP keys), the provider it
// talks to, and the pairing the person uses to bind an approval to this agent.

import { createHash } from "node:crypto";

import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { signerFromPrivateKey, type Signer } from "@openvtc/trust-tasks-proof";

import { hcpConnectLink } from "./connect-link.js";

/** The agent client's identity: one VID, used as the Trust Task `issuer` and the TSP sender. */
export interface AgentIdentity {
  vid: string;
  /** Signs every document the client issues (`proofPurpose: authentication`). */
  signer: Signer;
  /** Ed25519 private key: signs sealed TSP messages. */
  signingKey: Uint8Array;
  /** X25519 private key: opens TSP messages sealed to this VID. */
  decryptionKey: Uint8Array;
}

/** The public keys of a peer the client exchanges TSP messages with. */
export interface PeerKeys {
  vid: string;
  /** Ed25519 public key: verifies the peer's TSP signature. */
  signingKey: Uint8Array;
  /** X25519 public key: seals messages to the peer. */
  encryptionKey: Uint8Array;
}

/** A `did:key` identity from an Ed25519 signing key and an X25519 TSP key (each 32 bytes). */
export function identityFromKeys(signingKey: Uint8Array, decryptionKey: Uint8Array): AgentIdentity {
  if (signingKey.length !== 32 || decryptionKey.length !== 32) throw new Error("each key is 32 bytes");
  const signer = signerFromPrivateKey("ed25519", signingKey);
  return { vid: signer.did, signer, signingKey, decryptionKey };
}

/**
 * An Ed25519 `did:key` identity from one 32-byte Ed25519 seed. Its X25519 TSP key
 * is derived from the seed (the `did:key`'s own key agreement key, the one a peer
 * resolving the VID seals to and the mediator login uses). The identity a
 * connect link can name: Keyring reads only an Ed25519 `did:key` there.
 */
export function identityFromSeed(seed: Uint8Array): AgentIdentity {
  if (seed.length !== 32) throw new Error("the seed is 32 bytes");
  return identityFromKeys(seed, ed25519.utils.toMontgomerySecret(seed));
}

/**
 * A `did:peer:2` identity from the fields `@starter/tsp-client`'s `didPeerFromSeed`
 * returns: a VID whose `TSPTransport` service names a mediator, so a provider
 * can push notices (`hcp/grants/revoked`) to it.
 */
export function identityFromPeer(peer: { did: string; seed: Uint8Array; decryptionKey: Uint8Array; signer: Signer }): AgentIdentity {
  return { vid: peer.did, signer: peer.signer, signingKey: peer.seed, decryptionKey: peer.decryptionKey };
}

/** The public half of an identity, as a peer sees it. */
export function publicKeysOf(identity: AgentIdentity): PeerKeys {
  return {
    vid: identity.vid,
    signingKey: ed25519.getPublicKey(identity.signingKey),
    encryptionKey: x25519.getPublicKey(identity.decryptionKey),
  };
}

/**
 * What the person's wallet scans to bind its approval to this agent and this
 * grant request: the HCP connect link (`./connect-link.ts`), which names the
 * agent's VID and the request's `threadId`, and the number the person types.
 * The VTA's DID is not in it: the agent knows its VTA from its configuration.
 */
export interface Pairing {
  /** The agent's VID: an Ed25519 `did:key`. */
  vid: string;
  /** The grant request's `threadId`, `urn:uuid:<uuid>`. */
  threadId: string;
  /** The four digits the person types into the wallet. */
  number: string;
  /** The connect link: `https://link.trustoverip.org/t#_from=<vid>&_id=<uuid>&_type=/vti/flow/hcp-connect/0.1`. */
  link: string;
  /** The QR code's text: the connect link. */
  qr: string;
}

/**
 * The four-digit match number for a grant request on `threadId` from `vid`:
 * the first 4 bytes of `SHA-256(UTF-8(threadId) || 0x00 || UTF-8(vid))`, read
 * as an unsigned big-endian 32-bit integer, modulo 10000, as 4 decimal digits
 * with leading zeros. `threadId` is the full `urn:uuid:…`.
 *
 * The same layout as Keyring's `hcpMatchNumber`
 * (`packages/core/src/modules/connected-agents/hcp/matchNumber.ts`), checked
 * against its shared vectors in `test/vectors/match-number.json`.
 */
export function pairingNumber(threadId: string, vid: string): string {
  const digest = createHash("sha256")
    .update(Buffer.concat([Buffer.from(threadId, "utf8"), Buffer.from([0]), Buffer.from(vid, "utf8")]))
    .digest();
  return String(digest.readUInt32BE(0) % 10000).padStart(4, "0");
}

/**
 * The pairing for a grant request on `threadId` from `vid`. Throws unless `vid` is an
 * Ed25519 `did:key` and `threadId` is `urn:uuid:<lower-case v4 UUID>`: anything else
 * makes a link Keyring cannot read.
 */
export function pairingFor(vid: string, threadId: string): Pairing {
  const link = hcpConnectLink({ clientVid: vid, threadId });
  return { vid, threadId, number: pairingNumber(threadId, vid), link, qr: link };
}
