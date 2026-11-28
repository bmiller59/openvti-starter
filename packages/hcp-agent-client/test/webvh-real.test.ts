// Real-world did:webvh logs run through the resolver: the published vectors of the
// library the VTA writes its logs with (didwebvh-rs), of the did:webvh test suite
// and of the webvh hosting service (test/vectors/webvh, vendored unmodified, with
// their provenance in its SOURCE.json), and a log in the shape a VTA publishes,
// built from the spec in vta-log.ts. Every log a VTA would serve must resolve; the
// rest are refused for the reason named here.
// Hermetic: the files are read from disk; no network.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkDidWebvhEntries, didWebvhEntryHash, didWebvhResolver, didWebvhUrl, resolveDidWebvhLog } from "../src/index.js";
import { vtaShapedLog } from "./vta-log.js";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "vectors", "webvh");
const SOURCE = JSON.parse(readFileSync(join(DIR, "SOURCE.json"), "utf8")) as { sources: { name: string; files: Record<string, string> }[] };

type Entry = Record<string, any>;
const read = (file: string) => readFileSync(join(DIR, file), "utf8");
const entries = (file: string): Entry[] => read(file).trim().split("\n").map((l) => JSON.parse(l) as Entry);
const didOf = (file: string): string => entries(file).at(-1)!.state.id;
/** The witness file published beside a log, if there is one. */
function witnessFor(file: string): string | undefined {
  const beside = join(dirname(file), "did-witness.json");
  const named = file.replace(/did-([^/]+)\.jsonl$/, "did-witness-$1.json");
  for (const w of [beside, named]) if (w !== file && existsSync(join(DIR, w))) return read(w);
  return undefined;
}

// Every vendored log, and what the resolver must do with it: resolve it (to its last entry), or refuse it, and why.
const EXPECTED: Record<string, "resolves" | { refused: RegExp; why: string }> = {
  "didwebvh-rs/first_log_entry_good.jsonl": "resolves",
  "didwebvh-rs/first_log_entry_verify_full.jsonl": "resolves",
  "didwebvh-rs/pre-1_0-spec.jsonl": "resolves",
  "didwebvh-rs/did-generate_history.jsonl": "resolves",
  "didwebvh-rs/first_log_entry_verify_tampered.jsonl": { refused: /hash chain is broken at entry 1/, why: "the vector is a tampered entry (a negative vector upstream too)" },
  "didwebvh-rs/plain_rotation_no_prerotation.jsonl": {
    refused: /hash chain is broken at entry 2/,
    why: "its entry 2 hash is not computed from entry 1's versionId, as the spec's entry hash requires (didwebvh-rs ignores the same vector for that reason), and its versionTimes do not increase",
  },
  "didwebvh-test-suite/basic-create/did.jsonl": "resolves",
  "didwebvh-test-suite/basic-update/did.jsonl": "resolves",
  "didwebvh-test-suite/key-rotation/did.jsonl": "resolves",
  "didwebvh-test-suite/multi-update/did.jsonl": "resolves",
  "didwebvh-test-suite/multiple-update-keys/did.jsonl": "resolves",
  "didwebvh-test-suite/portable/did.jsonl": "resolves",
  "didwebvh-test-suite/portable-move/did.jsonl": "resolves",
  "didwebvh-test-suite/pre-rotation/did.jsonl": "resolves",
  "didwebvh-test-suite/pre-rotation-consume/did.jsonl": "resolves",
  "didwebvh-test-suite/services/did.jsonl": "resolves",
  "didwebvh-test-suite/witness-threshold/did.jsonl": "resolves",
  "didwebvh-test-suite/deactivate/did.jsonl": { refused: /is deactivated/, why: "a deactivated DID is refused by design" },
  "didwebvh-test-suite/witness-update/did.jsonl": {
    refused: /Witness threshold not met for version 2-/,
    why: "the library applies entry 1's witness rule (2 of 2) to entry 2, which lowers it to 1 of 1 and carries one witness proof; the suite expects it to resolve. Not one of the resolver's own checks: they pass (asserted below)",
  },
  "affinidi-webvh-service/chain_simple.jsonl": "resolves",
  "affinidi-webvh-service/chain_prerotation.jsonl": "resolves",
  "affinidi-webvh-service/chain_deactivated.jsonl": { refused: /is deactivated/, why: "a deactivated DID is refused by design" },
  "affinidi-webvh-service/chain_witnessed.jsonl": { refused: /Witness threshold not met/, why: "it names a witness and no did-witness.json is vendored with it: no witness proofs means none" },
};

