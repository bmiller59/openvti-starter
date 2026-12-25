// After a pin bump: which images need publishing, and recording the digests a publish run reported.
// Pure functions (no network, no git, no files) so the logic is unit-tested; scripts/images-publish.ts is the CLI and the
// two workflows (.github/workflows/images-publish.yml, images-record.yml) call it. docs/IMAGES.md#when-pins-advance.
import type { Pins } from "../pins.js";
import { validatePins } from "./pins-update.js";

export const KINDS = ["vta", "vtc", "mediator"] as const;
export type Kind = (typeof KINDS)[number];
const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** What an image is built from: a recorded digest belongs to exactly this. */
export interface Identity { name: string; ref: string; version: string; features: string }
export function identity(p: Pins, k: Kind): Identity {
  if (k === "mediator") {
    const m = p.messaging.mediator;
    return { name: m.image, ref: m.ref, version: m.version, features: m.features };
  }
  const v = p.vti[k];
  return { name: v.image, ref: v.ref, version: v.version, features: v.features ?? "" };
}
const sameIdentity = (a: Identity, b: Identity) => a.name === b.name && a.ref === b.ref && a.version === b.version && a.features === b.features;
const describe = (i: Identity) => `${i.version}-${i.ref.slice(0, 8)}${i.features ? ` [${i.features}]` : ""}`;

export interface Need { kind: Kind; reason: string }

/**
 * The images that have no published image for their current pin: the digest is null, or the pin (ref, version, features or
 * image name) changed since `base` while the digest stayed the same (so it names the image of the old pin).
 * `base` is pins.json before the change; null when unknown (then only a null digest counts).
 */
export function publishNeeds(cur: Pins, base: Pins | null): Need[] {
  const out: Need[] = [];
  for (const k of KINDS) {
    const now = identity(cur, k);
    const digest = cur.images[k]?.digest ?? null;
    if (!digest) { out.push({ kind: k, reason: `images.${k}.digest is null (pin ${describe(now)})` }); continue; }
    if (!base) continue;
    const was = identity(base, k);
    if (!sameIdentity(was, now) && (base.images[k]?.digest ?? null) === digest) {
      out.push({ kind: k, reason: `the ${k} pin moved (${describe(was)} -> ${describe(now)}) but images.${k}.digest still names the old image` });
    }
  }
  return out;
}

/**
 * The `images` input of each images.yml run to dispatch. One run per image, never `all` unless all three need it: a rebuild
 * of an image whose pin did not move would push a new digest under the same tag.
 */
export const dispatchInputs = (needs: Need[]): string[] => (needs.length === KINDS.length ? ["all"] : needs.map((n) => n.kind));

/** One entry of the images-digests artifact images.yml uploads (its `digests` job). Untrusted input: validated below. */
export interface Published { kind: Kind; image: string; tag: string; digest: string }
export interface RecordPlan { record: Published[]; skipped: string[]; problems: string[] }

/**
 * Which reported digests to write into pins.json. `cur` is pins.json on the branch the record goes to; `atRun` is pins.json at
 * the commit the publish run built from. A digest is recorded only when the image name and tag are exactly what images.yml
 * makes for the current pin, the pin did not move between the run and now, and the digest differs from the recorded one.
 */
export function recordPlan(cur: Pins, atRun: Pins, reported: unknown): RecordPlan {
  const record: Published[] = [], skipped: string[] = [], problems: string[] = [];
  if (!Array.isArray(reported)) return { record, skipped, problems: ["the digests file is not a JSON array"] };
  const registry = cur.images.registry.replace(/\/$/, "");
  const seen = new Set<string>();
  for (const [i, e] of reported.entries()) {
    const o = e as Record<string, unknown> | null;
    const kind = o?.kind;
    if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) { problems.push(`entry ${i}: unknown kind`); continue; }
    const k = kind as Kind;
    if (seen.has(k)) { problems.push(`entry ${i}: ${k} reported twice`); continue; }
    seen.add(k);
    const now = identity(cur, k);
    const wantImage = `${registry}/${now.name}`, wantTag = now.ref.slice(0, 8);
    if (typeof o!.digest !== "string" || !DIGEST.test(o!.digest)) { problems.push(`${k}: digest is not sha256:<64 hex>`); continue; }
    if (o!.image !== wantImage) { problems.push(`${k}: image is not ${wantImage} (images.registry and the pin)`); continue; }
    if (o!.tag !== wantTag) { skipped.push(`${k}: the run built tag ${String(o!.tag).slice(0, 20)}, the pin is now ${wantTag}; not recorded`); continue; }
    if (!sameIdentity(identity(atRun, k), now)) { skipped.push(`${k}: the pin changed after the run (${describe(identity(atRun, k))} -> ${describe(now)}); not recorded`); continue; }
    if (cur.images[k]?.digest === o!.digest) { skipped.push(`${k}: ${o!.digest} is already recorded`); continue; }
    record.push({ kind: k, image: wantImage, tag: wantTag, digest: o!.digest });
  }
  return { record, skipped, problems };
}

