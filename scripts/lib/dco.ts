// The DCO sign-off rules, as a pure function over a list of commits. They follow DCO2 (github.com/cncf/dco2,
// dco2/src/dco/check/mod.rs), the GitHub App that enforces the DCO on the OpenVTC organisation's repositories, so a commit
// that passes here passes there:
//   - a merge commit (more than one parent) is skipped;
//   - a commit authored by a GitHub bot is skipped (DCO2 asks GitHub; here: an author email ending in
//     [bot]@users.noreply.github.com);
//   - otherwise the message needs a line `Signed-off-by: Name <email>` whose name AND email match the author or the
//     committer (case-insensitive);
//   - an individual remediation commit fixes a commit in the same pull request: a commit that is itself properly signed
//     off and says `I, Name <email>, hereby add my Signed-off-by to this commit: <sha>`, where Name <email> is the
//     failing commit's author or committer. Third-party remediation (on someone else's behalf) is not accepted.
// DCO2's "skip organisation members" option is not mirrored: this repository requires a sign-off from everyone.
// Only the commits of a pull request are checked; history already on main is not (CONTRIBUTING.md#developer-certificate-of-origin-dco).

export type Person = { name: string; email: string };
export type DcoCommit = { sha: string; parents: number; author: Person; committer: Person; message: string };
export type DcoResult = { sha: string; ok: boolean; reason: string };

const SIGN_OFF = /^Signed-off-by: (.*) <(.*)>\s*$/gim;
const REMEDIATION = /^I, (.*) <(.*)>, hereby add my Signed-off-by to this commit: (.*?)\s*$/gim;
const same = (a: Person, b: Person) =>
  a.name.toLowerCase() === b.name.toLowerCase() && a.email.toLowerCase() === b.email.toLowerCase();
const matchesCommit = (p: Person, c: DcoCommit) => same(p, c.author) || same(p, c.committer);
const isBot = (c: DcoCommit) => c.author.email.toLowerCase().endsWith("[bot]@users.noreply.github.com");

export const signOffs = (message: string): Person[] =>
  [...message.matchAll(SIGN_OFF)].map((m) => ({ name: m[1].trim(), email: m[2].trim() }));

function signOffProblem(c: DcoCommit): string | null {
  const s = signOffs(c.message);
  if (!s.length) return "no Signed-off-by line";
  if (!s.some((p) => matchesCommit(p, c))) {
    return `no Signed-off-by matches the author (${c.author.name} <${c.author.email}>) or the committer (${c.committer.name} <${c.committer.email}>)`;
  }
  return null;
}

/** Check the commits of one pull request, oldest first. */
export function checkDco(commits: DcoCommit[]): DcoResult[] {
  // Remediations count only from commits that are themselves properly signed off, and only for their own author/committer.
  const remediated = new Set<string>();
  for (const c of commits) {
    if (c.parents > 1 || signOffProblem(c)) continue;
    for (const m of c.message.matchAll(REMEDIATION)) {
      const who = { name: m[1].trim(), email: m[2].trim() };
      if (matchesCommit(who, c)) remediated.add(`${m[3].toLowerCase()}\n${who.name.toLowerCase()}\n${who.email.toLowerCase()}`);
    }
  }
  return commits.map((c) => {
    if (c.parents > 1) return { sha: c.sha, ok: true, reason: "skipped: merge commit" };
    if (isBot(c)) return { sha: c.sha, ok: true, reason: "skipped: bot commit" };
    const problem = signOffProblem(c);
    if (!problem) return { sha: c.sha, ok: true, reason: "valid sign-off" };
    for (const p of [c.author, c.committer]) {
      if (remediated.has(`${c.sha.toLowerCase()}\n${p.name.toLowerCase()}\n${p.email.toLowerCase()}`)) {
        return { sha: c.sha, ok: true, reason: "valid sign-off in a remediation commit" };
      }
    }
    return { sha: c.sha, ok: false, reason: problem };
  });
}
