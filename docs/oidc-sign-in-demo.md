# Run-book: "Sign in with your VTA" on a demo school page

Back to the [docs index](README.md). Code: [`examples/oidc-sign-in`](../examples/oidc-sign-in/README.md). Decisions and
fallbacks: the assumptions file dated 2026-12-21 in this folder (`oidc-demo-assumptions`, listed by date).

The demo is a school page with a **Sign in with your VTA** button. It does a standard OIDC code + PKCE login against the
VTA's OIDC provider, shows the ID token's claims (`sub`, the pairwise subject, `iss`, `aud`, times) on a signed-in page, and
has a logout.

## Read this first: how the provider runs in this repository (updated 2026-12-24)

**Start with [two-use-cases.md](two-use-cases.md): `npm run up`, `npm run oidc:up`, `npm run demo:check` run this demo end to end on the starter's own stack.**

The OIDC provider is a crate of its own, `vti-oidc-provider` (VTI PR #3449, on VTI main since `30c92508b`). It is not part of the VTA image: it is a
separate binary run next to a VTA, and it holds no VTA credential (the VTA only provisions its DID once, at `setup`).

- Since the pin moved to `vta-service-v0.111.0` (`pins.json`), the VTA serves `provision/integration` 0.5, so the provider's `setup` works against
  the starter's own VTA container. The old pin (0.100.0) served 0.3 and `setup --from` stopped with a version-skew error (finding F2 in the VTI lab results).
- The provider has an image and a Dockerfile **here** ([`docker/oidc-provider.Dockerfile`](../docker/oidc-provider.Dockerfile), pin `vti.oidcProvider`, pulled with
  `npm run images:pull oidc-provider`, or built with `npm run images:build oidc-provider`), run by the opt-in compose override `docker-compose.oidc.yml`. VTI itself still has no provider image or Dockerfile.
- The section "B. Against the real provider (the lab run)" below is the earlier route with host binaries built from the VTI branch; it still works and needs no Docker.

## What each piece is, real or not

| Piece | In the run below | Real? |
|---|---|---|
| The provider (`vti-oidc-provider serve`: HTTP, config, allow list, keys, ID-token signing) | the real process | yes |
| The VTA that provisions the provider's DID | the starter's VTA container (`npm run up`) | yes |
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

## B. Against the real provider

Use the starter's own stack: the provider image is pinned in [`pins.json`](../pins.json) (`vti.oidcProvider`).

```sh
npm run start:oidc        # the VTA and the OIDC provider
npm run demo:check        # this demo end to end: stand-in wallet, real provider
```

`demo:check` plays `examples/oidc-sign-in/lab/real-run.mjs`, which plays a browser and a stand-in wallet against the demo page
and the real provider, and checks, in order: the home page has the button; `/login` redirects to the provider's `/authorize`
with PKCE S256; the provider's page and the wallet's steps run to "approved"; the provider redirects to the registered
`redirect_uri` with a code; the callback signs the person in; the signed-in page lists the ID token's claims, with a `sub`
that is not the person's DID; logout ends the session. [two-use-cases.md](two-use-cases.md) shows the expected output.
Before the provider had an image, this was run with host binaries built from its pull request (see the record below).

### In a browser on this machine, with no phone

`npm run demo:browser` ([two-use-cases.md](two-use-cases.md), section 2a). To put your own Python or TypeScript app in place
of the school page: [developer-kit.md](developer-kit.md).

### The same, by hand, on a public name (not run)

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
here (see [two-use-cases.md](two-use-cases.md)). `examples/hcp-schools` calls the developer kit's TypeScript library by a `file:` dependency on a sibling
clone (`../vta-developer-kit`); its run-book and assumptions are `docs/hcp-step-5-run-book.md` and the assumptions file dated 2026-12-19.
The kit's sign-in crate (`vta-kit-signin`) is a different login: it signs a person in over the kit's own flow, not over OIDC,
and is not used by this demo. To combine them, mount this demo's four routes in the step-5 site's server (README in the example).

## What is NOT run

A real wallet, a real phone, TLS on a public DNS name, back-channel logout (the provider has it; the demo does not receive
it), refresh tokens, `/userinfo`. The provider on the starter's stack and a real browser have been run since the record
below: [two-use-cases.md](two-use-cases.md).

## Record of the first run (2026-12-21, host binaries)

One Linux host, local only, before the provider had an image here.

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

Not run then: the refusal paths against the real provider
(a DID off the allow list, a declined wallet), which the mock covered.
A real wallet, phone or browser has not touched this demo.
