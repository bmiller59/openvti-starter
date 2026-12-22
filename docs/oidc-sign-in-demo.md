# Run-book: "Sign in with your VTA" on a demo school page

Back to the [docs index](README.md). Code: [`examples/oidc-sign-in`](../examples/oidc-sign-in/README.md). Decisions and
fallbacks: the assumptions file dated 2026-12-21 in this folder (`oidc-demo-assumptions`, listed by date).

The demo is a school page with a **Sign in with your VTA** button. It does a standard OIDC code + PKCE login against the
VTA's OIDC provider, shows the ID token's claims (`sub`, the pairwise subject, `iss`, `aud`, times) on a signed-in page, and
has a logout.

## Read this first: the pinned VTA image has no OIDC provider

The OIDC provider is a crate of its own, `vti-oidc-provider`, in the VTI repository's draft PR #3449 (branch
`feat/oidc-provider`). It is **not in any released image**, and `pins.json` (`vta:0.100.0-0faeda7d`) does not contain it:

- There is no provider image or Dockerfile in the VTI repository. The provider is a separate binary run next to a VTA (it
  holds no VTA credential; the VTA only provisions its DID once, at `setup`).
- The pinned VTA image **cannot provision it**. The provider's `setup` dispatches `provision/integration` 0.5; the pinned
  image serves 0.3, and `setup --from` stops with a version-skew error (finding F2 in the VTI lab results,
  `docs/05-design-notes/oidc-provider-lab-results.md`). So `npm run up` and the starter's own VTA cannot host this demo yet.
- Nothing here changes `pins.json` and no image is built. When a VTA release that serves 0.5 is pinned (in this repository:
  `npm run pins:update`, then `npm run pins:verify`, see [PINS.md](PINS.md)), the lab's VTA step can use the starter's
  container instead of a built binary; nothing else in the demo changes.

So the demo runs the way the VTI repository's own lab runs the provider: **a `vta` binary and a `vti-oidc-provider` binary
built from the VTI branch, run as host processes** (rootless, no container, no image). The starter's Docker stack is not
needed for the sign-in; it is needed only for the HCP pieces (below).

## What each piece is, real or not

| Piece | In the run below | Real? |
|---|---|---|
| The provider (`vti-oidc-provider serve`: HTTP, config, allow list, keys, ID-token signing) | the real process | yes |
| The VTA that provisions the provider's DID | `vta` built from the same VTI branch, host process | yes (not the starter's pinned image) |
| This demo page and its OIDC code | the real code | yes |
| The wallet that approves | a scripted did:key stand-in from the VTI lab (`oob.mjs`) | **no** |
| The browser | the provider's real page script run under Node, a cookie jar | partly |
| HTTPS, a DNS name, a phone scanning the QR | plain HTTP on 127.0.0.1 with `Host` set to the issuer name | **no** |

Nothing in this run says anything about a real phone, Keyring, or a real browser.

## A. Headless, no provider needed

```sh
node --test examples/oidc-sign-in/*.test.mjs        # also part of `npm test`
```

A mock provider on localhost signs real ES256 ID tokens and checks PKCE and the client secret. The tests cover the round trip
and the claims page, logout (and a logout from another origin refused), cookie flags, and refusals: wrong state, a replayed
callback, a bad signature, a wrong nonce, an expired token, RS256, an unreachable provider, and the provider's three
`access_denied` descriptions (declined, did not complete, not on the list) each with its own plain message, an unknown error
with the generic one (provider text is never echoed), the page copy, and the referrer policy (`same-origin`: under
`no-referrer` Chrome sends `Origin: null` on the logout post and the check refuses it with 403; found in a by-hand Chrome run).
Every response is `no-store` (with Pragma and Vary: Cookie), and a signed-in page that Chrome restores with Back reloads itself, so Back after Log out shows the home page. A stale callback (Back twice, then Continue) while still signed in goes to the signed-in page; with no session it is the error. Inline code wraps on a phone.
Log out ends only the school session; the provider's own session stays until the person chooses Not me on its page.

## B. Against the real provider (the lab run)

