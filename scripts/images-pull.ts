// Pull the prebuilt images pinned in pins.json (docs/IMAGES.md). While pins.json images.available is false
// this explains how to build locally and does nothing, unless IMAGES=registry is set (you have access to the packages).
//   After a pull (or when the image is already here) the verified image is tagged <name>:<ref8> and <name>:<version>-<ref8>
//   (scripts/lib/image-tags.ts); never :local, which is reserved for images:build.
//   npm run images:pull [vta|vtc|mediator|oidc-provider|did-host|all] [--check] [--force] [--by-digest]
//   all = vta + vtc + mediator (unlike images:build, pulling the mediator is cheap); oidc-provider and did-host (opt-in) only when named
//   --check  report what is present and what would be pulled; no network, nothing changed
//   --force  pull even if the image is already here (refreshes a tag), and move local tags even when a container uses them
//            (without it a tag whose image any container uses is left alone and reported; the digest reference works regardless)
//   --by-digest  pull only by the digest pinned in pins.json; refuse (pull nothing) if the pin records none.
//            Without it, a pin with a digest is pulled by digest anyway, and one without falls back to the tag with a warning.
//   After pulling, check it: npm run images:verify (docs/VERIFY.md)
// IMAGES=local makes this a no-op; IMAGE_REGISTRY=host/org pulls from another registry.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { die } from "./env.js";
import { currentMode, friendlyPullError, IMAGE_KINDS, imagesAvailable, imageSpecs, imageStatus, kindArg, kindFromArg, pullUnavailableMessage, NO_DIGEST_WARNING, pullTarget, realDocker, type ImageKind } from "./lib/images.js";
import { realTagger, tagVerified } from "./lib/image-tags.js";
import { pins } from "./pins.js";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const which = args.find((a) => !a.startsWith("--")) ?? "all";
for (const f of flags) if (f !== "--check" && f !== "--force" && f !== "--by-digest") die(`unknown option ${f}. usage: npm run images:pull [vta|vtc|mediator|oidc-provider|did-host|all] [--check] [--force] [--by-digest]`);
if (which !== "all" && !kindFromArg(which)) die("usage: npm run images:pull [vta|vtc|mediator|oidc-provider|did-host|all] [--check] [--force] [--by-digest]");
const kinds: readonly ImageKind[] = which === "all" ? IMAGE_KINDS : [kindFromArg(which)!];

let mode;
let specs: ReturnType<typeof imageSpecs>;
try {
  mode = currentMode();
  specs = imageSpecs(pins(), process.env.IMAGE_REGISTRY);
} catch (e) {
  die((e as Error).message);
}

const available = imagesAvailable(pins());
if (flags.has("--check")) {
  if (!available && mode !== "registry") console.log("Prebuilt images are not available yet; showing what a local build would use.");
  for (const r of imageStatus(specs, realDocker, mode, kinds, {}, available)) {
    console.log(`${r.kind.padEnd(9)} ${r.state.padEnd(9)} ${r.ref}${r.source ? `  (${r.source})` : ""}${r.fix && r.state !== "ready" ? `\n          ${r.fix}` : ""}`);
  }
  process.exit(0);
}
if (mode === "local") {
  console.log("IMAGES=local: building locally is selected, nothing to pull (unset IMAGES to use prebuilt images).");
  process.exit(0);
}
if (!available && mode !== "registry") {
  console.log(pullUnavailableMessage(specs, kinds, pins().images.why));
  process.exit(0);
}
if (!available) console.log("IMAGES=registry: trying the registry although prebuilt images are not generally available (you need access; docker login ghcr.io).\n");
if (spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], { stdio: "ignore", timeout: 30_000 }).status !== 0) {
  die("Docker is not running or not reachable. Start Docker and try again.");
}

const byDigest = flags.has("--by-digest");
const refused = kinds.map((k) => pullTarget(specs[k], byDigest)).flatMap((t) => (t.ok ? [] : [t.message]));
if (refused.length) die(refused.join("\n"));

const failed: string[] = [];
/**
 * Give the pulled image its canonical local tags (<name>:<ref8>, <name>:<version>-<ref8>), also when it was already here, so
 * an image pulled before this existed (the mediator) gets them without a new pull. See tagVerified.
 */
function tagLocally(kind: ImageKind, ref: string): boolean {
  const t = tagVerified(specs[kind], ref, { ...realTagger, force: flags.has("--force") });
  for (const m of t.skipped ?? []) console.warn(`${kind}: ${m}`); // left alone on purpose: not an error, the pinned digest reference is what up and images:verify use
  if (t.tagged.length) console.log(`${kind}: tagged ${t.tagged.join(", ")}`);
  else if (t.message) (t.ok ? console.warn : console.error)(`${kind}: ${t.message}.`);
  return t.ok;
}

for (const kind of kinds) {
  const spec = specs[kind];
  const target = pullTarget(spec, byDigest);
  if (!target.ok) continue;
  if (!flags.has("--force") && realDocker.has(target.ref)) {
    console.log(`${kind}: ${target.ref} is already here (--force to pull again)`);
    if (!tagLocally(kind, target.ref)) failed.push(kind);
    continue;
  }
  console.log(`${kind}: pulling ${target.ref}`);
  if (target.byTag) console.warn(`  WARNING: ${NO_DIGEST_WARNING}`);
  const r = realDocker.pull(target.ref);
  if (!r.ok) {
    console.error(`${friendlyPullError(r.stderr, target.ref)}\n${r.stderr.trim().split("\n").slice(-3).join("\n")}`);
    failed.push(kind);
    continue;
  }
  const digests = spawnSync("docker", ["image", "inspect", target.ref, "--format", "{{range .RepoDigests}}{{println .}}{{end}}"], { encoding: "utf8" }).stdout.trim();
  console.log(`${kind}: ok${digests ? `\n  ${digests.split("\n").join("\n  ")}` : ""}${spec.digest ? "" : "\n  (pins.json records no digest for this image yet: it was pulled by tag, so it is NOT verified)"}`);
  if (spec.digest && !digests.split("\n").includes(`${spec.repo}@${spec.digest}`)) {
    console.error(`${kind}: the pulled image does not report the pinned digest ${spec.digest}. Do not use it.`);
    failed.push(kind);
    continue;
  }
  if (!tagLocally(kind, target.ref)) failed.push(kind);
}
if (failed.length) {
  console.error(`\nnot pulled: ${failed.join(", ")}. You can still build locally and run with IMAGES=local:\n${failed.map((k) => `  ${specs[k as ImageKind].buildCmd}`).join("\n")}`);
  process.exit(1);
}

console.log("\nCheck what you pulled: npm run images:verify (docs/VERIFY.md)");
