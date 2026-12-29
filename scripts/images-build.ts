// Build the VTA, VTC and/or mediator image, each from its own ref pinned in pins.json
// (the releases come from different commits and repositories).
//   npm run images:build [vta|vtc|mediator|all|needed]   (`all` is vta + vtc; the mediator is only for MODE=tunnel)
//   npm run setup [-- --tunnel] [--no-vtc]   = images:build needed: builds only what the mode needs and is not built yet
//                                (local: vta + vtc; --tunnel / MODE=tunnel: + mediator; --no-vtc / WITH_VTC=0 leaves the VTC out),
//                                one after the other, with the time each took and a memory warning up front. Prebuilt images are
//                                published (pins.json images.available; `npm run images:pull`), so this is the fallback path.
// VTI_PATH   a verifiable-trust-infrastructure checkout (default ../verifiable-trust-infrastructure);
//            each pinned ref is exported with `git archive`, so its working tree is never used.
// VTI_LOCAL=1 build the checkout's working tree instead (development; the image is tagged :local only).
// --clone   clone the VTI checkout (and fetch its tags) if it is missing, without asking. Without it a terminal is asked; a pipe or CI gets the commands printed.
// TMPDIR     where the exported source goes (default the OS temp dir; use /var/tmp/<name> for heavy runs).
// CONTAINER_ENGINE=podman  build with podman instead of docker (the same --memory / --cpus limits are passed to `podman build` as memory, memory-swap and a CPU quota; rootless podman usually cannot delegate cpuset).
// --memory 8g / --cpus 4 / --no-limits (or BUILD_MEMORY / BUILD_CPUS / BUILD_LIMITS=0 in the environment or .env): the builds run on a capped,
//            low-priority buildx builder, default half the engine's RAM (6g to 12g, raised to 18g for the VTA when the engine has 20 GB or more; memory-swap 2x when the host has swap), a quarter of the cores (at least 2 from 4 cores), pinned (scripts/lib/build-limits.ts).
// --force    build despite the preflight refusal (free disk on Docker's data root < 10 GB, or engine memory < 4 GB); warnings never block.
//            Also moves a tag that a container uses; without it such a build is refused up front (scripts/lib/image-guard.ts).
// Labels: the same provenance labels the published images carry (pinned ref, upstream source, Dockerfile sha256,
//         features, build-origin=local); `npm run images:verify --local` and `images:compare` read them (docs/VERIFY.md).
// Tags: <image>:<ref8>, <image>:<version>-<ref8> and <image>:local (what compose defaults to); scripts/lib/image-tags.ts.
// The exported source directory is removed even when you interrupt the build. Older builds stay as superseded images: `npm run clean` lists and removes them.
import "./lib/cli.js";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onSignalKill, removeTempDir, trackedTempDir } from "./lib/tmpdirs.js";
import { supersededHintNow } from "./lib/clean-real.js";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { die, env, modeInfo, vtcChoice } from "./env.js";
import { parseModeFlags } from "./lib/modes.js";
import { imagesToBuild } from "./lib/doctor.js";
import { BUILD_ESTIMATE, formatElapsed, setupIntro } from "./lib/build-help.js";
import { buildLabels, imageSpecs, labelArgs, realDocker, type ImageKind } from "./lib/images.js";
import { missingCheckoutMessage, missingRefMessage, parseBuildArgs } from "./lib/build-help.js";
import { confirm } from "./lib/prompt.js";
import { MEDIATOR_BUILD_NOTICE, memoryWarning } from "./lib/tunnel.js";
import { localRefs } from "./lib/image-tags.js";
import { buildTagConflicts, realQuery } from "./lib/image-guard.js";
import { pins } from "./pins.js";
import { buildPreflight, cargoJobsFromEnv, ensureBuilder, withCargoJobs, limitedBuildArgv, limitsFromEnv, limitsNote, parseLimitFlags } from "./lib/build-limits.js";
import { effectiveCores, realResources } from "./lib/host-resources.js";

