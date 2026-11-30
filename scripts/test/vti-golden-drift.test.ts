// The VTI golden drift alarm (scripts/lib/vti-golden-drift.ts) against a fake fetch: same, drift, a removed file, network
// failures; and static checks of .github/workflows/vti-golden-drift.yml. No network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { checkDrift, EXIT, headUrl, lastTouchUrl, rawUrl, report, sha256, summary, type FetchLike, type Source } from "../lib/vti-golden-drift.js";

const SLUG = "OpenVTC/verifiable-trust-infrastructure";
const PATH = "vta-service/tests/it/hcp_demo.transcript.golden.txt";
const VENDORED = "line one\nline two\nline three\n";
const source = (text = VENDORED): Source => ({
  repository: `https://github.com/${SLUG}`,
  path: PATH,
  commit: "3a1abb27d4e9ef4f938a356501f67523b5b6f533",
  files: { "hcp_demo.transcript.golden.txt": sha256(text) },
});
const HEAD = { sha: "b".repeat(40), html_url: "https://github.com/x/y/commit/bbbb", commit: { message: "Merge main\n\nbody", committer: { date: "2026-11-30T01:00:00Z" } } };
const TOUCH = { sha: "c".repeat(40), html_url: "https://github.com/x/y/commit/cccc", commit: { message: "hcp: add a field", committer: { date: "2026-11-29T01:00:00Z" } } };

type Reply = { status: number; body?: string } | Error;
function fakeFetch(routes: Record<string, Reply>) {
  const calls: { url: string; headers?: Record<string, string> }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init?.headers });
    const r = routes[url];
    if (r === undefined) throw new Error(`unexpected fetch ${url}`);
    if (r instanceof Error) throw r;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body ?? "" };
  };
  return { f, calls };
}
const RAW = rawUrl(SLUG, "main", PATH);
const META = { [headUrl(SLUG, "main")]: { status: 200, body: JSON.stringify(HEAD) }, [lastTouchUrl(SLUG, "main", PATH)]: { status: 200, body: JSON.stringify([TOUCH]) } };

test("same: main's file has the vendored sha256, exit 0, and no API call is made", async () => {
  const { f, calls } = fakeFetch({ [RAW]: { status: 200, body: VENDORED } });
  const r = await checkDrift({ source: source(), vendored: VENDORED, fetch: f });
  assert.equal(r.kind, "same");
  assert.equal(EXIT[r.kind], 0);
  assert.deepEqual(calls.map((c) => c.url), [RAW]);
  assert.match(report(r, source()), /^ok: .*matches/);
  assert.match(summary(r, source()), /No drift/);
});

test("drift: exit 1, with main's head, the last commit that touched the file and a unified diff", async () => {
  const changed = VENDORED.replace("line two\n", "line two\nline two and a half\n");
  const { f, calls } = fakeFetch({ [RAW]: { status: 200, body: changed }, ...META });
  const r = await checkDrift({ source: source(), vendored: VENDORED, fetch: f, token: "t0ken" });
  assert.equal(r.kind, "drift");
  assert.equal(EXIT[r.kind], 1);
  if (r.kind !== "drift") return;
  assert.equal(r.upstreamSha256, sha256(changed));
  assert.equal(r.head?.sha, HEAD.sha);
  assert.equal(r.head?.message, "Merge main");
  assert.equal(r.lastTouch?.sha, TOUCH.sha);
  assert.match(r.diff, /^--- vendored .*\(3a1abb27\)$/m);
  assert.match(r.diff, /^\+\+\+ VTI main .*\(bbbbbbbb\)$/m);
  assert.match(r.diff, /^\+line two and a half$/m);
  // The token goes to the API only, never to the raw host.
  assert.equal(calls.find((c) => c.url === RAW)?.headers?.Authorization, undefined);
  assert.equal(calls.find((c) => c.url.startsWith("https://api.github.com/"))?.headers?.Authorization, "Bearer t0ken");
  const out = report(r, source());
  assert.match(out, /^DRIFT: /);
  assert.ok(out.includes(HEAD.sha) && out.includes(TOUCH.sha) && out.includes("+line two and a half"));
  const md = summary(r, source());
  assert.match(md, /```diff\n[\s\S]*\+line two and a half[\s\S]*\n```/);
});

