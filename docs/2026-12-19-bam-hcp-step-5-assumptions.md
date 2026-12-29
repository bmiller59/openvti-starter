# Step 5 (school demo sites on the native library): assumptions, 2026-12-19

Scope: step 5 of `native-hcp-developer-plan.md` in the VTI repository (`docs/05-design-notes/`): the demo school sites call
the developer kit's TypeScript library in process and drop the fork binary, show the visitor what arrived and wait for
the confirm. Branch `feat/hcp-step5-native-sites`, local only, nothing pushed. The note
(`native-hcp-developer.md`) wins over the plan.

## Status, plainly

- **Built:** the sites run a visit on `@vta-developer-kit/hcp` in process (`examples/hcp-schools/hcp-site/native-session.mjs`,
  `examples/hcp-schools/lib/nativeHost.mjs`); the helper binary, its pin and installer, its parser, the CLI session and its fake are removed.
- **Tested headless:** against the kit's fake VTA with a simulated phone: connect, the confirm gate, decline, a no and a
  never-answered request, restart over the sealed store (confirmed, unconfirmed, expired, revoked while down), revoke,
  expiry, one scan, no token in any output, the model called only after the confirm, the real `server.mjs` stopping.
- **NOT done on the plan's terms.** "Done" is both sites passing connect, confirm, restart and revoke against a local
  VTA and mediator with a real phone, with no module. That run has not been made. The exact steps are in
  [hcp-step-5-run-book.md](hcp-step-5-run-book.md). Until it is run and recorded, step 5 is not done.
- **Not run at all:** a real VTA, mediator or phone; the DIDComm leg through a real mediator (the kit's connector is tested
  against a stand-in only); `docker` (removed); the browser check of the sidebar (removed, not ported); `npm run check:generic`
  and `check:docs` could not run here (the root dependencies are not installed); their rules were checked by hand on the changed files.

## What was investigated (read, not assumed)

- The kit's public surface (`packages/hcp/src`: `HcpKitClient`, `restoreGrants`, `confirm`, `ConnectScan`, `RecordStore`,
  `didcommConnector`, host rules, the fake VTA and `createKit`), its assumptions document (S4-8: no real inbox) and its
  tests, to build the visit on them.
- That the kit's request has no duration field, that a purpose is sent as `{ code, description: code }`, that
  `restoreGrants` checks each grant at the VTA, that an unconfirmed read says `displayOnly` and a write is refused.
- That the kit offers neither a DID resolver nor a mediator inbox nor a QR encoder, and that the VTA's `localhost:8100`
  DID of local mode breaks its host rules (so the real run is in tunnel mode).
- The repository's rules: `check:generic` forbids personal names, dev paths and concrete DIDs in tracked files; `check:docs`
  checks links and npm script names. No `CONTRIBUTING` file: the commit rule is the shared one (signed, signed off).

## Assumptions

**A5-1. The kit is a local path dependency.** `examples/hcp-schools/package.json` names `@vta-developer-kit/hcp` as a `file:`
path to the kit's step-4 worktree (`packages/hcp`, built). Reason: the kit repository does not exist upstream (plan G1), so
there is nothing to publish from. The path is machine-specific and the lockfile records it. **Fallback (same tier):** a
published package once the kit repository exists (change one line and the lockfile), or until then a packed tarball
(`npm pack` in the kit) committed outside this repository and named in the same line.

**A5-2. The way in is a typed VTA address.** The sites ask for the visitor's VTA address and call `requestAccess`; the
person approves in Keyring's Requests list, with no code and no number (the plan's step-3 fallback shape). Reason: it is
the one path the kit supports end to end today. **Fallback:** one scan (A5-3).

**A5-3. One scan is built and tested but off in the sites.** `createNativeSession` takes `startScan` and `qr`, and a test
runs it on the kit's `ScriptedInbox` (code shown, legacy answer yes or no, number, approve, arrive, confirm). The sites do
not pass them, so `oneScan` is false and the page shows the address box. Reason: the kit provides no inbox on a mediator
for the site's `did:peer` (its S4-8) and this site has no QR encoder (the old one redrew the helper's terminal drawing).
**Fallback:** write the inbox over `@openvtc/vti-didcomm-js`'s `MediatorSession` (it must accept the anoncrypt frame the
signed answer may use) and add a QR library; then pass both in `server.mjs`. `HCP_SITE_MEDIATOR_DID` is accepted and ignored, with a log line.

**A5-4. The Docker image and compose file are removed.** The image installed the old binary, and the library is a `file:`
dependency outside the Docker build context, so it cannot be installed in the image. Reason: dropping the binary leaves
nothing the image could run until A5-1's fallback exists. **Fallback:** restore a Dockerfile that `npm ci`s the published
package. `schools-start.sh` is the supported way to run.

**Changed 2026-12-28:** the purpose sent is a URI (`SCHOOL_PURPOSE_URI`, one per school in `schools-start.sh`), with the
school's sentence as its description and the school as `requestingParty`. The lab VTA names the two URIs and its Client
Operator (`vta-entrypoint.sh`, first boot). This replaces A5-5's purpose below. `HCP_SITE_ALLOW_PRIVATE` (A5-12) covers a private-name https lab.

