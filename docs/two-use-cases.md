# Two use cases: "Sign in with your VTA" (OIDC) and HCP consent

Back to the [docs index](README.md). Written 2026-12-24 from a run on one Linux machine; every result below has a saved log (listed at the end).

| | Use case 1: sign in with your VTA | Use case 2: HCP consent |
|---|---|---|
| What a person sees | A school page with a **Sign in with your VTA** button. They approve on their wallet; the page shows who signed in (a pairwise ID-token subject, never their DID). | A school form asks the person's VTA, through their phone, to read part of their profile. They approve; the form fills in. They can revoke. |
| Standard it speaks | OpenID Connect (code + PKCE), so any OIDC library or product can use it | HCP (Human Context Protocol) Trust Tasks over DIDComm or TSP |
| Server side | `vti-oidc-provider`, a separate service beside the VTA (opt-in here) | The VTA itself (built with the `hcp` feature) |
| App side | [`examples/oidc-sign-in`](../examples/oidc-sign-in/README.md) (no dependencies) | [`examples/hcp-schools`](../examples/hcp-schools/README.md), on the developer kit's TypeScript library |
| One command that checks it | `npm run demo:check` (after `npm run oidc:up`) | `npm run demo:check` (the headless part) |
| Try it in a browser, no phone | `npm run demo:browser` (section 2a) | `npm run demo:hcp` (section 3b) |