test("drift: the file gone from main is drift, not a pass", async () => {
  const { f } = fakeFetch({ [RAW]: { status: 404, body: "404: Not Found" }, ...META, [lastTouchUrl(SLUG, "main", PATH)]: { status: 200, body: "[]" } });
  const r = await checkDrift({ source: source(), vendored: VENDORED, fetch: f });
  assert.equal(r.kind, "drift");
  if (r.kind !== "drift") return;
  assert.equal(r.removed, true);
  assert.equal(r.lastTouch, null);
  assert.match(report(r, source()), /is gone/);
});

test("drift: commit details failing to load still report drift (exit 1)", async () => {
  const { f } = fakeFetch({ [RAW]: { status: 200, body: "other\n" }, [headUrl(SLUG, "main")]: { status: 403 }, [lastTouchUrl(SLUG, "main", PATH)]: new Error("ECONNRESET") });
  const r = await checkDrift({ source: source(), vendored: VENDORED, fetch: f });
  assert.equal(r.kind, "drift");
  if (r.kind !== "drift") return;
  assert.equal(r.head, null);
  assert.match(r.metaError ?? "", /HTTP 403.*ECONNRESET/);
});

test("network error: exit 2 with a clear message, never a pass; retried once", async () => {
  const { f, calls } = fakeFetch({ [RAW]: new Error("getaddrinfo ENOTFOUND raw.githubusercontent.com") });
  const r = await checkDrift({ source: source(), vendored: VENDORED, fetch: f });
  assert.equal(r.kind, "network");
  assert.equal(EXIT[r.kind], 2);
  assert.equal(calls.length, 2);
  assert.match(report(r, source()), /not a pass.*ENOTFOUND/);
  assert.match(summary(r, source()), /Could not check/);
});

test("network error: a server error or rate limit on the file is exit 2, not drift", async () => {
  for (const status of [500, 503, 429, 403]) {
    const { f } = fakeFetch({ [RAW]: { status } });
    const r = await checkDrift({ source: source(), vendored: VENDORED, fetch: f });
    assert.equal(r.kind, "network", `HTTP ${status}`);
    if (r.kind === "network") assert.match(r.message, new RegExp(`HTTP ${status}`));
  }
});

test("local: a vendored file that does not match its own SOURCE.json is exit 3, before any fetch", async () => {
  const { f, calls } = fakeFetch({});
  const r = await checkDrift({ source: source("something else"), vendored: VENDORED, fetch: f });
  assert.equal(r.kind, "local");
  assert.equal(EXIT[r.kind], 3);
  assert.equal(calls.length, 0);
});

test("the real vendored golden matches its SOURCE.json", async () => {
  const dir = new URL("../../packages/hcp-agent-client/test/vectors/vta-a9/", import.meta.url);
  const s = JSON.parse(readFileSync(new URL("SOURCE.json", dir), "utf8")) as Source;
  const text = readFileSync(new URL("hcp_demo.transcript.golden.txt", dir), "utf8");
  const { f } = fakeFetch({ [rawUrl(SLUG, "main", s.path)]: { status: 200, body: text } });
  assert.equal((await checkDrift({ source: s, vendored: text, fetch: f })).kind, "same");
});

test("workflow: daily, manual and path-limited pull requests; read-only; actions pinned to SHAs", () => {
  const wf = parse(readFileSync(new URL("../../.github/workflows/vti-golden-drift.yml", import.meta.url), "utf8"));
  assert.ok(wf.on.schedule?.[0]?.cron, "a schedule");
  assert.ok("workflow_dispatch" in wf.on);
  const paths: string[] = wf.on.pull_request?.paths ?? [];
  assert.ok(paths.length > 0, "pull_request must be limited by paths, or VTI drift fails unrelated PRs");
  for (const p of ["packages/hcp-agent-client/test/vectors/vta-a9/hcp_demo.transcript.golden.txt", "packages/hcp-agent-client/test/vectors/vta-a9/SOURCE.json", "scripts/vti-golden-drift.ts", "scripts/lib/vti-golden-drift.ts", ".github/workflows/vti-golden-drift.yml"]) {
    assert.ok(paths.includes(p), p);
  }
  assert.equal(wf.on.push, undefined);
  assert.deepEqual(wf.permissions, { contents: "read" });
  for (const job of Object.values(wf.jobs) as { permissions?: unknown; steps: { uses?: string; run?: string }[] }[]) {
    assert.equal(job.permissions, undefined, "no job widens the permissions");
    for (const s of job.steps) if (s.uses) assert.match(s.uses, /@[0-9a-f]{40}$/, s.uses);
    assert.ok(job.steps.some((s) => s.run === "npm run vti:golden-drift"));
  }
  const scripts = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).scripts;
  assert.equal(scripts["vti:golden-drift"], "tsx scripts/vti-golden-drift.ts");
});