const limitFlags = parseLimitFlags(process.argv.slice(2));
if (limitFlags.error) die(limitFlags.error);
const flags = parseModeFlags(limitFlags.rest);
if (flags.error) die(flags.error);
const { which, clone } = parseBuildArgs(flags.rest);
if (!["vta", "vtc", "mediator", "oidc-provider", "did-host", "all", "needed"].includes(which)) die("usage: npm run images:build [vta|vtc|mediator|oidc-provider|did-host|all|needed] [--clone] [--memory 8g] [--cpus 4] [--no-limits] [--force]   (npm run setup = needed; mode flags --local/--tunnel/--no-vtc apply to `needed`)");
if (flags.mode) process.env.MODE = flags.mode;
if (flags.vtc !== undefined) process.env.WITH_VTC = flags.vtc ? "1" : "0";
const vti = pins().vti;
let limits: ReturnType<typeof limitsFromEnv>;
// CONTAINER_ENGINE=podman builds with podman (rootless, no docker access needed, e.g. on a shared build server). The memory/CPU
// caps then come from the caller (systemd-run / cgroup), so the buildx builder is not used.
const engine = process.env.CONTAINER_ENGINE ?? "docker";
const res = realResources(engine === "docker");
/** `docker build <args>`, niced and (unless BUILD_LIMITS=0) run in the memory/CPU-capped builder. */
const dockerBuild = async (args: string[]) => {
  const [cmd, ...rest] = engine === "docker" ? limitedBuildArgv(limits, args) : ["nice", "-n", "10", engine, "build", ...(limits ? ["--memory", limits.memory, "--memory-swap", limits.memorySwap ?? limits.memory, "--cpu-period", "100000", "--cpu-quota", String(Math.round(limits.cpus * 100000))] : []), ...args];
  // Async (not spawnSync) so SIGINT/SIGTERM reach our handler while the build runs: it stops the build and removes the export directory (lib/tmpdirs.ts).
  const child = spawn(cmd, rest, { stdio: "inherit" });
  onSignalKill(() => child.kill("SIGTERM"));
  const status = await new Promise<number | null>((done) => { child.on("error", () => done(null)); child.on("close", (code) => done(code)); });
  onSignalKill(undefined);
  if (status !== 0) die(`\`${cmd} ${rest.join(" ")}\` failed (exit ${status}).`);
};
const repo = resolve(process.env.VTI_PATH ?? "../verifiable-trust-infrastructure");
const local = process.env.VTI_LOCAL === "1";
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const sh = (cmd: string, args: string[], opts: object = {}) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) die(`\`${cmd} ${args.join(" ")}\` failed (exit ${r.status}).`);
};

function availKb(): number | undefined {
  try {
    const n = Number(/MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))?.[1]);
    return n && !Number.isNaN(n) ? n : undefined;
  } catch { return undefined; /* not Linux */ }
}

async function buildMediator(): Promise<void> {
  const m = pins().messaging.mediator;
  const short = m.ref.slice(0, 8);
  console.log(MEDIATOR_BUILD_NOTICE);
  const warn = memoryWarning(availKb(), 8);
  if (warn) console.warn(`WARNING: ${warn}`);
  const tags = localRefs({ name: m.image, version: m.version, ref: m.ref }, { local: true });
  const dockerfile = resolve("docker/mediator.Dockerfile");
  const labels = labelArgs(buildLabels("mediator", pins(), { dockerfileSha256: sha256(dockerfile) }));
  guardTags(tags);
  console.log(`building ${tags.join(", ")} from ${m.repo} @ ${m.ref} (mediator ${m.version}, features ${m.features})`);
  await dockerBuild(["-f", dockerfile, "--build-arg", `MEDIATOR_REF=${m.ref}`, "--build-arg", `FEATURES=${m.features}`, ...labels, ...tags.flatMap((t) => ["-t", t]), resolve("docker")]);
}

/** Never rewrite a tag that a container (any project, running or stopped) uses, unless --force. Fails before the build starts. */
function guardTags(tags: string[]): void {
  if (limitFlags.force) return;
  const c = buildTagConflicts(realQuery, tags);
  if (c.length) die(`${c.join("\n")}\nNothing was built.`);
}

/** The VTA and VTC are built from a checkout of the upstream repository. Offer the clone, never do it unasked. */
async function ensureCheckout(ref: string, tag: string): Promise<void> {
  if (local) return;
  const isRepo = existsSync(repo) && spawnSync("git", ["-C", repo, "rev-parse", "--git-dir"], { stdio: "ignore" }).status === 0;
  if (!isRepo) {
    const message = missingCheckoutMessage({ dir: repo, repoUrl: vti.repo, explicitPath: Boolean(process.env.VTI_PATH) });
    if (existsSync(repo)) die(`${repo} exists but is not a git checkout. Move it away or set VTI_PATH.`);
    if (!clone && !(await confirm(`\n${message}\n\nClone it now (a few hundred MB)?`))) die(message);
    sh("git", ["clone", vti.repo, repo]);
    sh("git", ["-C", repo, "fetch", "--tags", "origin"]);
  }
  if (spawnSync("git", ["-C", repo, "cat-file", "-e", `${ref}^{commit}`]).status !== 0) {
    const message = missingRefMessage({ dir: repo, ref, tag });
    if (!clone && !(await confirm(`\n${message}\n\nRun that fetch now?`))) die(message);
    sh("git", ["-C", repo, "fetch", "--tags", "origin"]);
    if (spawnSync("git", ["-C", repo, "cat-file", "-e", `${ref}^{commit}`]).status !== 0) die(missingRefMessage({ dir: repo, ref, tag }));
  }
}

