// The live gate after a pin change. Needs Docker and a lot of time (a cold Rust build is 25 to 40 minutes per image).
//   npm run pins:verify              build the images, start the stack, run e2e, test:roles and hello, then tear down
//   npm run pins:verify -- --plan    print the steps and timeouts, run nothing
//   --images auto|build|pull         where the images come from (default build). pull: pull the VTA and VTC by the digests in pins.json
//                                    and run images:verify first (fails closed if a digest is missing); auto: pull when pins.json
//                                    images.available is true, else build. This is what CI (.github/workflows/pins-gate.yml) uses.
//   --cooldown <secs>                pause between e2e and test:roles so the VTC's admission budget refills (default 60; 0 = none;
//                                    env PINS_COOLDOWN_SECS). The anonymous bucket is burst 10, one token per 5 s, so 50 s refills it.
//   --cooldown <secs>                pause between e2e and test:roles so the VTC's admission budget refills (default 60; 0 = none;
//                                    env PINS_COOLDOWN_SECS). The anonymous bucket is burst 10, one token per 5 s, so 50 s refills it.
//   --print-images                   print only the resolved source (pull or build) and exit; the workflow reads it
// Each step has a hard timeout and the run stops at the first failure. Only when every step passes does it print a
// PINS_LOG.md line to paste (it never edits files). The stack is torn down afterwards either way (`npm run down`).
// An e2e that skips (no Chromium/Chrome on PATH) is not a pass: the gate fails there. ALLOW_E2E_SKIP=1 accepts it, goes on,
// and says plainly that e2e was skipped (in the summary, the verdict and the PINS_LOG line).
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { gateSteps, parseCooldown, parseImagesChoice, pullBlockers, resolveImagesSource, runGate, summarize, teardownStep, verifiedLogLine, type GateStep } from "./lib/pins-verify.js";
import { supersededHintNow } from "./lib/clean-real.js";
import { pins } from "./pins.js";

const argv = process.argv.slice(2);
const parsed = parseImagesChoice(argv);
if ("error" in parsed) { console.error(parsed.error); process.exit(2); }
const { source, reason } = resolveImagesSource(pins(), parsed.choice);
if (argv.includes("--print-images")) { console.log(source); process.exit(0); }
const blockers = source === "pull" ? pullBlockers(pins()) : [];
if (blockers.length) { console.error(`Cannot pull: ${blockers.join("; ")}. Record the digests (docs/IMAGES.md) or use --images build.`); process.exit(2); }
const cool = parseCooldown(argv, process.env);
if ("error" in cool) { console.error(cool.error); process.exit(2); }
const steps = gateSteps({ images: source, cooldownSecs: cool.secs });
console.log(`images: ${source} (${reason})`);
if (argv.includes("--plan")) {
  for (const s of steps) console.log(`${s.name.padEnd(12)} timeout ${s.timeoutMs / 60_000} min  ${s.env ? Object.entries(s.env).map(([k, v]) => `${k}=${v} `).join("") : ""}${s.cmd} ${s.args.join(" ")}`);
  process.exit(0);
}
const run = (s: GateStep) => {
  console.log(`\n== ${s.name}: ${s.cmd} ${s.args.join(" ")} (timeout ${s.timeoutMs / 60_000} min)`);
  const r = spawnSync(s.cmd, s.args, { stdio: "inherit", timeout: s.timeoutMs, killSignal: "SIGTERM", env: { ...process.env, ...s.env } });
  return { status: r.status, timedOut: r.error !== undefined && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT" };
};
if (spawnSync("docker", ["info"], { stdio: "ignore", timeout: 30_000 }).status !== 0) {
  console.error("Docker is not reachable (`docker info` failed); the gate cannot run. Nothing was started.");
  process.exit(2);
}
const allowSkip = process.env.ALLOW_E2E_SKIP === "1";
const { results, passed, skipped } = runGate(steps, run, Date.now, { allowSkip });
run(teardownStep());
console.log("\n" + summarize(results));
if (!passed) {
  const last = results[results.length - 1];
  if (last?.skipped) console.error(`\n${last.name} was SKIPPED (no Chromium/Chrome on PATH, or the stack did not answer), which is not a pass. Install a browser (or set CHROME=/path/to/browser), or set ALLOW_E2E_SKIP=1 to accept a gate without ${last.name}.`);
  console.error("\nGate FAILED: do not log this pin change as verified.");
  process.exit(1);
}
const line = verifiedLogLine(pins(), new Date().toISOString().slice(0, 10), source, skipped);
if (skipped.length) {
  console.log(`\n${skipped.join(", ")} skipped (ALLOW_E2E_SKIP=1): not exercised by this run.`);
  console.log(`Gate passed WITHOUT ${skipped.join(", ")}. Paste into PINS_LOG.md only if that is acceptable:\n\n${line}\n`);
} else console.log(`\nGate passed. Paste into PINS_LOG.md:\n\n${line}\n`);
const superseded = supersededHintNow();
if (superseded) console.log(`Tip after a pin bump: ${superseded}`);
