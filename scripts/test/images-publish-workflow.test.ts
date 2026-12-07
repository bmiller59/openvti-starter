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
  // The record job cannot write code: it opens an issue, and a maintainer commits with their own sign-off.
  assert.deepEqual(rec.wf.jobs.record!.permissions, { contents: "read", actions: "read", issues: "write" });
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

test("record: checks the run, the pin and the registry before writing; never commits; an issue only off a dry run", () => {
  const steps = rec.wf.jobs.record!.steps;
  const run = steps.find((s) => s.id === "run")!.run!;
  assert.match(run, /\.github\/workflows\/images\.yml/);
  assert.match(run, /\.conclusion == "success"/);
  assert.match(run, /\.head_branch == \$branch/);
  const check = steps.find((s) => s.id === "check")!.run!;
  assert.match(check, /git checkout -q "origin\/\$DEFAULT_BRANCH"/);
  assert.match(check, /images:after-bump -- record .* --json/);
  assert.match(check, /docker buildx imagetools inspect "\$image:\$tag"/);
  // No bot-authored commit anywhere: a commit needs a human Signed-off-by (DCO).
  // (The echo lines are the maintainer's instructions in the issue body, not commands the workflow runs.)
  const executed = code(rec.raw).replace(/^\s*echo .*$/gm, "");
  for (const bad of [/createCommitOnBranch/, /\bgit (commit|push)\b/, /git\/refs/, /\bgh pr /, /gh workflow run/, /contents:\s*write/]) {
    assert.ok(!bad.test(executed), `must not match ${bad}`);
  }
  const issue = steps.find((s) => s.name?.startsWith("Open or update the issue"))!;
  assert.match(issue.if!, /steps\.run\.outputs\.dry == 'false'/);
  assert.match(issue.run!, /gh issue create/);
  assert.match(issue.run!, /gh issue comment "\$open"/);
  // The maintainer's instructions: apply with the script, commit with their own sign-off.
  assert.match(issue.run!, /images:after-bump -- record .* --apply/);
  assert.match(issue.run!, /git commit -s /);
  const upload = steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"))!;
  assert.equal(upload.with?.name, "record-${{ steps.run.outputs.run }}");
});