Needs: the VTI checkout on branch `feat/oidc-provider` (head `a49511d28`, VTI draft PR #3449), `pnm`, `node` 22 or later,
`python3`, `curl`, 20 GB or more free disk (a debug build of the VTA is about 4 GB of target). A debug build is heavy: check memory and
load first, run it under `nice -n 10`, and keep the build in a task directory you remove afterwards.

```sh
VTI=<your checkout of feat/oidc-provider, at a49511d28>   # a clean tree: `git archive a49511d28 | tar -x -C <dir>`
export LAB_DIR=<a task directory, for example under /var/tmp>
export CARGO_TARGET_DIR=$LAB_DIR/target TMPDIR=$LAB_DIR/tmp CARGO_BUILD_JOBS=4 CARGO_PROFILE_DEV_DEBUG=0
umask 002
cd $VTI
nice -n 10 sh -c '
  cargo build --locked -p vti-oidc-provider &&
  cargo build --locked -p vta-service --bin vta --features webvh'

export VTA_BIN=$CARGO_TARGET_DIR/debug/vta BIN=$CARGO_TARGET_DIR/debug/vti-oidc-provider
$VTI/vti-oidc-provider/lab/lab.sh up        # VTA, pnm profile, template, provider setup, two clients (app-1, app-2), check
$VTI/vti-oidc-provider/lab/lab.sh serve     # the provider on 127.0.0.1:18443; the allow list holds the lab's alice and bob
VTI_OIDC_LAB=$VTI/vti-oidc-provider/lab/node node examples/oidc-sign-in/lab/real-run.mjs $LAB_DIR/lab-env.json
$VTI/vti-oidc-provider/lab/lab.sh down
```

`real-run.mjs` plays a browser and a stand-in wallet against the demo page and the real provider, and checks, in order:
the home page has the button; `/login` redirects to the provider's `/authorize` with PKCE S256; the provider's page and the
wallet's steps run to "approved"; the provider redirects to the registered `redirect_uri` with a code; the callback signs the
person in; the signed-in page lists `iss`, `sub`, `aud`, `exp`, `iat`, `nonce`, with a `sub` that is not the person's DID; logout
ends the session. It writes `$LAB_DIR/oidc-demo-results.json`.

What you should see: lines beginning `ok` for each of those steps, then `PASS`.

### The same, by hand, in a browser (not run)

Needs what the lab does not have: an `https://` issuer on a DNS name without a port (the provider refuses anything else), so a
TLS front such as a tunnel, and a real wallet to scan the QR. In `provider.toml` add a `[[clients]]` table whose
`redirect_uris` holds the demo's callback (`https`, absolute), then:

```sh
OIDC_ISSUER=https://signin.example.org OIDC_CLIENT_ID=app-1 OIDC_CLIENT_SECRET=<from clients new-secret> \
OIDC_REDIRECT_URI=https://school.example.org/callback OIDC_SECURE_COOKIES=1 node examples/oidc-sign-in/server.mjs
```

Open the school's address, press the button, scan the code with the wallet, enter the number it shows, approve, press Continue.
Expect the signed-in page. The person's DID must also be on the provider's allow list (`allow.toml`), or the page says
"Your VTA is not on the list for this site". A decline says "You declined this sign-in"; an expired code or a second tab says
the sign-in was not approved in time (that message also says your VTA may not be on the list: the provider refuses a VTA that is not on the list at an earlier step, so the site cannot tell the cases apart); anything else says "Sign-in did not complete. Start again." Each has a Start again button.

## C. The other kit pieces

The HCP connect (a school asking the person's VTA to read part of their profile, with the person's approval) is not repeated
here. It is on the branch `feat/hcp-step5-native-sites` (worktree `openvti-starter-worktrees/hcp-step5`; local, not published
by this branch): `examples/hcp-schools` calls the developer kit's TypeScript library by a `file:` dependency, and its
run-book and assumptions are in that branch (`docs/hcp-step-5-run-book.md` and the assumptions file dated 2026-12-19).
The kit's sign-in crate (`vta-kit-signin`) is a different login: it signs a person in over the kit's own flow, not over OIDC,
and is not used by this demo. To combine them, mount this demo's four routes in the step-5 site's server (README in the example).

## What is NOT run

See the results below; in short: a real wallet, a real phone, a real browser, TLS or a DNS name, the starter's local stack
(`npm run up`) with the provider, a pinned image carrying the provider (none exists), back-channel logout (the provider has
it; the demo does not receive it), refresh tokens, `/userinfo`, the mediator, tunnel and farm modes.

## Results of the run

Run on 2026-12-21, one Linux host, local only.

| What | Result |
|---|---|
| Headless: `node --test examples/oidc-sign-in/*.test.mjs` | 13 pass, 0 fail (mock provider) |
| Provider and VTA built from the VTI commit `a49511d28` (`git archive`, so the shared worktree was not used) | `vti-oidc-provider` 0.1.0 and `vta` 0.109.0, `cargo build --locked`, debug, rc 0 |
| `lab.sh up` (VTA as a host process, `pnm` 0.66.2, template, two-phase `setup`, two clients, `check`) | ok; `check`: clients=2 |
| `lab.sh serve`, then `real-run.mjs` | **PASS**, six steps (below) |
| `lab.sh down` | both processes stopped, ports free |

The six steps of `real-run.mjs`, as printed:

```text
ok   home page has the sign-in button: Sign in with your VTA
ok   /login redirects to the provider's /authorize: /authorize, code_challenge_method=S256
ok   provider page + stand-in wallet: claim:200 prove:200 respond:200
ok   provider redirects back to the registered redirect_uri: https://app-1.oidc-lab.test/callback?code=...&state=...
ok   signed-in page shows the ID token's claims: claims aud,auth_time,exp,iat,iss,nonce,sid,sub; sub <43-character pairwise subject>
ok   logout ends the site's session: /signed-in now 302 to /
```

The lab's client has no `groups` or `email` setting, so those two claims did not appear. The `sub` is a 43-character
base64url string, not the persona's DID (the script also checks the DID is nowhere on the page).

Not run: the pinned image route (it cannot work, see the top of this page); the refusal paths against the real provider
(a DID off the allow list, a declined wallet): they are covered only by the mock; the rest of "What is NOT run" above.
A real wallet, phone or browser has not touched this demo.
