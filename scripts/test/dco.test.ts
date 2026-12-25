// The DCO rules (scripts/lib/dco.ts) and static checks of .github/workflows/dco.yml and .github/dco.yml.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { checkDco, signOffs, type DcoCommit } from "../lib/dco.js";

const me = { name: "Ada Lovelace", email: "ada@example.org" };
const other = { name: "Bob Builder", email: "bob@example.org" };
const c = (sha: string, message: string, o: Partial<DcoCommit> = {}): DcoCommit =>
  ({ sha, parents: 1, author: me, committer: me, message, ...o });
const so = (p = me) => `\n\nSigned-off-by: ${p.name} <${p.email}>\n`;

test("a sign-off matching the author passes; none, or a stranger's, fails", () => {
  const r = checkDco([c("a1", "Fix" + so()), c("a2", "Fix"), c("a3", "Fix" + so(other))]);
  assert.deepEqual(r.map((x) => x.ok), [true, false, false]);
  assert.match(r[1].reason, /no Signed-off-by line/);
  assert.match(r[2].reason, /matches the author/);
});

test("name and email must both match, case-insensitively; the committer counts too", () => {
  assert.equal(checkDco([c("b1", "x\n\nsigned-off-by: ADA LOVELACE <ADA@example.org>")])[0].ok, true);
  assert.equal(checkDco([c("b2", "x" + so({ name: "Ada", email: me.email }))])[0].ok, false);
  assert.equal(checkDco([c("b3", "x" + so(other), { committer: other })])[0].ok, true);
});

test("merge commits and GitHub bot commits are skipped, as DCO2 does", () => {
  const bot = { name: "dependabot[bot]", email: "49699333+dependabot[bot]@users.noreply.github.com" };
  const r = checkDco([c("m1", "Merge pull request #1", { parents: 2 }), c("d1", "Bump", { author: bot, committer: bot })]);
  assert.deepEqual(r.map((x) => [x.ok, x.reason]), [[true, "skipped: merge commit"], [true, "skipped: bot commit"]]);
  // A web commit (GitHub as the committer) is not a bot author: a person's commit still needs a sign-off.
  assert.equal(checkDco([c("w1", "Edit README", { committer: { name: "GitHub", email: "web-flow@example.org" } })])[0].ok, false);
});

test("an individual remediation commit fixes its author's earlier commit; a third party cannot", () => {
  const fix = `DCO remediation commit for ${me.name} <${me.email}>\n\nI, ${me.name} <${me.email}>, hereby add my Signed-off-by to this commit: c1` + so();
  assert.deepEqual(checkDco([c("c1", "Forgot"), c("c2", fix)]).map((x) => x.ok), [true, true]);
  assert.match(checkDco([c("c1", "Forgot"), c("c2", fix)])[0].reason, /remediation/);
  // Not signed off itself: does not count.
  assert.equal(checkDco([c("c1", "Forgot"), c("c2", fix.replace(/Signed-off-by.*/, ""))])[0].ok, false);
  // Written by someone else on Ada's behalf: does not count.
  const third = `I, ${me.name} <${me.email}>, hereby add my Signed-off-by to this commit: c1` + so(other);
  assert.equal(checkDco([c("c1", "Forgot"), c("c2", third, { author: other, committer: other })])[0].ok, false);
});

test("signOffs reads every trailer", () => {
  assert.deepEqual(signOffs("x\n\nSigned-off-by: A <a@x>\nSigned-off-by: B <b@x>"), [{ name: "A", email: "a@x" }, { name: "B", email: "b@x" }]);
});

const raw = readFileSync(new URL("../../.github/workflows/dco.yml", import.meta.url), "utf8");
const wf = parse(raw) as { on: Record<string, any>; permissions: Record<string, string>; jobs: Record<string, any> };

test("dco workflow: pull requests only, read-only, pinned actions, no expression in a shell script", () => {
  assert.deepEqual(Object.keys(wf.on), ["pull_request"]);
  assert.ok(!/pull_request_target/.test(raw));
  assert.deepEqual(wf.permissions, { contents: "read" });
  const job = wf.jobs.dco;
  assert.ok(job["timeout-minutes"]);
  for (const l of raw.split("\n").filter((x) => /^\s*(-\s+)?uses:/.test(x))) {
    assert.match(l, /uses:\s+[\w.-]+\/[\w.-]+@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s*$/, l);
  }
  const co = job.steps.find((s: any) => s.uses?.startsWith("actions/checkout@"));
  assert.equal(co.with["persist-credentials"], false);
  assert.equal(co.with["fetch-depth"], 0);
  for (const s of job.steps) if (s.run) assert.ok(!s.run.includes("${{"), `${s.name}: no \${{ }} in run:`);
  const run = job.steps.find((s: any) => s.run?.includes("dco:check")).run;
  assert.match(run, /dco:check -- --base "\$BASE" --head "\$HEAD"/);
});

test("DCO2 config: individual remediation only; members are not exempt", () => {
  const cfg = parse(readFileSync(new URL("../../.github/dco.yml", import.meta.url), "utf8"));
  assert.deepEqual(cfg, { allowRemediationCommits: { individual: true, thirdParty: false } });
});
