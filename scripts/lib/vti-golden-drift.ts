// The drift alarm for VTI's HCP demo golden transcript (A9), vendored in packages/hcp-agent-client/test/vectors/vta-a9/.
// Pure apart from the injected fetch and the `diff` call, so the tests run it against a fake fetch.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

export const VENDORED_DIR = "packages/hcp-agent-client/test/vectors/vta-a9";
export const UPSTREAM_BRANCH = "main";

/** Exit codes: 0 same, 1 drift, 2 could not fetch (never a pass), 3 the vendored copy is inconsistent with its own SOURCE.json. */
export const EXIT = { same: 0, drift: 1, network: 2, local: 3 } as const;

export interface Source {
  repository: string;
  path: string;
  commit: string;
  files: Record<string, string>;
}

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  statusText?: string;
  text(): Promise<string>;
}>;

export interface CommitInfo { sha: string; date?: string; message?: string; url?: string }

export type DriftResult =
  | { kind: "same"; sha256: string; commit: string }
  | { kind: "drift"; vendoredSha256: string; upstreamSha256: string | null; removed: boolean; head: CommitInfo | null; lastTouch: CommitInfo | null; metaError?: string; diff: string }
  | { kind: "network"; message: string }
  | { kind: "local"; message: string };

export const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

/** owner/repo from a https://github.com/owner/repo URL. */
export function repoSlug(repository: string): string {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(repository);
  if (!m) throw new Error(`SOURCE.json repository is not a github.com URL: ${repository}`);
  return m[1];
}

export const rawUrl = (slug: string, ref: string, path: string) => `https://raw.githubusercontent.com/${slug}/${ref}/${path}`;
export const headUrl = (slug: string, ref: string) => `https://api.github.com/repos/${slug}/commits/${ref}`;
export const lastTouchUrl = (slug: string, ref: string, path: string) =>
  `https://api.github.com/repos/${slug}/commits?sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&per_page=1`;

class FetchError extends Error {}

async function get(fetch: FetchLike, url: string, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; body: string }> {
  let last = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (r.ok || r.status === 404) return { status: r.status, body: await r.text() };
      last = `HTTP ${r.status}${r.statusText ? " " + r.statusText : ""}`;
      if (r.status < 500 && r.status !== 429) break; // 403 (rate limit), 401: retrying will not help
    } catch (e) {
      const cause = (e as { cause?: { code?: string; message?: string } }).cause; // undici puts the real reason here
      last = [(e as Error).message || String(e), cause?.code ?? cause?.message].filter(Boolean).join(": ");
    }
  }
  throw new FetchError(`${url}: ${last}`);
}

const toCommit = (c: { sha?: string; html_url?: string; commit?: { message?: string; committer?: { date?: string } } }): CommitInfo | null =>
  c?.sha ? { sha: c.sha, date: c.commit?.committer?.date, message: c.commit?.message?.split("\n")[0], url: c.html_url } : null;

