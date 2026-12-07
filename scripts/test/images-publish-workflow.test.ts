// Static checks of .github/workflows/images-publish.yml and images-record.yml. No network, no GitHub: this proves the files
// are well formed and least-privilege; it does NOT prove the dispatch or the record works on GitHub.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

type Step = { name?: string; id?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string>; if?: string };
type Job = { if?: string; permissions?: Record<string, string>; "timeout-minutes"?: unknown; steps: Step[] };
type Wf = { on: Record<string, any>; permissions: Record<string, string>; jobs: Record<string, Job>; concurrency: Record<string, unknown> };
const load = (f: string) => {
  const raw = readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8");
  return { raw, wf: parse(raw) as Wf };
};
const pub = load("images-publish.yml"), rec = load("images-record.yml");
const code = (raw: string) => raw.replace(/^\s*#.*$/gm, "");

test("triggers: publish on a pins.json push to main or by hand; record after an images run or by hand; never a pull request", () => {
  assert.deepEqual(pub.wf.on.push, { branches: ["main"], paths: ["pins.json"] });
  assert.equal(pub.wf.on.workflow_dispatch.inputs.dry_run.default, true);
  assert.deepEqual(rec.wf.on.workflow_run, { workflows: ["images"], types: ["completed"] });
  assert.equal(rec.wf.on.workflow_dispatch.inputs.dry_run.default, true);
  assert.equal(rec.wf.on.workflow_dispatch.inputs.run_id.required, true);
  for (const { raw } of [pub, rec]) assert.ok(!/pull_request(_target)?:/.test(code(raw)), "no pull_request trigger");
  // The name images-record listens to is images.yml's name.
  assert.match(readFileSync(new URL("../../.github/workflows/images.yml", import.meta.url), "utf8"), /^name: images$/m);
});

test("permissions: read-only by default; only the one job each gets what it needs", () => {
  for (const { wf } of [pub, rec]) {
    assert.deepEqual(wf.permissions, { contents: "read" });
    assert.equal(Object.keys(wf.jobs).length, 1);
  }
  assert.deepEqual(pub.wf.jobs.dispatch!.permissions, { contents: "read", actions: "write" });
  assert.deepEqual(rec.wf.jobs.record!.permissions, { contents: "write", "pull-requests": "write", actions: "write" });
  for (const { raw } of [pub, rec]) assert.ok(!/(write-all|id-token|packages:\s*write|secrets\.)/.test(code(raw)), "no OIDC, no packages, no secrets");
});

test("every `uses:` is pinned to a full commit SHA, checkout does not keep the token, every job has a timeout", () => {
  for (const { raw, wf } of [pub, rec]) {
    const uses = raw.split("\n").filter((l) => /^\s*(-\s+)?uses:/.test(l));
    assert.ok(uses.length >= 1);
    for (const l of uses) assert.match(l, /uses:\s+[\w.-]+\/[\w.-]+@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s*$/, l);
    for (const j of Object.values(wf.jobs)) {
      assert.ok(j["timeout-minutes"] !== undefined);
      const co = j.steps.find((s) => s.uses?.startsWith("actions/checkout@"))!;
      assert.equal(co.with?.["persist-credentials"], false);
    }
  }
});

test("no expression is interpolated into a shell script (inputs and event fields go through env)", () => {
  for (const { wf } of [pub, rec]) for (const j of Object.values(wf.jobs)) for (const s of j.steps) {
    if (s.run) assert.ok(!s.run.includes("${{"), `${s.name}: run: must not contain \${{ }}`);
  }
});

test("publish: dispatches images.yml with push=true only off a dry run, only on the default branch and the signing repository", () => {
  const step = pub.wf.jobs.dispatch!.steps.find((s) => s.name === "Dispatch images.yml")!;
  assert.match(step.run!, /gh workflow run images\.yml --ref "\$DEFAULT_BRANCH" -f images="\$images" -f push=true/);
  assert.match(step.run!, /GITHUB_REF_NAME" != "\$DEFAULT_BRANCH" \] && \[ "\$dry" = false \]/);
  assert.match(step.run!, /images\.verify\.repo/);
  assert.match(step.run!, /case "\$images" in all\|vta\|vtc\|mediator\)/);
  assert.equal(step.env?.GH_TOKEN, "${{ github.token }}");
  // The plan comes from the script, not from a copy of its logic.
  const plan = pub.wf.jobs.dispatch!.steps.find((s) => s.name === "Plan")!;
  assert.match(plan.run!, /images:after-bump -- plan --base "\$base" --json/);
});

test("record: checks the run, the pin and the registry before writing; commits through the API; nothing in dry run", () => {
  const steps = rec.wf.jobs.record!.steps;
  const run = steps.find((s) => s.id === "run")!.run!;
  assert.match(run, /\.github\/workflows\/images\.yml/);
  assert.match(run, /\.conclusion == "success"/);
  assert.match(run, /\.head_branch == \$branch/);
  const check = steps.find((s) => s.id === "check")!.run!;
  assert.match(check, /images:after-bump -- record .* --json/);
  assert.match(check, /docker buildx imagetools inspect "\$image:\$tag"/);
  const commit = steps.find((s) => s.name?.startsWith("Commit"))!;
  assert.match(commit.if!, /steps\.run\.outputs\.dry == 'false'/);
  assert.match(commit.run!, /createCommitOnBranch/);
  assert.ok(!/git push/.test(code(rec.raw)), "no git push: the API commit is signed by GitHub");
  assert.match(commit.run!, /gh workflow run ci\.yml --ref "\$BRANCH"/);
  assert.match(commit.run!, /gh workflow run pins-gate\.yml --ref "\$BRANCH"/);
  assert.ok(!/gh pr merge/.test(code(rec.raw)), "never merges");
});

test("the checks it dispatches can be dispatched", () => {
  for (const f of ["ci.yml", "pins-gate.yml"]) {
    const wf = parse(readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8")) as Wf;
    assert.ok("workflow_dispatch" in wf.on, `${f} needs workflow_dispatch`);
  }
});
