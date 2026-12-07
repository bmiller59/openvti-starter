// images:after-bump logic (scripts/lib/images-publish.ts): offline, on copies of pins.json; the real files are only read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyRecord, dispatchInputs, identity, publishNeeds, recordLogEntries, recordPlan } from "../lib/images-publish.js";
import type { Pins } from "../pins.js";

const live = readFileSync(new URL("../../pins.json", import.meta.url), "utf8");
const P = (): Pins => JSON.parse(live);
const D1 = "sha256:" + "1".repeat(64), D2 = "sha256:" + "2".repeat(64), D3 = "sha256:" + "3".repeat(64);
// A pinned state with all three digests recorded, independent of the live pin values.
const published = (): Pins => {
  const p = P();
  p.vti.vta.ref = "a".repeat(40); p.vti.vtc.ref = "a".repeat(40); p.messaging.mediator.ref = "c".repeat(40);
  p.images.available = true; p.images.vta.digest = D1; p.images.vtc.digest = D2; p.images.mediator.digest = D3;
  return p;
};
const text = (p: Pins) => JSON.stringify(p, null, 2) + "\n";
const entry = (p: Pins, kind: "vta" | "vtc" | "mediator", digest: string) =>
  ({ kind, image: `${p.images.registry}/${identity(p, kind).name}`, tag: identity(p, kind).ref.slice(0, 8), digest });

test("publishNeeds: nothing when every digest is recorded and no pin moved", () => {
  assert.deepEqual(publishNeeds(published(), published()), []);
  assert.deepEqual(publishNeeds(published(), null), []);
});

test("publishNeeds: a null digest needs publishing, with or without a base", () => {
  const cur = published(); cur.images.vta.digest = null;
  assert.deepEqual(publishNeeds(cur, published()).map((n) => n.kind), ["vta"]);
  assert.deepEqual(publishNeeds(cur, null).map((n) => n.kind), ["vta"]);
});

test("publishNeeds: a moved pin whose digest was left as it was needs publishing (the digest names the old image)", () => {
  const base = published(), cur = published();
  cur.vti.vta.ref = "b".repeat(40); cur.vti.vtc.ref = "b".repeat(40);
  assert.deepEqual(publishNeeds(cur, base).map((n) => n.kind), ["vta", "vtc"]);
  const feat = published(); feat.vti.vta.features += ",extra";
  const n = publishNeeds(feat, base);
  assert.deepEqual(n.map((x) => x.kind), ["vta"]);
  assert.match(n[0].reason, /moved .* still names the old image/);
  // A moved pin with a NEW digest in the same commit is already published.
  cur.images.vta.digest = "sha256:" + "9".repeat(64); cur.images.vtc.digest = "sha256:" + "8".repeat(64);
  assert.deepEqual(publishNeeds(cur, base), []);
});

test("dispatchInputs: one run per image; `all` only when all three need it", () => {
  assert.deepEqual(dispatchInputs([]), []);
  assert.deepEqual(dispatchInputs([{ kind: "vta", reason: "" }, { kind: "vtc", reason: "" }]), ["vta", "vtc"]);
  assert.deepEqual(dispatchInputs([{ kind: "vta", reason: "" }, { kind: "vtc", reason: "" }, { kind: "mediator", reason: "" }]), ["all"]);
});

test("recordPlan: records a matching entry, skips an already-recorded digest", () => {
  const cur = published(); cur.images.vta.digest = null; cur.images.available = false;
  const rp = recordPlan(cur, cur, [entry(cur, "vta", D3), entry(cur, "vtc", D2)]);
  assert.deepEqual(rp.problems, []);
  assert.deepEqual(rp.record.map((r) => [r.kind, r.digest]), [["vta", D3]]);
  assert.match(rp.skipped[0], /vtc: .* already recorded/);
});

