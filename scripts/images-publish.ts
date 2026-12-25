// After a pin bump: decide which images to publish, and record the digests a publish run reported. Dry run by default.
//   npm run images:after-bump -- plan [--base <git rev>] [--json]
//       Which images have no published image for their current pin (digest null, or the pin moved since <base> while the
//       digest stayed). Prints the images.yml runs that would publish them. Reads git, writes nothing, never dispatches.
//       --base defaults to HEAD^1 (the commit before the bump). Used by .github/workflows/images-publish.yml.
//   npm run images:after-bump -- record --digests <file> --run <id> --run-pins <file> [--apply] [--json]
//       <file> is the images-digests.json artifact of an images.yml run, --run-pins pins.json at the commit that run built.
//       Checks each entry against the current pin and prints what it would write; --apply writes images.<kind>.digest,
//       images.available (true once all three are recorded) and images.why in pins.json, plus one PINS_LOG.md line per
//       image. Does not check the registry: images-record.yml does that (the tag must resolve to the digest) and then opens an
//       issue with the exact --apply command; a maintainer runs it and commits with `git commit -s` (no bot commits).
// Exit codes: 0 ok (including nothing to do), 1 a problem in the input, 2 bad arguments. docs/IMAGES.md#when-pins-advance.
import "./lib/cli.js";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { applyRecord, dispatchInputs, publishNeeds, recordLogEntries, recordPlan } from "./lib/images-publish.js";
import { appendLog } from "./lib/pins-update.js";
import type { Pins } from "./pins.js";

const root = new URL("../", import.meta.url);
const pinsPath = new URL("pins.json", root), logPath = new URL("PINS_LOG.md", root);
const [cmd, ...argv] = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const value = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const usage = (m: string): never => { console.error(`${m} (see --help)`); process.exit(2); };
const allowed: Record<string, { flags: string[]; values: string[] }> = {
  plan: { flags: ["--json"], values: ["--base"] },
  record: { flags: ["--json", "--apply"], values: ["--digests", "--run", "--run-pins"] },
};
const spec = allowed[cmd ?? ""] ?? usage("the first argument must be plan or record");
for (let i = 0; i < argv.length; i++) {
  if (spec.values.includes(argv[i])) { if (!argv[++i] || argv[i].startsWith("--")) usage(`${argv[i - 1]} needs a value`); }
  else if (!spec.flags.includes(argv[i])) usage(`unknown argument ${argv[i]}`);
}
const json = flag("--json");
const text = readFileSync(pinsPath, "utf8");
const cur = JSON.parse(text) as Pins;

if (cmd === "plan") {
  const base = value("--base") ?? "HEAD^1";
  if (!/^[\w./^~-]{1,100}$/.test(base)) usage("--base must be a git revision");
  let basePins: Pins | null = null, baseNote = `pins.json at ${base}`;
  try {
    basePins = JSON.parse(execFileSync("git", ["show", `${base}:pins.json`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 }));
  } catch { baseNote = `no pins.json at ${base}: only null digests count`; }
  const needs = publishNeeds(cur, basePins);
  const dispatch = dispatchInputs(needs);
  if (json) {
    console.log(JSON.stringify({ base, baseNote, repo: cur.images.verify.repo, registry: cur.images.registry, needs, dispatch }, null, 2));
  } else {
    console.log(`Compared with ${baseNote}.`);
    if (!needs.length) console.log("Every pinned image has a recorded digest for its current pin: nothing to publish.");
    for (const n of needs) console.log(`  needs publishing: ${n.reason}`);
    for (const d of dispatch) console.log(`  would run: gh workflow run images.yml --ref main -f images=${d} -f push=true`);
    if (needs.length) console.log("Dry run: nothing dispatched. On main, .github/workflows/images-publish.yml dispatches these after a pin change.");
  }
  process.exit(0);
}

// record
const digestsFile = value("--digests") ?? usage("--digests <file> is required");
const runId = value("--run") ?? usage("--run <id> is required");
const runPinsFile = value("--run-pins") ?? usage("--run-pins <file> is required");
if (!/^\d{1,20}$/.test(runId)) usage("--run must be a numeric run id");
let reported: unknown, atRun: Pins;
try { reported = JSON.parse(readFileSync(digestsFile, "utf8")); } catch (e) { console.error(`cannot read ${digestsFile}: ${(e as Error).message}`); process.exit(1); }
try { atRun = JSON.parse(readFileSync(runPinsFile, "utf8")); } catch (e) { console.error(`cannot read ${runPinsFile}: ${(e as Error).message}`); process.exit(1); }
const rp = recordPlan(cur, atRun!, reported);
const today = new Date().toISOString().slice(0, 10);
if (json) console.log(JSON.stringify(rp, null, 2));
else {
  for (const r of rp.record) console.log(`  record ${r.kind}: ${r.image}:${r.tag} = ${r.digest}`);
  for (const s of rp.skipped) console.log(`  skip ${s}`);
  for (const p of rp.problems) console.log(`  PROBLEM ${p}`);
  if (!rp.record.length) console.log("Nothing to record.");
}
if (rp.problems.length) { console.error("Refusing: the digests file does not match what images.yml publishes for this pin. pins.json is unchanged."); process.exit(1); }
if (!rp.record.length) process.exit(0);
if (!flag("--apply")) { if (!json) console.log("Dry run: nothing written. Re-run with --apply to write pins.json and PINS_LOG.md."); process.exit(0); }
const out = applyRecord(text, rp.record, runId, today);
writeFileSync(pinsPath, out);
const availableNow = (JSON.parse(out) as Pins).images.available === true;
let log = readFileSync(logPath, "utf8");
for (const e of recordLogEntries(rp.record, runId, today, availableNow)) log = appendLog(log, e);
writeFileSync(logPath, log);
if (!json) console.log(`pins.json and PINS_LOG.md written (not committed); images.available is ${availableNow}.`);
