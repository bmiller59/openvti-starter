// A fake VTA that signs task-consent requests the way the real one does (same shape as packages/vta-client/test/consent.test.ts),
// with a DID as long as a real did:webvh so QR sizes are realistic.
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base58 } from "@scure/base";
import { signTrustTask, type Signer } from "@openvtc/trust-tasks-proof";
import { CONSENT_REQUEST, newIdentity } from "@starter/vta-client";

const seed = ed25519.utils.randomSecretKey();
export const VTA = `did:webvh:${"Qm" + "x".repeat(44)}:localhost%3A8100`; // fake SCID, real length
const signer: Signer = { curve: "ed25519", did: VTA, verificationMethod: `${VTA}#key-0`, sign: (h) => ed25519.sign(h, seed) };
const pub = "z" + base58.encode(Uint8Array.from([0xed, 0x01, ...ed25519.getPublicKey(seed)]));
export const vtaDoc = { id: VTA, verificationMethod: [{ id: `${VTA}#key-0`, type: "Multikey", controller: VTA, publicKeyMultibase: pub }], authentication: [`${VTA}#key-0`] };
export const DIGEST = "z" + base58.encode(Uint8Array.from([0x12, 0x20, ...sha256(new TextEncoder().encode("rename my-app"))]));
export const approver = newIdentity();
export const requester = newIdentity();

export function request(over: { recipient?: string; expiresAt?: string } = {}): any {
  return signTrustTask(
    {
      id: `urn:uuid:${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}`, type: CONSENT_REQUEST, issuer: VTA, recipient: over.recipient ?? approver.did, issuedAt: "2026-01-01T00:00:00Z",
      payload: {
        challenge: "ab".repeat(16), taskType: "https://trusttasks.org/spec/vta/contexts/update/1.0", payloadDigest: DIGEST, sideEffects: "mutating",
        requester: requester.did, approverSet: "demo-approvers", minApprovals: 1, excludeRequester: true, effects: [], expiresAt: over.expiresAt ?? "2099-01-01T00:00:00Z",
      },
    } as any,
    signer,
    { proofPurpose: "authentication" },
  );
}