async function buildOne(name: "vta" | "vtc"): Promise<void> {
  const { image, ref, tag } = vti[name];
  const short = ref.slice(0, 8);
  let ctx = repo;
  let tmp = "";
  if (!local) {
    await ensureCheckout(ref, tag);
    tmp = trackedTempDir(process.env.TMPDIR ?? tmpdir(), "vti-"); // removed on any exit, including Ctrl-C
    sh("sh", ["-c", `git -C '${repo}' archive ${ref} | tar -x -C '${tmp}'`]);
    ctx = tmp;
  }
  try {
    const tags = local ? [`${image}:local`] : localRefs({ name: image, version: vti[name].version, ref }, { local: true });
    const file = name === "vta" ? join(ctx, "Dockerfile") : resolve("docker/vtc.Dockerfile");
    guardTags(tags);
    console.log(`building ${tags.join(", ")} from ${local ? `${repo} (working tree)` : `${tag} ${ref}`}`);
    // The VTA needs `tsp` for MODE=tunnel and the VTI Dockerfile's default feature list lacks it (pins.json vta.features).
    const features = name === "vta" && vti.vta.features ? ["--build-arg", `FEATURES=${vti.vta.features}`] : [];
    const labelMap = buildLabels(name, pins(), { dockerfileSha256: sha256(file), ref: local ? "local" : undefined });
    // VTA: one cargo job (peak memory is one rustc; docs/IMAGES.md). The upstream Dockerfile has no build arg for it, so one ENV line goes into a COPY
    // of it (the checkout and the exported source are never edited), after the hash above: the dockerfile-sha256 label stays the upstream file's hash and
    // the label org.buildathon.cargo-build-jobs records the change. Same edit as images.yml's VTA leg.
    let dockerfile = file;
    if (name === "vta") {
      let jobs = 1;
      try { jobs = cargoJobsFromEnv({ BUILD_CARGO_JOBS: env("BUILD_CARGO_JOBS") }); } catch (e) { die((e as Error).message); }
      const patched = withCargoJobs(readFileSync(file, "utf8"), jobs);
      if (!patched) console.warn("WARNING: the VTA Dockerfile has no single `FROM chef AS builder` line, so CARGO_BUILD_JOBS was not set; the build may need more memory (lower BUILD_CPUS to limit parallelism).");
      else {
        dockerfile = join(trackedTempDir(process.env.TMPDIR ?? tmpdir(), "vti-df-"), "Dockerfile");
        writeFileSync(dockerfile, patched);
        labelMap["org.buildathon.cargo-build-jobs"] = String(jobs);
        console.log(`VTA build: CARGO_BUILD_JOBS=${jobs} (one rustc at a time; BUILD_CARGO_JOBS changes it).`);
      }
    }
    const labels = labelArgs(labelMap);
    await dockerBuild(["-f", dockerfile, "--build-arg", `VTI_REF=${local ? "local" : ref}`, ...features, ...labels, ...tags.flatMap((t) => ["-t", t]), ctx]);
  } finally {
    if (tmp) removeTempDir(tmp);
  }
}

/** The opt-in OIDC provider image (compose profile `oidc`, docs/two-use-cases.md): never part of all/needed. Built from vti.oidcProvider.ref. */
async function buildOidcProvider(): Promise<void> {
  const o = vti.oidcProvider;
  if (!o) die("pins.json has no vti.oidcProvider pin.");
  const short = o.ref.slice(0, 8);
  let ctx = repo, tmp = "";
  if (!local) {
    await ensureCheckout(o.ref, `oidc-provider ${short}`);
    tmp = trackedTempDir(process.env.TMPDIR ?? tmpdir(), "vti-");
    sh("sh", ["-c", `git -C '${repo}' archive ${o.ref} | tar -x -C '${tmp}'`]);
    ctx = tmp;
  }
  try {
    const tags = local ? [`${o.image}:local`] : localRefs({ name: o.image, version: o.version, ref: o.ref }, { local: true });
    const file = resolve("docker/oidc-provider.Dockerfile");
    guardTags(tags);
    console.log(`building ${tags.join(", ")} from ${local ? `${repo} (working tree)` : `${vti.repo} @ ${o.ref}`}`);
    const labels = labelArgs({
      "org.buildathon.upstream-source": vti.repo, "org.buildathon.pinned-ref": local ? "local" : o.ref, "org.buildathon.oidc-provider-ref": local ? "local" : o.ref,
      "org.buildathon.dockerfile-sha256": sha256(file), "org.buildathon.build-origin": "local",
    });
    await dockerBuild(["-f", file, "--build-arg", `VTI_REF=${local ? "local" : o.ref}`, ...labels, ...tags.flatMap((t) => ["-t", t]), ctx]);
  } finally {
    if (tmp) removeTempDir(tmp);
  }
}