test("the vendored logs are the files SOURCE.json names, unmodified", () => {
  const named = SOURCE.sources.flatMap((s) => Object.entries(s.files));
  for (const [file, sha] of named) assert.equal(createHash("sha256").update(readFileSync(join(DIR, file))).digest("hex"), sha, file);
  const logs = named.map(([f]) => f).filter((f) => f.endsWith(".jsonl")).sort();
  assert.deepEqual(logs, Object.keys(EXPECTED).sort());
});

for (const [file, expected] of Object.entries(EXPECTED)) {
  test(`${file}: ${expected === "resolves" ? "resolves" : `refused (${expected.why})`}`, async () => {
    const did = didOf(file);
    const run = () => resolveDidWebvhLog(did, read(file), witnessFor(file));
    if (expected === "resolves") {
      const doc = await run();
      assert.equal(doc.id, did);
      // The keys are the last entry's (the library adds the spec's implicit #files and #whois services).
      assert.deepEqual(doc.verificationMethod, entries(file).at(-1)!.state.verificationMethod);
    } else {
      await assert.rejects(run, expected.refused);
    }
  });
}

test("the library-only refusals pass the resolver's own entry checks", () => {
  for (const file of ["didwebvh-test-suite/witness-update/did.jsonl", "didwebvh-test-suite/deactivate/did.jsonl", "affinidi-webvh-service/chain_witnessed.jsonl"]) {
    assert.doesNotThrow(() => checkDidWebvhEntries(entries(file)), file);
  }
});

test("a VTA-shaped log (create, then a TSP update that rotates the update key under pre-rotation) resolves to its last entry", async () => {
  const { did, entries: log, text } = vtaShapedLog();
  const doc = await resolveDidWebvhLog(did, text);
  assert.equal(doc.id, did);
  assert.deepEqual(doc.verificationMethod, log.at(-1)!.state.verificationMethod);
  assert.ok(doc.service?.some((s) => s.type === "TSPTransport"));
});

test("a VTA's update entry is hashed from the previous versionId, not from the {SCID} placeholder", () => {
  const [first, second] = vtaShapedLog().entries as [Entry, Entry];
  assert.equal(first.parameters.method, "did:webvh:1.0");
  assert.equal(didWebvhEntryHash(first, first.parameters.scid), first.versionId.split("-")[1]);
  assert.equal(didWebvhEntryHash(second, first.versionId), second.versionId.split("-")[1]);
  assert.notEqual(didWebvhEntryHash(second, "{SCID}"), second.versionId.split("-")[1]);
  // The update rotated the update key under pre-rotation, and the resolved document is the second entry's state.
  assert.notDeepEqual(second.parameters.updateKeys, first.parameters.updateKeys);
  assert.ok(Array.isArray(second.parameters.nextKeyHashes));
});

test("a VTA's log resolves through didWebvhResolver from where its DID says it lives", async () => {
  const { did, text } = vtaShapedLog();
  const urls: string[] = [];
  const resolve = didWebvhResolver(async (url) => {
    urls.push(url);
    return url === didWebvhUrl(did) ? text : undefined;
  });
  const doc = await resolve(did);
  assert.equal(doc.id, did);
  assert.deepEqual(urls, ["https://localhost:8100/.well-known/did.jsonl", "https://localhost:8100/.well-known/did-witness.json"]);
});
