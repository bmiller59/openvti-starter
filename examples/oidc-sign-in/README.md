# oidc-sign-in: a "Sign in with your VTA" button on a demo school page

The app side of a VTA sign-in in three small files, with no dependencies (Node 20 or later):

| File | What it is |
|---|---|
| [`oidc-rp.mjs`](oidc-rp.mjs) | The OpenID Connect relying party: discovery, PKCE (S256), `client_secret_basic`, and the ID-token checks (signature ES256 or EdDSA, `iss`, `aud`, `exp`, `nonce`). |
| [`site.mjs`](site.mjs) | The demo page: the button, `/login`, `/callback`, a signed-in page that lists the ID token's claims, and logout. |
| [`server.mjs`](server.mjs) | Starts the page from environment variables. |

The provider is the VTA's OIDC provider (`vti-oidc-provider`, VTI PR #3449): a separate service beside the VTA, opt-in here.
To run this demo against it on the starter's own stack: `npm run up`, `npm run oidc:up`, `npm run demo:check`
([docs/two-use-cases.md](../../docs/two-use-cases.md)). What was and was not run: [docs/oidc-sign-in-demo.md](../../docs/oidc-sign-in-demo.md). Decisions and fallbacks:
the assumptions file dated 2026-12-21 in [docs](../../docs/).

## Try it without a provider

```sh
node --test examples/oidc-sign-in/*.test.mjs
```

The tests start a mock provider on localhost and check the round trip, the claims page, logout and the refusals.

## Use it in your own app

In Python or TypeScript with a standard OpenID Connect library, run the developer kit's examples: [developer-kit.md](../../docs/developer-kit.md).

The pattern is the same in any language; here it is, in the order the browser meets it:

1. The button is a link to `/login` (a GET; there is no secret in it).
2. `/login` makes a state, a nonce and a PKCE verifier, keeps them server-side under the state (and puts the state in an
   HttpOnly cookie), and redirects to the provider's `authorization_endpoint`.
3. The person approves on their phone. The provider redirects to your registered `redirect_uri` with `code` and `state`.
4. `/callback` checks the state against the cookie, posts the code, the verifier and the client secret to the `token_endpoint`,
   and verifies the ID token against the provider's JWKS.
5. Your session is yours. The ID token's `sub` is **pairwise**: the same person has a different `sub` in every other app, so
   store it as the account key and do not expect it to match another app's.

The demo's other school pages (the HCP ones, which read a profile with the person's approval) are in
[`examples/hcp-schools`](../hcp-schools/README.md); they run on the developer kit's library.
To put the button on one of them, mount `createSite(...).handler` for `/login`, `/callback`, `/signed-in` and `/logout`, or
copy the `<a class="button" href="/login">` and the four routes into its server.
