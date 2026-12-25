# Contributing

Issues and pull requests are welcome. Before a pull request, run `npm run typecheck` and `npm test`
([docs/COMMANDS.md](docs/COMMANDS.md#maintainer)), and change the docs in the same pull request as the code they describe.

- Sign off every commit (`git commit -s`) under the [Developer Certificate of Origin](https://developercertificate.org/). The DCO check is
  the contribution gate; there is no CLA.
- Merge pull requests with a merge commit, not a squash: a squash merge makes GitHub write a new commit under the account's primary email,
  which can then differ from the sign-off.

## Developer Certificate of Origin (DCO)

By signing off a commit you certify the [DCO 1.1](https://developercertificate.org/): that you wrote the change, or otherwise have the
right to submit it under the repository's license ([Apache-2.0](LICENSE)). A sign-off is a line at the end of the commit message:

```text
Signed-off-by: Your Name <you@example.org>
```

`git commit -s` adds it from your `user.name` and `user.email`. A sign-off is a personal statement: only you can make it for your own
commits. Nobody, a maintainer or a bot, signs off on someone else's behalf, and no workflow in this repository writes commits: where
automation prepares a change, a maintainer commits it with their own sign-off.

### The identity rule

The sign-off must match the commit's **author or committer**, name and email both (case does not matter). Set your identity once per
repository or globally, and use the same address you sign off with:

```sh
git config user.name "Your Name"
git config user.email you@example.org
git log -1 --format='%an <%ae> | %cn <%ce>%n%(trailers:key=Signed-off-by)'   # check the last commit
```

A common mismatch: the author is a GitHub `noreply` address (set by the GitHub web editor or an email-privacy setting) while the sign-off
uses another address. Either sign off with the address the commit is authored with, or change `user.email` and amend.

### What is checked

The `dco` workflow (`.github/workflows/dco.yml`) runs `npm run dco:check` on every pull request. Run it yourself before pushing:

```sh
npm run dco:check                                   # the commits on your branch that are not on origin/main
npm run dco:check -- --base <rev> --head <rev>
```

It follows the rules of [DCO2](https://github.com/cncf/dco2), the app the OpenVTC organisation uses for the same check:

- Every commit of the pull request needs a sign-off matching its author or committer.
- **Merge commits are skipped** (a commit with more than one parent). This covers the "Merge pull request #N" commits GitHub writes on
  `main` when a pull request is merged, and merges of `main` into your branch. The commits being merged are checked on their own.
- **Commits authored by a GitHub bot are skipped** (an author email ending in `[bot]@users.noreply.github.com`, such as Dependabot). A
  bot cannot certify the DCO; a person who changes such a commit, or commits its output, signs off as usual.
- A signed-off **individual remediation commit** can fix your own earlier commit in the same pull request (below). Third-party remediation
  is off ([.github/dco.yml](.github/dco.yml)).

**Edits in the GitHub web editor:** GitHub adds a sign-off to a web commit only when the repository setting "Require contributors to sign
off on web-based commits" is on, so prefer a local commit with `git commit -s`, or add the line yourself in the commit message box.

### Fixing a missing sign-off

On your own branch, before others build on it, rewrite your commits:

```sh
git commit --amend -s --no-edit                    # the last commit
git rebase --signoff origin/main                   # every commit on the branch
git push --force-with-lease
```

If the branch must not be rewritten, add an individual remediation commit instead. Its author must be the author of the failing
commits, and it must be signed off itself:

```sh
git commit -s --allow-empty -F - <<'MSG'
DCO remediation commit for Your Name <you@example.org>

I, Your Name <you@example.org>, hereby add my Signed-off-by to this commit: <full sha of the first commit>
I, Your Name <you@example.org>, hereby add my Signed-off-by to this commit: <full sha of the second commit>
MSG
```

A commit authored by someone else can only be fixed by that person.

### History before the check

The check covers pull requests opened or updated after it was added (2026-12-07). **Commits already on `main` before then are not
covered** and are not rewritten: rewriting a published `main` would break every clone and fork. Most of that history is signed off;
some commits, mostly GitHub merge commits and some early commits, are not. Their status is unchanged by this check, which certifies
nothing about them.