/** The opt-in DID hosting server image (compose profile `didhost`, docs/phone-sign-in.md): never part of all/needed. */
async function buildDidHost(): Promise<void> {
  const d = pins().messaging.didHost;
  if (!d) die("pins.json has no messaging.didHost pin.");
  const tags = localRefs({ name: d.image, version: d.version, ref: d.ref }, { local: true });
  const dockerfile = resolve("docker/did-host.Dockerfile");
  const labels = labelArgs(buildLabels("didHost", pins(), { dockerfileSha256: sha256(dockerfile) }));
  guardTags(tags);
  console.log(`building ${tags.join(", ")} from ${d.repo} @ ${d.ref} (did-hosting-daemon ${d.version})`);
  await dockerBuild(["-f", dockerfile, "--build-arg", `DID_HOST_REF=${d.ref}`, ...labels, ...tags.flatMap((t) => ["-t", t]), resolve("docker")]);
}

const mode = flags.mode ?? modeInfo().mode;
let plan: ImageKind[];
if (which === "oidc-provider" || which === "did-host") {
  try { limits = limitsFromEnv({ BUILD_MEMORY: env("BUILD_MEMORY"), BUILD_CPUS: env("BUILD_CPUS"), BUILD_LIMITS: env("BUILD_LIMITS"), ...limitFlags.env }, effectiveCores(res), res, ["vtc"]); } catch (e) { die((e as Error).message); }
  console.log(limitsNote(limits) + (engine === "docker" ? "" : `  [engine: ${engine}]`));
  if (limits && engine === "docker") { const err = ensureBuilder(limits); if (err) die(err); }
  const t0 = Date.now();
  await (which === "did-host" ? buildDidHost() : buildOidcProvider());
  console.log(`${which}: built in ${formatElapsed(Date.now() - t0)}`);
  process.exit(0);
}
if (which === "needed") {
  if (mode === "farm") { console.log("MODE=farm runs no local images: nothing to build."); process.exit(0); }
  plan = imagesToBuild(mode, vtcChoice().on, imageSpecs(pins()), (ref) => realDocker.has(ref));
  console.log(setupIntro(plan, mode));
} else plan = which === "all" ? ["vta", "vtc"] : [which as ImageKind];
try { limits = limitsFromEnv({ BUILD_MEMORY: env("BUILD_MEMORY"), BUILD_CPUS: env("BUILD_CPUS"), BUILD_LIMITS: env("BUILD_LIMITS"), ...limitFlags.env }, effectiveCores(res), res, plan); } catch (e) { die((e as Error).message); }
console.log(limitsNote(limits) + (engine === "docker" ? "" : `  [engine: ${engine}]`));
if (plan.some((k) => k !== "mediator")) {
  const warn = memoryWarning(availKb(), 4);
  if (warn) console.warn(`WARNING: ${warn}`);
}
if (plan.length) {
  const pf = buildPreflight({ limits, res, rust: plan.some((k) => k !== "mediator"), kinds: plan, force: limitFlags.force });
  for (const w of pf.warnings) console.warn(`WARNING: ${w}`);
  if (pf.errors.length && !limitFlags.force) die(`this machine looks too small for a local build:\n  ${pf.errors.join("\n  ")}`);
  if (pf.errors.length) console.warn(`WARNING (--force): ${pf.errors[0]}`);
  if (limits && engine === "docker") { const err = ensureBuilder(limits); if (err) die(err); }
}
const started = Date.now();
for (const kind of plan) {
  const t0 = Date.now();
  if (kind === "mediator") await buildMediator(); else await buildOne(kind as "vta" | "vtc"); // the opt-in oidcProvider never reaches this loop (handled above)
  console.log(`${kind}: built in ${formatElapsed(Date.now() - t0)} (estimate ${BUILD_ESTIMATE[kind]})`);
}
if (plan.length > 1) console.log(`all ${plan.length} images built in ${formatElapsed(Date.now() - started)}.`);
if (which === "needed" && plan.length) console.log("\nNext: npm run doctor, then npm run up.");
const superseded = supersededHintNow();
if (superseded) console.log(`\n${superseded}`);
