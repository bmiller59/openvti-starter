import assert from "node:assert/strict";
import { test } from "node:test";
import { builderCreateArgs, builderName, limitedBuildArgv, limitsFromEnv, parseLimitFlags } from "../lib/build-limits.js";

test("defaults: 6g and a quarter of the cores; BUILD_LIMITS=0 turns it off", () => {
  assert.deepEqual(limitsFromEnv({}, 12), { memory: "6g", cpus: 3 });
  assert.deepEqual(limitsFromEnv({}, 1), { memory: "6g", cpus: 1 });
  assert.equal(limitsFromEnv({ BUILD_LIMITS: "0" }, 12), undefined);
  assert.deepEqual(limitsFromEnv({ BUILD_MEMORY: "4096M", BUILD_CPUS: "2.5" }, 12), { memory: "4096m", cpus: 2.5 });
});

test("malformed values are rejected", () => {
  assert.throws(() => limitsFromEnv({ BUILD_MEMORY: "lots" }, 4), /BUILD_MEMORY/);
  assert.throws(() => limitsFromEnv({ BUILD_CPUS: "0" }, 4), /BUILD_CPUS/);
});

test("the builder carries memory (no swap), cpu quota and low shares, and is named after them", () => {
  const l = { memory: "6g", cpus: 2.5 };
  assert.equal(builderName(l), "buildathon2-m6g-c2_5");
  const a = builderCreateArgs(l).join(" ");
  assert.match(a, /memory=6g/);
  assert.match(a, /memory-swap=6g/);
  assert.match(a, /cpu-quota=250000/);
  assert.match(a, /cpu-shares=64/);
  assert.match(a, /cpuset-cpus=0-1\b/);
  assert.deepEqual(limitsFromEnv({ BUILD_CPUS: "64" }, 12), { memory: "6g", cpus: 12 });
});

test("builds go through the limited builder with --load, or fall back to plain niced docker build", () => {
  const l = { memory: "6g", cpus: 2 };
  assert.deepEqual(limitedBuildArgv(l, ["-t", "x", "."]), ["nice", "-n", "10", "docker", "buildx", "build", "--builder", "buildathon2-m6g-c2", "--load", "-t", "x", "."]);
  assert.deepEqual(limitedBuildArgv(undefined, ["."]), ["nice", "-n", "10", "docker", "build", "."]);
});

test("flags set the limits in both spellings and leave the other arguments alone", () => {
  const r = parseLimitFlags(["vta", "--memory", "8g", "--cpus=4", "--clone"]);
  assert.deepEqual(r.rest, ["vta", "--clone"]);
  assert.deepEqual(r.env, { BUILD_MEMORY: "8g", BUILD_CPUS: "4" });
  assert.deepEqual(parseLimitFlags(["--no-limits"]).env, { BUILD_LIMITS: "0" });
  assert.match(parseLimitFlags(["--memory"]).error!, /needs a value/);
});

import { buildPreflight, defaultCpus, defaultMemory, sizeToBytes } from "../lib/build-limits.js";
import { GIB, type HostResources } from "../lib/host-resources.js";

const host = (o: Partial<HostResources> = {}): HostResources => ({ cores: 12, hostMemBytes: 32 * GIB, hostSwapBytes: 0, dockerMemBytes: 32 * GIB, dockerCpus: 12, dockerRootFreeBytes: 100 * GIB, dockerRootDir: "/var/lib/docker", ...o });

test("sizes parse to bytes", () => {
  assert.equal(sizeToBytes("6g"), 6 * GIB);
  assert.equal(sizeToBytes("4096m"), 4 * GIB);
  assert.equal(sizeToBytes("1024"), 1024);
  assert.ok(Number.isNaN(sizeToBytes("lots")));
});

test("default memory is half of the engine RAM, 6g to 12g", () => {
  assert.equal(defaultMemory(host({ dockerMemBytes: 64 * GIB })), "12g");
  assert.equal(defaultMemory(host({ dockerMemBytes: 16 * GIB })), "8g");
  assert.equal(defaultMemory(host({ dockerMemBytes: 8 * GIB })), "6g");
  assert.equal(defaultMemory(host({ dockerMemBytes: 2 * GIB })), "6g");
  assert.equal(defaultMemory(host({ dockerMemBytes: undefined, hostMemBytes: 20 * GIB })), "10g");
  assert.equal(defaultMemory(host({ dockerMemBytes: undefined, hostMemBytes: undefined })), "6g");
  assert.equal(defaultMemory(undefined), "6g");
});

test("default cpus: a quarter, floor 2 from 4 cores, min 1", () => {
  assert.deepEqual([1, 2, 3, 4, 8, 12, 16].map(defaultCpus), [1, 1, 1, 2, 2, 3, 4]);
  assert.equal(limitsFromEnv({}, 4)!.cpus, 2);
});

