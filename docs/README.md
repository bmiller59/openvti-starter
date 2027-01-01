# Docs index

Back to the [repo README](../README.md). Everything here is for a local playground; read [SECURITY.md](SECURITY.md) first.

## Start here

- [developer-kit.md](developer-kit.md): build your own Python or TypeScript app with wallet sign-in and HCP memory, using the VTA developer kit against this stack.
- [What do you want to build?](../README.md#what-do-you-want-to-build): one start command per kind of work.
- [phone-sign-in.md](phone-sign-in.md): sign in to the demo page from a real phone (Tessero Keyring), over public tunnels.
- [TRY-THIS.md](TRY-THIS.md): guided exercises, easy to advanced, with expected output.
- [TRACKS.md](TRACKS.md): project ideas and which template fits each.
- [EVENT.md](EVENT.md): checklist for organisers running a build day.

## Concepts

- [trust-tasks/README.md](trust-tasks/README.md): what Trust Tasks are, how to find, use, develop and evaluate them (six short chapters plus templates).
- [VTC.md](VTC.md): the community (VTC) side: join, approve, the sessionless member.
- [ARCHITECTURE.md](ARCHITECTURE.md): code tour, what talks to what, how identities are made, how to extend.

## Operate

- [STATUS.md](STATUS.md): what works in which mode, and what was and was not verified.
- [MODES.md](MODES.md): local, tunnel (messaging on public quick tunnels) and farm: what each gives, caveats, switching, troubleshooting.
- [BINARIES.md](BINARIES.md): `RUNTIME=binary`: run the VTA and VTC as host binaries instead of Docker (env vars, limits).
- [FARM.md](FARM.md): the hosted VTA Farm mode, canary and troubleshooting.
- [PINS.md](PINS.md): pinned versions, building the images, drift checks (and [PINS_LOG.md](../PINS_LOG.md)).
- [VERIFY.md](VERIFY.md): how to check what you run (digest, signature, SBOM, labels, building yourself and comparing), and what that does and does not prove.
- [IMAGES.md](IMAGES.md): pulling the prebuilt images (the default) or building them locally, sharing them with `docker save`/`load`, and how publishing works.
- [hcp-step-5-run-book.md](hcp-step-5-run-book.md): the real-phone run that decides whether the demo school sites, now on the developer kit's library, pass connect, confirm, restart and revoke. Not yet run.

## Reference

- [CHEATSHEET.md](CHEATSHEET.md): endpoints, task names, env vars, common errors.
- [VTC-SURFACE.md](VTC-SURFACE.md): who can call which VTC task (stranger, applicant, member, admin).
- [ROOMS.md](ROOMS.md): read and post to a data room from the command line or an app; open and attributed room walkthroughs (both live), notes, files, search, limits.
- [two-use-cases.md](two-use-cases.md): start here for the two demos, "Sign in with your VTA" (OIDC) and HCP consent: exact commands, what each proves, what is a stand-in.
- [third-party-apps.md](third-party-apps.md): oauth2-proxy, Grafana and Gitea signing in through the OIDC provider: tested settings, what fails without them, `npm run apps:up` / `apps:check`.
- [oidc-sign-in-demo.md](oidc-sign-in-demo.md): a "Sign in with your VTA" button on a demo school page (OIDC code + PKCE against the VTA's OIDC provider): headless tests, the lab run, and why the pinned VTA image cannot host the provider yet.
- [APPROVALS.md](APPROVALS.md): approve a gated task on a second device (a software approver first): `npm run approvals:demo`.
- [MOBILE-WALLET.md](MOBILE-WALLET.md): what a phone wallet could add, what was and was not checked.
- [MOBILE-APP.md](MOBILE-APP.md): the Capacitor mobile starter (pocket approver): why Capacitor, how to run it, what was verified.
- [MESSAGING.md](MESSAGING.md): what messaging gives in tunnel mode, the TSP ping client, and where it stops (the ping and its pong, and the credential frames, are verified; DIDComm is not).
- [ROLES.md](ROLES.md): roles lab: personas, separation of duties, lifecycle, strict mode (`npm run roles:matrix`).
- [trust-tasks/06-troubleshooting-and-glossary.md](trust-tasks/06-troubleshooting-and-glossary.md): error causes and a glossary.

## Security

- [SECURITY.md](SECURITY.md): where every secret lives, what not to do, a hardening ladder, `npm run security:check` and a checklist.