**A5-5. What the sites ask for.** (Changed 2026-12-28: the default is `general_preferences`, the category Keyring files every note
under; with `profile`, which is not a registered HCP category, an approval arrived empty.) `SCHOOL_CATEGORIES` (then default `profile`) and a purpose equal to `SCHOOL_PURPOSE_TEXT`
(the library sends the purpose's code as its own description, so the phone shows that text). Actions: read only. Reason:
HCP categories are free strings and the old binary used the person's agent memory instead; no registry of purposes exists
to cite. **Fallback:** set `SCHOOL_CATEGORIES` to what the phone files the entries under (the run-book's setup 4); a
registered purpose URI plus a description when the kit's request has a description field (a gap to report to the kit).

**A5-6. No expiry request.** `SCHOOL_EXPIRES` (7200 s) is gone: the kit's request has no duration, so the VTA and person
decide (the library caps a grant at 24 hours). **Fallback:** add `expiresIn` to the kit's request and send it.

**A5-7. One read, twice.** On arrival the site reads once, with no category (everything the grant covers) under the
purpose, and shows it; after the confirm it reads again (not display-only) and fills the form from that. It never uses the
first. Reason: `displayOnly` marks the first read and the note says the visitor confirms before use. The old two fixed
questions to agent memory are gone (a query has no free-text question). **Fallback:** read once and reuse the entries
after the confirm (saves a round trip; the entries are the same).

**A5-8. How a revocation reaches the site.** The visit asks the VTA about the grant (`readGrant`) every 5 seconds, and
also listens for the library's `revoked` and `expired` events. Reason: the library marks a connection ended when the VTA
answers `invalid-token` or sends a notice on an open wire, and this site cannot know which happens first. The 5 second
interval is a constant in `native-session.mjs` (`pollMs`). **Fallback:** the notice alone (less traffic, a revocation
shows only on the next use).

**A5-9. Restart.** The site seals the address of the last VTA in the kit's record store (`site:last-vta`) and, at start,
asks the library to restore that VTA's grants (`restoreGrants`); it goes on from the first still granted, confirmed or
not, or shows an ended one as ended. One visitor, so one grant. A deliberate stop leaves the grant in the store: it is the
person's to revoke. **Fallback:** forget the address on stop (a restart then means connecting again).

**A5-10. Keys at rest.** The client's key (`identity.seed`) and the seal key (`seal.key`) are 32 random bytes in files of
mode 0600 in `HCP_SITE_IDENTITY` (mode 0700), beside the sealed records. The seal protects a copied `sessions.json`, not a
reader of the whole folder; a plain server has no keychain. Same standing as the old visit folders' file secure store, and
demo only. **Fallback:** a keychain-backed `RecordBackend` in the kit (its `BackendProtection: "secret-store"`).

**A5-11. DIDComm leg only.** The library's `didcommConnector` is used (`legs: ["didcomm"]`). The kit does not provide TSP
over a mediator; a VTA that advertises both is reached on DIDComm. Reason: the kit's own note. **Fallback:** none needed
for the acceptance run; the TSP leg when the kit has it.

**A5-12. Egress.** The library's default policy (public https and wss hosts) applies. `HCP_SITE_ALLOW_INSECURE=1` sets
`allowInsecure` and `allowPrivate` on the mediator link and DID resolution only; the host rules on the VTA's DID are the
kit's and are not relaxed. **Fallback:** none: a lab on private names needs the kit to offer an override.

**A5-13. Removed tests, replaced.** The old tests of the helper's session, parser, identity carry and install script, and
the opt-in browser check of the sidebar, are removed with the code they tested. Their claims are replaced where they still
mean something (restart, revoke, once-per-notes model call, no secret in the log, stop on a signal) in `native.test.mjs` and
`shutdown.test.mjs`. Not replaced: the browser sidebar check (the page's layout is unchanged, but it has not been
re-run). **Fallback:** port it to a stub session behind `createSite`.

**A5-14. Trace labels.** The sidebar's technical names for steps the library sends come from the kit's task table
(`hcp/entries/query/0.1`, `hcp/grants/request/0.1`, `hcp/grants/relinquish/0.1`); the one-scan code flow and the phone's
messages keep the names they had. The "Command" label is gone with the command. Steps the site cannot see stay marked as reported by the phone.

**A5-15. Headless clock.** The tests drive the kit's virtual clock with a `sleep` that also yields to the event loop;
with the kit's own (a bare microtask) a waiting visit spins and starves the test. This is a property of the tests, not the site.

## Same-tier summary for review

| Choice | Chosen | Fallback |
|---|---|---|
| Kit dependency | local `file:` path | published package; packed tarball |
| Way in | typed address | one scan with a host inbox and a QR library |
| Revocation | poll 5 s plus events | events only |
| Restart | sealed last VTA, `restoreGrants` | connect again |
| Keys at rest | files 0600 | keychain backend |
