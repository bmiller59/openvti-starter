// Check that every commit in <base>..<head> carries a DCO sign-off (CONTRIBUTING.md#developer-certificate-of-origin-dco).
//   npm run dco:check                          the commits on this branch that are not on origin/main
//   npm run dco:check -- --base <rev> --head <rev>
// Merge commits and GitHub bot commits are skipped; every other commit needs `Signed-off-by: Name <email>` matching its
// author or committer (`git commit -s` writes it), or an individual remediation commit later in the range. The rules
// follow DCO2, the app the OpenVTC organisation uses (scripts/lib/dco.ts). The dco workflow runs this on each pull request.
// Exit codes: 0 every commit passes, 1 at least one fails, 2 bad arguments or git failed.
import "./lib/cli.js";
import { execFileSync } from "node:child_process";
import { checkDco, type DcoCommit } from "./lib/dco.js";

const argv = process.argv.slice(2);
const value = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--base" || argv[i] === "--head") { if (!argv[++i] || argv[i].startsWith("--")) bad(`${argv[i - 1]} needs a value`); }
  else bad(`unknown argument ${argv[i]}`);
}
function bad(msg: string): never { console.error(`dco:check: ${msg}. Usage: npm run dco:check -- [--base <rev>] [--head <rev>]`); process.exit(2); }

const base = value("--base") ?? "origin/main", head = value("--head") ?? "HEAD";
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
let shas: string[];
try {
  for (const r of [base, head]) git("rev-parse", "--verify", "--quiet", `${r}^{commit}`);
  shas = git("rev-list", "--reverse", `${base}..${head}`).split("\n").filter(Boolean);
} catch {
  bad(`cannot resolve ${base}..${head} (fetch it first, or pass --base)`);
}
const commits: DcoCommit[] = shas.map((sha) => {
  const [an, ae, cn, ce, parents, ...msg] = git("log", "-1", "--format=%an%x00%ae%x00%cn%x00%ce%x00%P%x00%B", sha).split("\0");
  return { sha, parents: parents.split(" ").filter(Boolean).length, author: { name: an, email: ae }, committer: { name: cn, email: ce }, message: msg.join("\0") };
});
const results = checkDco(commits);
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.sha.slice(0, 12)} ${r.reason}`);
const failed = results.filter((r) => !r.ok);
if (!results.length) console.log(`No commits in ${base}..${head}.`);
if (failed.length) {
  console.log(`\n${failed.length} of ${results.length} commit(s) lack a valid sign-off. To fix: CONTRIBUTING.md#fixing-a-missing-sign-off`);
  process.exit(1);
}