/** Replace the first `"key": <value>` inside the top-level "images" block, after an optional nested anchor. */
function setInImages(text: string, anchor: string | null, key: string, value: string): string {
  const start = text.search(/\n {2}"images": \{/);
  if (start < 0) throw new Error('pins.json: the top-level "images" block was not found');
  let from = start;
  if (anchor) {
    const re = new RegExp(`\\n {4}"${anchor}": \\{`, "g");
    re.lastIndex = start;
    const m = re.exec(text);
    if (!m) throw new Error(`pins.json: images.${anchor} not found`);
    from = m.index;
  }
  const re = new RegExp(`("${key}"\\s*:\\s*)(null|true|false|"(?:[^"\\\\]|\\\\.)*")`, "y");
  for (let i = from; i < text.length; i++) {
    if (text[i] !== '"') continue;
    re.lastIndex = i;
    const m = re.exec(text);
    if (m) return text.slice(0, i) + m[1] + value + text.slice(i + m[0].length);
  }
  throw new Error(`pins.json: images${anchor ? "." + anchor : ""}.${key} not found`);
}

/**
 * Rewrite pins.json text for the digests to record, touching only images.<kind>.digest, images.available (set true once all
 * three digests are recorded, never set false here) and images.why. The result is re-validated and must differ from the
 * input in exactly those fields.
 */
export function applyRecord(text: string, rec: Published[], runId: string, today: string): string {
  if (!/^\d+$/.test(runId)) throw new Error("the run id must be a number");
  let t = text;
  for (const r of rec) t = setInImages(t, r.kind, "digest", JSON.stringify(r.digest));
  const after = JSON.parse(t) as Pins;
  const all = KINDS.every((k) => after.images[k]?.digest);
  if (all && after.images.available !== true) t = setInImages(t, null, "available", "true");
  const what = rec.map((r) => `${r.kind} ${r.tag}`).join(", ");
  const why = `Published by images.yml run ${runId} (${what}), checked by the images-record workflow and recorded on ${today}. ` +
    (all ? "All three digests are recorded. " : "Not every image has a digest yet, so available stays as it was. ") +
    "Set false to make IMAGES=auto build locally and never pull (docs/IMAGES.md).";
  t = setInImages(t, null, "why", JSON.stringify(why));
  const bad = validatePins(JSON.parse(t));
  if (bad.length) throw new Error(`the rewritten pins.json would be invalid: ${bad.join("; ")}`);
  // Nothing else may change.
  const before = JSON.parse(text) as Pins, got = JSON.parse(t) as Pins;
  const expect = structuredClone(before);
  for (const r of rec) expect.images[r.kind].digest = r.digest;
  expect.images.available = got.images.available;
  expect.images.why = why;
  if (JSON.stringify(expect) !== JSON.stringify(got)) throw new Error("internal: the rewrite changed more than the digests, available and why");
  return t;
}

/** One PINS_LOG.md entry per recorded image. */
export const recordLogEntries = (rec: Published[], runId: string, today: string, availableNow: boolean): string[] =>
  rec.map((r) => `- **${today}** · Published: \`images.yml\` run ${runId} pushed \`${r.image}:${r.tag}\`, index digest \`${r.digest}\`. ` +
    `Checked by the images-record workflow and recorded in \`pins.json\` \`images.${r.kind}.digest\`; ` +
    `\`images.available\` is ${availableNow ? "`true`" : "unchanged (not every image has a digest yet)"}. No pin advanced.`);