test("recordPlan: refuses malformed or foreign entries (the artifact is untrusted)", () => {
  const cur = published();
  const bad = (x: unknown) => recordPlan(cur, cur, x).problems;
  assert.deepEqual(bad({}), ["the digests file is not a JSON array"]);
  assert.match(bad([{ kind: "redis", image: "x", tag: "y", digest: D1 }])[0], /unknown kind/);
  assert.match(bad([{ ...entry(cur, "vta", D1), digest: "sha256:abc; rm -rf /" }])[0], /digest is not/);
  assert.match(bad([{ ...entry(cur, "vta", D3), image: "ghcr.io/someone-else/vta" }])[0], /image is not/);
  assert.match(bad([entry(cur, "vta", D3), entry(cur, "vta", D2)])[0], /reported twice/);
});

test("recordPlan: skips when the pin moved after the run, or the run built another tag", () => {
  const atRun = published(); atRun.images.vta.digest = null;
  const cur = structuredClone(atRun); cur.vti.vta.version = "9.9.9"; // same ref (same tag), other version: not the image the run built
  assert.match(recordPlan(cur, atRun, [entry(atRun, "vta", D3)]).skipped[0], /pin changed after the run/);
  const moved = structuredClone(atRun); moved.vti.vta.ref = "e".repeat(40);
  const rp = recordPlan(moved, atRun, [entry(atRun, "vta", D3)]);
  assert.deepEqual(rp.record, []);
  assert.match(rp.skipped[0], /built tag aaaaaaaa, the pin is now eeeeeeee/);
});

test("applyRecord: writes only the digest, available (once all three are set) and why; never sets available false", () => {
  const before = published(); before.images.vta.digest = null; before.images.vtc.digest = null; before.images.available = false;
  const t0 = text(before);
  const one = applyRecord(t0, [entry(before, "vta", D3)], "123", "2030-01-02");
  const p1 = JSON.parse(one) as Pins;
  assert.equal(p1.images.vta.digest, D3);
  assert.equal(p1.images.vtc.digest, null);
  assert.equal(p1.images.available, false, "vtc has no digest yet");
  assert.match(p1.images.why, /run 123 \(vta aaaaaaaa\).*available stays as it was/);
  const two = JSON.parse(applyRecord(one, [entry(before, "vtc", D2)], "124", "2030-01-02")) as Pins;
  assert.equal(two.images.available, true);
  assert.match(two.images.why, /All three digests are recorded/);
  // Everything outside images.{vta,vtc}.digest, available and why is byte-for-byte the same.
  const strip = (p: Pins) => { const c = structuredClone(p) as any; delete c.images; return JSON.stringify(c); };
  assert.equal(strip(two), strip(before));
  assert.equal(JSON.stringify(two.images.verify), JSON.stringify(before.images.verify));
  // The live file's formatting (the inline platforms array) survives: only the changed lines differ.
  const lp = JSON.parse(live) as Pins;
  const changed = applyRecord(live, [{ kind: "vta", image: "", tag: "", digest: D1 }], "5", "2030-01-02").split("\n");
  const orig = live.split("\n");
  assert.equal(changed.length, orig.length);
  const diff = orig.map((l, i) => (l === changed[i] ? null : i)).filter((i) => i !== null);
  assert.equal(diff.length, lp.images.vta.digest === D1 ? 1 : 2, "only why and the vta digest lines change");
});

test("applyRecord: rejects a non-numeric run id", () => {
  const p = published();
  assert.throws(() => applyRecord(text(p), [entry(p, "vta", D3)], "1; echo", "2030-01-02"), /run id/);
});

test("recordLogEntries: one line per image, names the run, the tag and the digest", () => {
  const p = published();
  const [l] = recordLogEntries([entry(p, "vta", D1)], "77", "2030-01-02", true);
  assert.match(l, /^- \*\*2030-01-02\*\* · Published: `images\.yml` run 77 pushed `ghcr\.io\/[^`]+\/vta:aaaaaaaa`, index digest `sha256:1{64}`\./);
  assert.match(l, /`images\.available` is `true`/);
});