test("swap: memory-swap doubles only when the host swap is at least the cap; the builder name says so", () => {
  const swapped = limitsFromEnv({}, 12, host({ hostSwapBytes: 16 * GIB }))!;
  assert.deepEqual(swapped, { memory: "12g", cpus: 3, memorySwap: "24g" });
  assert.match(builderCreateArgs(swapped).join(" "), /memory-swap=24g/);
  assert.equal(builderName(swapped), "buildathon2-m12g-c3-sw");
  assert.equal(limitsFromEnv({}, 12, host({ hostSwapBytes: 4 * GIB }))!.memorySwap, undefined);
  assert.equal(limitsFromEnv({}, 12, host({ hostSwapBytes: undefined }))!.memorySwap, undefined);
  assert.equal(builderName({ memory: "6g", cpus: 3 }), "buildathon2-m6g-c3"); // unchanged without swap: existing builders and caches are reused
});

test("explicit BUILD_MEMORY / BUILD_CPUS still win over the scaled defaults", () => {
  assert.deepEqual(limitsFromEnv({ BUILD_MEMORY: "5g", BUILD_CPUS: "1" }, 12, host()), { memory: "5g", cpus: 1 });
  assert.equal(limitsFromEnv({ BUILD_LIMITS: "0" }, 12, host()), undefined);
});

test("--force is a flag of its own and leaves the other arguments alone", () => {
  const r = parseLimitFlags(["vta", "--force"]);
  assert.deepEqual(r.rest, ["vta"]);
  assert.equal(r.force, true);
  assert.equal(parseLimitFlags(["vta"]).force, false);
});

test("preflight refuses below 10 GB free disk or 4 GB memory and names the fallbacks and --force", () => {
  const l = limitsFromEnv({}, 12, host())!;
  const disk = buildPreflight({ limits: l, res: host({ dockerRootFreeBytes: 9 * GIB }), rust: true });
  assert.equal(disk.errors.length > 0, true);
  const text = disk.errors.join("\n");
  assert.match(text, /only 9\.0 GB free on \/var\/lib\/docker/);
  assert.match(text, /npm run clean/);
  assert.match(text, /images:import/);
  assert.match(text, /RUNTIME=binary/);
  assert.match(text, /MODE=farm/);
  assert.match(text, /--force/);
  const mem = buildPreflight({ limits: l, res: host({ dockerMemBytes: 3 * GIB }), rust: true });
  assert.match(mem.errors.join("\n"), /only 3\.0 GB of memory in the Docker engine/);
  assert.equal(buildPreflight({ limits: l, res: host({ dockerRootFreeBytes: 10 * GIB, dockerMemBytes: 4 * GIB }), rust: true }).errors.length, 0);
});

test("preflight warns (never refuses) between 10 and 20 GB free, for a cap under 8g without swap, and for one CPU", () => {
  const warn = buildPreflight({ limits: { memory: "6g", cpus: 1 }, res: host({ dockerRootFreeBytes: 15 * GIB }), rust: true });
  assert.equal(warn.errors.length, 0);
  assert.equal(warn.warnings.length, 3);
  assert.match(warn.warnings.join("\n"), /15\.0 GB free/);
  assert.match(warn.warnings.join("\n"), /OOM-killed below 8g/);
  assert.match(warn.warnings.join("\n"), /well over an hour/);
  // swap, a bigger cap, or a mediator-only build silence the memory warning
  assert.equal(buildPreflight({ limits: { memory: "6g", cpus: 3, memorySwap: "12g" }, res: host(), rust: true }).warnings.length, 0);
  assert.equal(buildPreflight({ limits: { memory: "8g", cpus: 3 }, res: host(), rust: true }).warnings.length, 0);
  assert.equal(buildPreflight({ limits: { memory: "6g", cpus: 3 }, res: host(), rust: false }).warnings.length, 0);
  // unmeasured disk and unlimited builds produce nothing
  assert.deepEqual(buildPreflight({ limits: undefined, res: host({ dockerRootFreeBytes: undefined }), rust: true }), { errors: [], warnings: [] });
});

import { cargoJobsFromEnv, defaultMemoryFor, IMAGE_MEMORY_NEED_GB, withCargoJobs } from "../lib/build-limits.js";

test("VTA default cap: raised to 18g only when the engine has 20 GB or more; smaller hosts keep the usual default", () => {
  assert.equal(IMAGE_MEMORY_NEED_GB.vta, 18);
  assert.equal(defaultMemoryFor(["vta"], host({ dockerMemBytes: 32 * GIB })), "18g");
  assert.equal(defaultMemoryFor(["vta"], host({ dockerMemBytes: 20 * GIB })), "18g");
  assert.equal(defaultMemoryFor(["vta", "vtc"], host({ dockerMemBytes: 64 * GIB })), "18g");
  assert.equal(defaultMemoryFor(["vta"], host({ dockerMemBytes: 19 * GIB })), "9g");
  // a host that cannot spare more than the usual default keeps it (the preflight then warns)
  assert.equal(defaultMemoryFor(["vta"], host({ dockerMemBytes: 16 * GIB })), "8g");
  assert.equal(defaultMemoryFor(["vta"], host({ dockerMemBytes: 8 * GIB })), "6g");
  assert.equal(defaultMemoryFor(["vta"], undefined), "6g");
  // VTC and mediator keep the usual default
  assert.equal(defaultMemoryFor(["vtc", "mediator"], host({ dockerMemBytes: 64 * GIB })), "12g");
  assert.equal(defaultMemoryFor([], host({ dockerMemBytes: 64 * GIB })), "12g");
});

