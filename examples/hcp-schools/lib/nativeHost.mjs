/**
 * What the site hands the developer kit's HCP library to run as a real client (`@vta-developer-kit/hcp`): the client's
 * own identity, a sealed store for the grants it keeps across a restart, the DID resolver, and the DIDComm leg through
 * the VTA's mediator. All of it lives in one folder (HCP_SITE_IDENTITY) that is private to the site.
 *
 * The folder holds: `identity.seed` (the client's key, 32 random bytes), `seal.key` (the key the grant records are
 * sealed under) and `sessions.json` (the sealed records: grants, and the VTA a grant came from). Files are mode 0600.
 * Seed and seal key sit beside the records they protect, because a container has no keychain: the seal stops a copied
 * `sessions.json` from opening on its own, not a reader of the whole folder. Demo only.
 *
 * Not run against a real VTA, mediator or phone from this repository: see docs/hcp-step-5-run-book.md.
 *
 * @module examples/hcp-schools/lib/nativeHost
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const LAST_VTA = "site:last-vta";

/** A 32-byte secret kept in `file` (created, mode 0600, when missing). */
function keptBytes(file) {
  if (existsSync(file)) {
    const b = readFileSync(file);
    if (b.length !== 32) throw new Error(`${path.basename(file)} must be 32 bytes`);
    return new Uint8Array(b);
  }
  const b = randomBytes(32);
  writeFileSync(file, b, { mode: 0o600 });
  chmodSync(file, 0o600);
  return new Uint8Array(b);
}

/**
 * The library's client, over `dir`. `kit` is the imported `@vta-developer-kit/hcp` (or a stand-in);
 * `resolver` has `resolve(did, options)` as `@openvtc/vti-didcomm-js`'s `createResolver()` does;
 * `netPolicy` is the library's egress policy for the mediator and DID resolution (default: https and wss, public hosts).
 */
export function createNativeHost({ kit, dir, resolver, netPolicy, connectImpl }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const identity = kit.createIdentity(keptBytes(path.join(dir, "identity.seed")));
  const records = kit.RecordStore.file(dir).withSealKey(new kit.SealKey(keptBytes(path.join(dir, "seal.key"))));
  const client = new kit.HcpKitClient({
    identity,
    records,
    legs: ["didcomm"],
    resolveDid: async (did) => (await resolver.resolve(did, netPolicy ? { netPolicy } : undefined)).didDocument,
    connect: kit.didcommConnector({ identity, ...(netPolicy ? { netPolicy } : {}), ...(connectImpl ? { connectImpl } : {}) }),
  });
  return {
    client,
    identity,
    /** The VTA a grant came from, kept sealed so a restart can find the grant: null when none. */
    lastVta() {
      try {
        const b = records.get(LAST_VTA);
        return b ? b.toString("utf8") : null;
      } catch {
        return null;
      }
    },
    rememberVta(did) {
      try {
        records.put(LAST_VTA, Buffer.from(did, "utf8"));
      } catch {
        // Not kept: a restart then means connecting again.
      }
    },
    forgetVta() {
      records.remove(LAST_VTA);
    },
  };
}
