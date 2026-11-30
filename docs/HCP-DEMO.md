# HCP demo: the environment and the runbook

The Human Context Protocol (HCP) demo: an AI agent asks for a person's context, the person approves on their phone in
Keyring, the agent answers from it, the person revokes and the agent is told. This page is how to run it on this kit:
one command to start the stack, how to link Keyring, the nine script steps, the reset between passes, the fallback and
the teardown. Back to the [docs index](README.md). Read [SECURITY.md](SECURITY.md) first: the stack is public while it runs.

Labels: **[verified]** observed live on this kit with the software stand-in in Keyring's place (`MODE=tunnel`, the image
below, two passes from fresh stacks); **[unverified]** not observed here (the Keyring and phone legs).

## What runs

| Part | What | Where it comes from |
|---|---|---|
| VTA | `vta:hcp-3a1abb27`: VTI `main` at `3a1abb27`, which holds all fifteen HCP V0 tasks (including the person's own subject id on a Management Client's create, and a token's binding checked before its status and expiry), built with the `hcp` feature | [`pins.hcp-demo.json`](../pins.hcp-demo.json), a pins overlay. `pins.json` is not changed |
| Mediator | `mediator:0.58.0-2142e562`: affinidi-messaging-mediator v0.58.0 | the same overlay |
| VTC | `vtc:main-3a1abb27` (the same VTI commit), only with `WITH_VTC=1`; the demo does not need it | the same overlay |
| Mode | `MODE=tunnel`, no community (VTC) | quick tunnels give public hosts, so a phone can reach the stack |
| `[hcp]` | `management_client` (the person's Management Client) and `[hcp.client_operator]` | written into the VTA's config on first boot by `vta-entrypoint.sh` |
| Context | one person-declared entry, "Prefers a window seat", category `general_preferences` | `npm run hcp:demo -- seed` (run by `up`) |

The demo targets this VTI ref, not a release. When a VTI release carries HCP, a pin bump with `hcp` in the features
replaces the overlay.

## Before the day

- Build the VTA image once: `PINS_OVERLAY=pins.hcp-demo.json npm run images:build vta`. It tags `vta:hcp-3a1abb27` and
  `vta:3a1abb27`, plus `vta:local` like every build (heavy, see [IMAGES.md](IMAGES.md)). Or load one that a colleague
  exported (`npm run images:import`). `up` refuses an image built without `hcp` or `tsp`.
- The mediator image: `PINS_OVERLAY=pins.hcp-demo.json npm run images:build mediator` (or import it). It tags
  `mediator:0.58.0-2142e562`, which `up` runs; `up` does not fall back to another mediator (set `MEDIATOR_IMAGE` to choose one).
- Only for `WITH_VTC=1`: `PINS_OVERLAY=pins.hcp-demo.json npm run images:build vtc` tags `vtc:main-3a1abb27`. At this VTI
  commit a 16g build cap with 4 CPUs was not enough (the compiler was killed for memory); `BUILD_MEMORY=22g` built it.
- `cloudflared` on `PATH`.
- To check the image the way a pin is checked: `PINS_OVERLAY=pins.hcp-demo.json npm run pins:verify`. Under an overlay it
  does not print a line for PINS_LOG.md: the overlay is a variant, not a pin.
- The phone: a Keyring development build with HCP switched on. Keyring's repository holds a lab enrolment page (its
  `enrol-page/server.mjs`) that links a phone to a VTA by QR.

## Start the stack

```sh
npm run hcp:demo -- up
```

It starts a fresh `MODE=tunnel` stack with the VTA image above and sets the VTA's `[hcp]` section on first boot:

- `management_client` is the kit's admin DID by default (`HCP_MANAGEMENT_CLIENT=kit`), so the software stand-in can play
  the person. Keyring takes the role in "Link Keyring" below. Set `HCP_MANAGEMENT_CLIENT=<did>` to start with another DID.
- `[hcp.client_operator]` is set, so the consent checklist names the agent's operator instead of
  "Client Operator not configured" **[verified]**. Change it with `HCP_CLIENT_OPERATOR_ID` and `HCP_CLIENT_OPERATOR_NAME`
  (both, or `HCP_CLIENT_OPERATOR_NAME=none` to leave it unset).

`vta setup` takes no `[hcp]` section, so the entrypoint appends one to the generated config on first boot, as the approvals
demo does. It checks the values before setup and refuses to start on a quote, a backslash or a newline.

Then it writes `.hcp-demo.env` at the starter root (git-ignored) and seeds the context (`--no-seed` skips it). The agent
client and the steps below read the file:

| Variable | Value |
|---|---|
| `HCP_VTA_DID` | the VTA's `did:webvh` (new every run) |
| `HCP_MEDIATOR_DID` | the mediator's `did:webvh` (new every run) |
| `HCP_MEDIATOR_URL` | the mediator's public URL |
| `HCP_VTA_IMAGE`, `HCP_MEDIATOR_IMAGE` | the images this run uses |
| `HCP_VTA_URL` | the VTA's public URL |
| `HCP_MANAGEMENT_CLIENT` | the DID the VTA takes as the Management Client right now |
| `HCP_CLIENT_OPERATOR_NAME` | the operator the checklist shows |
| `HCP_CATEGORY` | `general_preferences` |
| `HCP_STARTED_AT` | when the tunnels started |

`npm run hcp:demo -- env` prints it. If another stack already holds the kit's ports on this machine, set `VTA_PORT`,
`VTC_PORT` and `MEDIATOR_PORT` before `up`. The tunnels follow them.

## Link Keyring (every run)

Quick tunnels give new hostnames on every run, so every run has a new VTA DID and mediator DID, and Keyring is linked
again each time. Seed before step 5: once Keyring is the Management Client, the VTA takes person-declared creates only
from Keyring. `up` has already seeded.

1. Start Keyring's lab enrolment page against this run's VTA, with this kit granting through its admin key. Keyring
   blocks plain HTTP, so the phone reaches the page (port 8190) through its own HTTPS quick tunnel. In one terminal:
   ```sh
   cloudflared tunnel --url http://localhost:8190    # note the https://<x>.trycloudflare.com it prints
   ```
   In another, with that URL:
   ```sh
   . ./.hcp-demo.env
   ENROL_VTA_DID="$HCP_VTA_DID" ENROL_LABEL="HCP demo agent" ENROL_PUBLIC_URL=https://<x>.trycloudflare.com \
     PNM_BIN="$PWD/scripts/hcp-demo-pnm" node <Keyring's enrol-page>/server.mjs
   ```
   The phone opens the page at `https://<x>.trycloudflare.com`, and the enrolment offer points Keyring back at it.
   `scripts/hcp-demo-pnm` takes the page's `pnm acl create` arguments and runs `npm run hcp:demo -- grant`. Stop the
   tunnel (Ctrl-C) after the run; `npm run down` does not stop it.
2. On the page, press **Add a phone**. In Keyring, scan the enrolment offer.
3. Check that the code on both screens is the same, then press **Codes match — grant access**. The phone's DID gets an
   unrestricted admin entry for one hour (`npm run hcp:demo -- grant <did>` does the same by hand).
4. Keyring connects to the VTA and moves to a long-lived key of its own. `npm run hcp:demo -- admins` lists the VTA's
   unrestricted admins. The kit's admin is marked, and the other one is the phone.
5. Make the phone the Management Client:
   ```sh
   npm run hcp:demo -- manage phone      # or: manage <did>
   ```
   This rewrites `management_client` in the VTA's config and restarts the VTA (the tunnels and DIDs stay), so the VTA
   puts consent requests to Keyring and takes its governance. Without it, the VTA has two unrestricted admins, and every
   grant request then answers `unavailable`. `.hcp-demo.env` follows. `npm run hcp:demo -- manage kit` switches back.

All of this is **[unverified]** with a phone: `grant`, `admins` and `manage` were run live with a software DID in the
phone's place.

### Foreground rule

Keep Keyring open and in the foreground from the scan to the end of the run. The VTA pushes the consent request through
the mediator to the phone's open socket, and the mediator delivers only to a client that holds its connection. A phone in
the background misses the push and the agent waits until the hold expires.

### If the phone is refused (CORS)

A native app's socket is not subject to browser CORS, so this is not expected. If Keyring's connection to the mediator is
refused with an origin error, restart only the mediator with that origin, on the same host so its DID stays
([MODES.md](MODES.md#browser-access-cors)):

```sh
MEDIATOR_PUBLIC_HOST=<mediator host, from .vta/tunnel.json> MEDIATOR_CORS_ALLOW_ORIGIN=<origin> docker compose --profile messaging up -d mediator
```

## The nine steps

The agent's side is the agent client's demo CLI, the root script `hcp:agent` (it comes with the agent client's CLI
change). Run it from the starter root in a second terminal. It reads `HCP_VTA_DID`, `HCP_MEDIATOR_DID` and
`HCP_MEDIATOR_URL` from `.hcp-demo.env`, keeps its agent key in `.vta/hcp-agent.seed`, and takes one question per line
(`--ask "…"` queues one, `--qr ascii` if the terminal's QR does not scan). The person's side is Keyring, or the stand-in
in a rehearsal.

1. **Reset.** A fresh stack, seeded, with Keyring linked (above, or "Reset between passes" below).
2. **The agent asks.** The agent client shows a QR, Keyring's HCP connect link, and a four-digit number.
3. **The person checks.** Keyring scans the QR, and the person types the number.
4. **The person approves.** Keyring shows the checklist of six effects: the client and its operator, the category, the
   purpose, how long a copy may be used, the grant term and directives. The person approves with biometrics.
5. **The agent answers from context.** It resubmits after the hold's `retryAfter`, gets the grant and token, queries, and
   prints each entry's purpose and `useUntil`. The window-seat entry is there.
6. **The person adds a memory** in Keyring: "I'm vegetarian".
7. **The next answer uses it.** A query for a vegetarian dinner cites the new entry first.
8. **The person revokes** in Keyring. It shows "Telling…", then when the agent was told.
9. **The agent is told.** It prints the revocation notice, acknowledges it, forgets the grant, and its next query with the
   old token is refused (`hcp:invalidToken`).

### Rehearse without the phone

```sh
npm run hcp:demo -- rehearse [label]
```

It runs all nine steps with the software stand-in (`packages/hcp-mgmt-standin`) as the person, as the kit's admin DID, and
the agent client with a fresh `did:key`. Each step is checked against the VTA's real answers, including that the checklist
names the configured operator, and that a create answers the person's pairwise `subject.id` (`urn:vti:hcp:subject:…`, never the
placeholder sent) which the stand-in caches and sends on its next create. The result is 19 checks, PASS or FAIL **[verified]**. It writes
`.vta/hcp-demo-<label>.json` (tokens redacted) and the consent request as received. It needs the kit as the Management
Client (`npm run hcp:demo -- manage kit`).

## Reset between passes

```sh
npm run hcp:demo -- reset
```

This is `down` and then `up`: a new stack with empty `hcp_*` keyspaces, the context seeded again, and new DIDs and
hostnames, and a new subject id for the person (the VTA answers it on the first create; the stand-in learns it then).
Link Keyring again after every reset. The VTA has no way to empty only its HCP data in place. Its `hcp/*`
tasks create, query, grant, revoke and read audit, and none of them deletes. The offline `vta` CLI has no HCP command, and
a revoked grant keeps its records by design. So a fresh stack is the reset.

## If it does not go (fallback)

- Play a recorded rehearsal: a screen recording of `npm run hcp:demo -- rehearse` on a fresh stack, with the agent's
  output beside the stand-in's checklist.
- Show VTI's own end-to-end run of the same script, the A9 test (`vta-service/tests/it/hcp_demo.rs` in the VTI
  repository), and its golden transcript.

## Tear down

```sh
npm run hcp:demo -- down
```

It runs `npm run down` (stops the tunnels, deletes the stack's volumes) and deletes `.hcp-demo.env`. The DIDs die with the
tunnels, so Keyring's link to this run's VTA reaches nothing afterwards. Link it to the next run's VTA.

## Commands

| Command | What it does |
|---|---|
| `npm run hcp:demo -- up [--no-seed]` | fresh tunnel stack on the demo image, `[hcp]` set, `.hcp-demo.env`, seed |
| `npm run hcp:demo -- seed [--file seed.json]` | person-declared creates as the kit admin; the file is a JSON array of `{"text", "categories"}` |
| `npm run hcp:demo -- env` | print `.hcp-demo.env` |
| `npm run hcp:demo -- grant <did>` | an unrestricted admin entry for 1 h (the argument list of `pnm acl create` works too) |
| `npm run hcp:demo -- admins` | the VTA's unrestricted admins |
| `npm run hcp:demo -- manage <did\|phone\|kit>` | set `[hcp] management_client` and restart the VTA |
| `npm run hcp:demo -- rehearse [label]` | the nine steps with the stand-in |
| `npm run hcp:demo -- reset` | `down`, then `up` |
| `npm run hcp:demo -- down` | `npm run down` and delete `.hcp-demo.env` |