test("limitsFromEnv: the VTA raises the default only; explicit BUILD_MEMORY wins; swap rule unchanged", () => {
  assert.equal(limitsFromEnv({}, 12, host({ dockerMemBytes: 32 * GIB }), ["vta"])!.memory, "18g");
  assert.equal(limitsFromEnv({}, 12, host({ dockerMemBytes: 32 * GIB }), ["vtc"])!.memory, "12g");
  assert.equal(limitsFromEnv({}, 12, host({ dockerMemBytes: 32 * GIB }))!.memory, "12g");
  assert.equal(limitsFromEnv({ BUILD_MEMORY: "12g" }, 12, host({ dockerMemBytes: 32 * GIB }), ["vta"])!.memory, "12g");
  assert.equal(limitsFromEnv({}, 12, host({ dockerMemBytes: 32 * GIB, hostSwapBytes: 32 * GIB }), ["vta"])!.memorySwap, "36g");
  assert.equal(limitsFromEnv({}, 12, host({ dockerMemBytes: 32 * GIB, hostSwapBytes: 8 * GIB }), ["vta"])!.memorySwap, undefined);
});

test("preflight: a VTA build under 18g warns in plain words with the three ways out, and never blocks", () => {
  const p = buildPreflight({ limits: { memory: "12g", cpus: 4 }, res: host(), rust: true, kinds: ["vta"] });
  assert.equal(p.errors.length, 0);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /needs about 18g/);
  assert.match(p.warnings[0], /OOM-killed/);
  assert.match(p.warnings[0], /npm run images:pull vta/);
  assert.match(p.warnings[0], /BUILD_MEMORY=18g/);
  assert.match(p.warnings[0], /swap/);
  assert.equal(buildPreflight({ limits: { memory: "18g", cpus: 4 }, res: host(), rust: true, kinds: ["vta"] }).warnings.length, 0);
  assert.equal(buildPreflight({ limits: { memory: "12g", cpus: 4 }, res: host(), rust: true, kinds: ["vtc"] }).warnings.length, 0);
  assert.equal(buildPreflight({ limits: { memory: "12g", cpus: 4 }, res: host(), rust: true }).warnings.length, 0);
  // with --no-limits the engine's memory is what counts
  assert.equal(buildPreflight({ limits: undefined, res: host({ dockerMemBytes: 16 * GIB }), rust: true, kinds: ["vta"] }).warnings.length, 1);
  assert.equal(buildPreflight({ limits: undefined, res: host({ dockerMemBytes: 32 * GIB }), rust: true, kinds: ["vta"] }).warnings.length, 0);
  // a cap with swap is still named as below the need, with the swap caveat
  const sw = buildPreflight({ limits: { memory: "12g", cpus: 4, memorySwap: "24g" }, res: host(), rust: true, kinds: ["vta"] });
  assert.match(sw.warnings[0], /swap up to 24g/);
});

test("withCargoJobs adds one ENV line after the single `FROM chef AS builder`, and refuses anything else", () => {
  const df = "FROM rust AS chef\nRUN x\nFROM chef AS builder\nRUN cargo build\n";
  assert.equal(withCargoJobs(df, 1), "FROM rust AS chef\nRUN x\nFROM chef AS builder\nENV CARGO_BUILD_JOBS=1\nRUN cargo build\n");
  assert.equal(withCargoJobs(df.replace(/\n/g, "\r\n"), 2)!.includes("ENV CARGO_BUILD_JOBS=2"), true);
  assert.equal(withCargoJobs("FROM chef AS builder\nFROM chef AS builder\n", 1), undefined);
  assert.equal(withCargoJobs("FROM rust\n", 1), undefined);
  assert.equal(withCargoJobs(df, 0), undefined);
  assert.equal(withCargoJobs(df, 1.5), undefined);
});

test("BUILD_CARGO_JOBS: default 1, a positive whole number, else an error", () => {
  assert.equal(cargoJobsFromEnv({}), 1);
  assert.equal(cargoJobsFromEnv({ BUILD_CARGO_JOBS: "" }), 1);
  assert.equal(cargoJobsFromEnv({ BUILD_CARGO_JOBS: "3" }), 3);
  assert.throws(() => cargoJobsFromEnv({ BUILD_CARGO_JOBS: "0" }), /BUILD_CARGO_JOBS/);
  assert.throws(() => cargoJobsFromEnv({ BUILD_CARGO_JOBS: "two" }), /BUILD_CARGO_JOBS/);
});