/** A unified diff of two texts via `diff -u` (exit 1 means they differ). */
export function unifiedDiff(a: string, b: string, labelA: string, labelB: string): string {
  const dir = mkdtempSync(join(tmpdir(), "vti-golden-"));
  try {
    writeFileSync(join(dir, "a"), a);
    writeFileSync(join(dir, "b"), b);
    const r = spawnSync("diff", ["-u", "--label", labelA, "--label", labelB, join(dir, "a"), join(dir, "b")], { encoding: "utf8", maxBuffer: 1 << 26 });
    if (r.error) return `(no diff: could not run diff: ${r.error.message})`;
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface CheckOptions {
  source: Source;
  vendored: string;
  fetch: FetchLike;
  token?: string;
  branch?: string;
  timeoutMs?: number;
}

export async function checkDrift(o: CheckOptions): Promise<DriftResult> {
  const branch = o.branch ?? UPSTREAM_BRANCH;
  const timeoutMs = o.timeoutMs ?? 30_000;
  const name = basename(o.source.path);
  const pinned = o.source.files?.[name];
  if (!pinned) return { kind: "local", message: `SOURCE.json has no sha256 for ${name}` };
  const vendoredSha256 = sha256(o.vendored);
  if (vendoredSha256 !== pinned) {
    return { kind: "local", message: `the vendored ${name} (sha256 ${vendoredSha256}) does not match SOURCE.json (${pinned}); fix the vendored copy first` };
  }
  let slug: string;
  try { slug = repoSlug(o.source.repository); } catch (e) { return { kind: "local", message: (e as Error).message }; }

  // The file itself needs no auth (public repo, raw host). The API calls use the token when there is one (Actions).
  const api: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "openvti-starter-vti-golden-drift" };
  if (o.token) api.Authorization = `Bearer ${o.token}`;
  let upstream: { status: number; body: string };
  try {
    upstream = await get(o.fetch, rawUrl(slug, branch, o.source.path), { "User-Agent": api["User-Agent"] }, timeoutMs);
  } catch (e) {
    return { kind: "network", message: `could not fetch the golden from VTI ${branch}: ${(e as Error).message}` };
  }
  const removed = upstream.status === 404;
  const upstreamSha256 = removed ? null : sha256(upstream.body);
  if (upstreamSha256 === pinned) return { kind: "same", sha256: pinned, commit: o.source.commit };

  // Drift is established; the commit details are best effort and never turn drift into a pass.
  let head: CommitInfo | null = null;
  let lastTouch: CommitInfo | null = null;
  const errors: string[] = [];
  try {
    const r = await get(o.fetch, headUrl(slug, branch), api, timeoutMs);
    head = r.status === 404 ? null : toCommit(JSON.parse(r.body));
  } catch (e) { errors.push(`head commit: ${(e as Error).message}`); }
  try {
    const r = await get(o.fetch, lastTouchUrl(slug, branch, o.source.path), api, timeoutMs);
    const list = r.status === 404 ? [] : JSON.parse(r.body);
    lastTouch = Array.isArray(list) && list.length ? toCommit(list[0]) : null;
  } catch (e) { errors.push(`last commit touching the file: ${(e as Error).message}`); }

  const diff = unifiedDiff(
    o.vendored,
    removed ? "" : upstream.body,
    `vendored ${o.source.path} (${o.source.commit.slice(0, 8)})`,
    removed ? `VTI ${branch}: file not found (moved or deleted)` : `VTI ${branch} ${o.source.path}${head ? ` (${head.sha.slice(0, 8)})` : ""}`,
  );
  return { kind: "drift", vendoredSha256, upstreamSha256, removed, head, lastTouch, ...(errors.length ? { metaError: errors.join("; ") } : {}), diff };
}

const fmtCommit = (c: CommitInfo | null) => (c ? `${c.sha}${c.date ? ` (${c.date})` : ""}${c.message ? ` ${c.message}` : ""}` : "unknown");

export const RESPOND = `What to do: packages/hcp-agent-client/README.md ("When the VTI golden drift alarm fires").`;

/** The console report for a result. */
export function report(r: DriftResult, source: Source, branch = UPSTREAM_BRANCH): string {
  switch (r.kind) {
    case "same":
      return `ok: VTI ${branch}'s ${source.path} matches the vendored copy (sha256 ${r.sha256}, vendored from ${r.commit.slice(0, 8)}).`;
    case "network":
      return `ERROR (not a pass): ${r.message}\nThe check could not run; nothing is known about drift. Retry, or check https://www.githubstatus.com/.`;
    case "local":
      return `ERROR: ${r.message}`;
    case "drift":
      return [
        `DRIFT: VTI ${branch}'s ${source.path} ${r.removed ? "is gone (moved or deleted)" : "differs from the vendored copy"}.`,
        `  vendored         ${r.vendoredSha256} (from ${source.commit})`,
        `  VTI ${branch.padEnd(12)} ${r.upstreamSha256 ?? "(no file)"}`,
        `  ${branch} head        ${fmtCommit(r.head)}`,
        `  last change      ${fmtCommit(r.lastTouch)}`,
        ...(r.metaError ? [`  (commit details incomplete: ${r.metaError})`] : []),
        RESPOND,
        "",
        r.diff,
      ].join("\n");
  }
}

/** The GitHub Actions job summary (markdown) for a result. */
export function summary(r: DriftResult, source: Source, branch = UPSTREAM_BRANCH): string {
  const head = "## VTI HCP demo golden drift\n\n";
  switch (r.kind) {
    case "same":
      return `${head}No drift: VTI \`${branch}\` matches the vendored \`${basename(source.path)}\` (vendored from \`${source.commit.slice(0, 8)}\`).\n`;
    case "network":
      return `${head}**Could not check (not a pass):** ${r.message}\n`;
    case "local":
      return `${head}**Vendored copy inconsistent:** ${r.message}\n`;
    case "drift": {
      const link = (c: CommitInfo | null) => (c ? `[\`${c.sha.slice(0, 8)}\`](${c.url ?? ""})${c.message ? ` ${c.message.replace(/[<>]/g, "")}` : ""}${c.date ? ` (${c.date})` : ""}` : "unknown");
      return [
        `${head}**Drift:** VTI \`${branch}\`'s \`${source.path}\` ${r.removed ? "is gone (moved or deleted)" : "differs from the vendored copy"}.`,
        "",
        `- vendored from: \`${source.commit}\``,
        `- \`${branch}\` head: ${link(r.head)}`,
        `- last change to the file: ${link(r.lastTouch)}`,
        ...(r.metaError ? [`- commit details incomplete: ${r.metaError}`] : []),
        "",
        RESPOND,
        "",
        "```diff",
        r.diff.replace(/```/g, "``​`"),
        "```",
        "",
      ].join("\n");
    }
  }
}