**What is a stand-in.** There is no phone and no Keyring anywhere below: the wallet is a scripted `did:key` person, and in
`demo:browser` and `demo:hcp` your terminal plays the phone. `demo:check` also has no real browser. No public TLS or DNS is
exercised (the issuer is `https://oidc-lab.test`, a made-up name). Details in [What is real and what is not](#what-is-real-and-what-is-not).

**Writing your own app in Python or TypeScript?** [developer-kit.md](developer-kit.md) runs the developer kit's examples
against these same two stacks.

**Shortest way in:** `npm run start:oidc` (use case 1) or `npm run start:hcp` (use case 2), both local and with no phone;
`stop:` with the same name ends them. For a real phone, after that: [phone-sign-in.md](phone-sign-in.md). The sections below
do the same steps one at a time.

## 0. What you need

- Linux or macOS with Docker (with buildx), Node 22 or newer with **npm 10 or newer** (npm 9, as some distributions package it, fails on the kit with a 404 for
  `@vta-developer-kit/interface`), `git`, `curl`, `openssl`. About 25 GB free disk; 16 GB RAM or more for the
  VTA build ([IMAGES.md](IMAGES.md#build-requirements)).
- **The VTA, VTC and OIDC provider images for these pins are published** (`images.available` is `true`): `npm run images:pull`
  fetches the VTA and VTC by digest (`npm run up` does it when they are absent), `npm run images:pull oidc-provider` the provider,
  and `npm run images:pull mediator` the mediator the HCP lab needs. No login. To build everything locally instead:

```sh
git clone <this repository> openvti-starter && cd openvti-starter
npm ci
npm run images:build vta -- --clone     # about 1 hour on a 12-core desktop (18g cap, one cargo job); clones the VTI repository next to this one
npm run images:build vtc                # about 45 minutes (`npm run up` wants it; skip with WITH_VTC=0 npm run up)
npm run images:build oidc-provider      # about 15 minutes or more (cargo runs one job at a time, BUILD_JOBS); only for use case 1; the fallback to `npm run images:pull oidc-provider`
```

(`npm run setup` builds the VTA and VTC in one go. The provider image is never built by `setup`: it is opt-in.) Measured
here: VTA 59 min, VTC 43 min, provider 15 min. Memory and CPU caps, and what to do on a small machine: [IMAGES.md](IMAGES.md).

## 1. The stack and the smoke test

```sh
npm run up              # VTA (and VTC): the starter's usual local stack
npm run oidc:up         # OPT-IN: starts the OIDC provider beside the VTA, about 30 seconds
npm run demo:check      # smoke test of both flows
```

Expected (the run that was recorded; claim values differ every run):

```text
ok      vta            the VTA answers and the admin signs in
ok      hcp-served     the VTA serves HCP (disclosure) Trust Tasks             (52 hcp task types)
ok      provision-0.5  the VTA serves provision/integration 0.5 ...            (0.3, 0.4, 0.5)
ok      oidc           OIDC sign-in end to end (stand-in wallet, real provider)
          ok   home page has the sign-in button: Sign in with your VTA
          ok   /login redirects to the provider's /authorize: /authorize, code_challenge_method=S256
          ok   provider page + stand-in wallet: claim:200 prove:200 respond:200
          ok   provider redirects back to the registered redirect_uri: https://app-1.oidc-lab.test/callback?code=...&state=...
          ok   signed-in page shows the ID token's claims: claims aud,auth_time,exp,iat,iss,nonce,sid,sub; sub <43 characters>
          ok   logout ends the site's session: /signed-in now 302 to /
          PASS
ok      hcp-site       the HCP school sites' tests on the developer kit library (kit's fake VTA)   (needs the kit, section 3a)
5 ok, 0 failed, 0 not run.
```

Until you have done section 3a, the last row says `not run` (and the total is `4 ok, 0 failed, 1 not run`, exit code 0).
A check that cannot run says `not run` with the reason and the command that fixes it (no provider: `npm run oidc:up`; no kit: section 3a).
Exit code: 0 something ran and nothing failed, 1 something failed, 2 nothing could run. It also writes `.vta/demo-check.json`.

**If a port is already in use.** The stack publishes 8100 (VTA), 8200 (VTC) and, with the provider, 18443 on 127.0.0.1; `npm run up` stops with a `FAIL Port ... already in use`
line if one is taken. `WITH_VTC=0` alone does **not** free 8200 (the VTC's port is published by the VTA container). Move it, and keep the same two variables in the
shell for `up`, `oidc:up` and `down` (the compose files read them each time):

```sh
export WITH_VTC=0 VTC_PORT=8201     # only if 8200 is taken by another program; the VTC is then not started
```

Stop: `npm run oidc:down` (removes the provider and its state; the VTA stays), then `npm run down`. Run `npm run oidc:up` **after**
`npm run up`: `up` recreates the VTA without the provider's port. To start from nothing (volumes, `.vta/`, the keys in `.env`): `npm run oidc:down`, then `npm run reset`
(no prompt; `reset` does not know the provider container). After `oidc:down`, `demo:check` shows the `oidc` row as `not run` with the command that fixes it.

## 2. Use case 1: Sign in with your VTA

What `oidc:up` did (see [`scripts/oidc-up.ts`](../scripts/oidc-up.ts) and [`oidc-provider-entrypoint.sh`](../oidc-provider-entrypoint.sh)):
started the provider container in the VTA's network namespace; uploaded the provider's DID template to the VTA; granted the provider's
one-time setup key admin on its own context; the provider then provisioned its own `did:webvh` DID from the VTA (the step that
needs the VTA to serve `provision/integration` 0.5: the old 0.100.0 pin served 0.3 and could not do it); wrote one demo client (`app-1`) and an
allow list holding the stand-in wallet's DID. The provider holds no VTA credential after setup.

What `demo:check` then plays (`examples/oidc-sign-in/lab/real-run.mjs`, reading `.vta/oidc-lab-env.json`): the school page's `/login` sends the
"browser" to the provider's `/authorize` (PKCE S256); the provider's own page script asks the stand-in wallet to prove the person's DID; the
provider redirects back with a code; the school page exchanges it, verifies the ID token (ES256, `iss`, `aud`, `exp`, `nonce`) and shows the
claims; logout ends the school's session.

What it proves: a **real provider process, provisioned by a real VTA container at the pinned version, signs an ID token that a
from-scratch relying party accepts**, with the person's DID kept out of the app (`sub` is pairwise).
What it does not prove: a real wallet app (Keyring), a real browser (the stand-in runs the page script, not a browser engine), a QR scan, TLS or
a DNS name, refusal paths against the real provider (an unlisted DID, a decline: covered by the mock only), back-channel logout, refresh
tokens, `/userinfo`. By hand with a real phone and browser you need an `https` issuer on a DNS name without a port; see
[oidc-sign-in-demo.md](oidc-sign-in-demo.md).

### 2a. In a real browser, with no phone

```sh
npm run up && npm run oidc:up
npm run demo:browser                 # --as=bob: a person who is not on the allow list; --no-open: print the browser command
```

A Chromium-family browser (Chrome or Chromium; `BROWSER_BIN` picks one) opens on the school page with a **throwaway profile**.
Press **Sign in with your VTA**. The terminal says a sign-in request arrived; type the number the page shows, then press
**Continue** in the browser. You get the signed-in page with the ID token's claims; **Log out** works.

How it works, and what it does not touch: a TLS front on `127.0.0.1:19443` with a self-signed certificate made for this run;
the throwaway browser maps only `oidc-lab.test` and `app-1.oidc-lab.test` to it and trusts only that certificate, by its
public-key pin. No sudo, no hosts file, no system or personal trust store. Ctrl-C stops it and removes the profile.
**The terminal is a stand-in for Keyring**, not a wallet.

Without any provider: `node --test examples/oidc-sign-in/*.test.mjs` (24 tests against a mock provider; part of `npm test`).

### 2b. Off-the-shelf apps

oauth2-proxy, Grafana and Gitea sign in through the same provider with configuration only: [third-party-apps.md](third-party-apps.md).

## 3. Use case 2: HCP consent

HCP is served by the VTA itself, so the stack from section 1 already has it (`demo:check` row `hcp-served`). The app side is the developer kit.

**3a. The developer kit.** It is not in this repository and not published as a package; the school sites depend on it by a local
path, `../vta-developer-kit` next to this repository. Clone it (`npm run start:hcp` does this for you):

```sh
git clone https://github.com/OpenVTC/vta-developer-kit ../vta-developer-kit
npm --prefix ../vta-developer-kit install && npm --prefix ../vta-developer-kit run build
(cd examples/hcp-schools && npm install && npm test)                          # the sites against the kit's fake VTA
npm run demo:check                                                            # the hcp-site row now runs
```

For your own application on the kit (not the school sites): [developer-kit.md](developer-kit.md).

**3b. The school sites against a real VTA and a real mediator (no phone).**

```sh
npm run oidc:down && npm run down       # if the starter's stack is or was up: it holds ports the lab needs (18443, 18100)
npm run images:pull mediator            # once (the VTA image: npm run images:pull)
npm run demo:hcp                        # q quits and removes the lab; --keep leaves it; `npm run demo:hcp -- down` removes it
```

It starts the kit's lab (VTA and mediator from this repository's pinned images, redis, a TLS front with its own CA; the redis
and front images are pulled if missing), sets the made-up person's HCP context and profile, and starts both sites. Paste the
VTA address it prints into http://localhost:8788/ or :8789/. **The terminal is the phone** (a stand-in, not Keyring): `y`
approves, `n` declines, `r` revokes. Check: the page shows what arrived, **Confirm** fills the form, `r` ends the access.

`npm run oidc:down` alone is not enough: the VTA container keeps publishing 18443 until `npm run down`.
If it says the lab's VTA cannot be reached over TLS, your `node` ignores `NODE_EXTRA_CA_CERTS` (a binary with file
capabilities does): run it with another `node` first on `PATH`.

The kit's own checks of its library against the same kind of stack are its `lab/run.sh` (16 cases and reasons for the rest,
in the kit's `lab/RESULTS.md`):

```sh
cd ../vta-developer-kit
STARTER=<path to this repository> VTA_IMAGE=vta:0.111.0-34414d8f MEDIATOR_IMAGE=mediator:0.57.0-f00e34d5 LAB_DIR=/var/tmp/hcplab bash lab/run.sh --skip-rust
```

It needs the redis image and the front image named in its `lab/stack.sh` pulled first (`npm run demo:hcp` does that), and it rewrites
the tracked `lab/RESULTS.md` (`git checkout lab/RESULTS.md` afterwards).

**3c. With a real phone.** `npm run start:hcp-phone`. Run on 2026-12-28 with the Keyring app in an Android emulator (link, note, request, number, approve,
confirm, site restart, revoke, decline), **not on a physical phone**. The run-book is [hcp-step-5-run-book.md](hcp-step-5-run-book.md): the two school sites against a local VTA and mediator with Keyring on a
phone (connect, confirm, restart, revoke). It needs a mediator, which this starter's default local stack does not have (`MODE=tunnel` does, [MODES.md](MODES.md)).

What 3a and 3b prove: the kit's HCP client and the two school sites connect to a real VTA through a real mediator, get a grant, read,
and see a revoke, **with a stand-in for the phone**. What they do not prove (3c does, in an emulator): Keyring, a phone, or a person's real consent screen.
The consent request the VTA sends (0.111.0) says "Agent …xxxxxxxx, operated by OpenVTI starter lab (demo)", that it asks on
behalf of the school (stated by the agent, not verified), and the school's purpose sentence. This needs a developer kit whose
HCP library sends `purposeDescriptions` and `requestingParty` (on the kit's `main`), and a VTA volume made by
the current `vta-entrypoint.sh`.

## What is real and what is not

| Piece | Real? |
|---|---|
| VTA container at 0.111.0 (provisions the provider, serves HCP) | real |
| `vti-oidc-provider` process | real, built from VTI `e9d91767a` |
| School page and its OIDC code (`oidc-rp.mjs`, `site.mjs`) | real code |
| The wallet (OIDC and HCP) | **stand-in**: scripted `did:key` person or your terminal; no phone, no Keyring |
| The browser | real Chromium in `demo:browser` and for the school sites; **stand-in** (the page script under Node) in `demo:check` |
| Public TLS, DNS, a phone scanning the QR | **not exercised** |
| Mediator (HCP) | real, 0.57.0; the OIDC flow uses none |

## Known limits

- The developer kit's limits and supported versions: [KNOWN-LIMITS.md](https://github.com/OpenVTC/vta-developer-kit/blob/main/docs/KNOWN-LIMITS.md).
- The OIDC demo's own: [oidc-sign-in-demo.md](oidc-sign-in-demo.md) and the assumptions file dated 2026-12-21.
- Logout ends only the school's session (the provider has no RP-initiated logout; back-channel logout is not wired in this demo).
- `npm run up` after `npm run oidc:up` recreates the VTA and drops the provider's port: run `npm run oidc:down` first, then `up`, then `oidc:up`.
- The provider's state is in memory (tmpfs): a reboot or container restart loses it, and the provider waits, saying so, until you run
  `npm run oidc:up` again. It then has a **new DID**, and each app sees a **different `sub`** for the same person.
- `npm test` skips the HCP school sites' tests, with a message, when the kit is not installed beside this repository (so a fresh clone stays green); `demo:check` reports the same case as `not run`.
- The `agent-connect` unit test fails when a `.env` from a previous `npm run up` is present (it reads `VTA_URL`); `npm run reset` removes it.

## What still needs publishing

The VTA, VTC, mediator and OIDC provider images are published and pull anonymously; their digests are in `pins.json`.
The developer kit's packages are released ([`kit-v0.1.0`](https://github.com/OpenVTC/vta-developer-kit/releases/tag/kit-v0.1.0)).
Still open: replace the sibling-path dependency in `examples/hcp-schools/package.json` with the released packages.

## Assumptions

- **Assumption:** the VTA/VTC pins are the release tags `vta-service-v0.111.0` / `vtc-service-v0.58.0` (34414d8f), not VTI main. Reason: least risky, and `pins:update` only moves to release tags. That commit differs from the VTI main commit the level-2 lab ran (`62fbf618`) by one 5-line test file. Fallback: pin `62fbf618` by hand (no release tag).
- **Assumption:** the provider is pinned to `e9d91767a` because it has no release tag and the merge of #3449 (`30c92508b`) does not build with `--locked`. Fallback: any later VTI main commit.
- **Assumption:** the provider is opt-in (a compose override and its own npm commands), so existing users of `npm run up` see no change from it. Fallback: fold it into `docker-compose.yml` behind a profile.
- **Assumption:** the stand-in wallet is vendored from the VTI lab so a clone of this repository alone can run the demo. Fallback: `VTI_OIDC_LAB=<vti checkout>/vti-oidc-provider/lab/node`.
- **Assumption:** the mediator pin stays at 0.57.0. The OIDC flow uses none; the HCP lab ran on it (15 pass).

## Logs of the recorded run

The recorded run's logs (builds, `demo:check`, the kit lab, `npm test`) were kept by whoever ran it; they are not in this repository.
