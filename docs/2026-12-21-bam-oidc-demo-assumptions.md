# OIDC sign-in demo: assumptions, 2026-12-21

> A dated record. Since it was written the provider merged to VTI main and has a pinned image here (`pins.json`), so the branch and host-binary route below are history. Current steps: [two-use-cases.md](two-use-cases.md).

Scope: `examples/oidc-sign-in` and [oidc-sign-in-demo.md](oidc-sign-in-demo.md) on branch `feat/oidc-sign-in-demo`
(local only, off `origin/main` `e44e374`; nothing pushed). The provider is `vti-oidc-provider` from VTI draft PR #3449
(`feat/oidc-provider`, head `a49511d28`).

## Status, plainly

- **Built and tested headless:** the relying party, the demo page and 24 tests against a mock provider on localhost.
- **Real run: PASSED** against the real `vti-oidc-provider` and a `vta` built from `a49511d28` (host processes), with the VTI
  lab's stand-in wallet and browser: button, `/login`, provider page, approval, callback, claims page, logout. Details and
  what was not run: "Results of the run" in the run-book.
- **Not run, ever, in this work:** a real wallet, phone or browser; TLS or a DNS name; the starter's `npm run up` stack with
  the provider (impossible today, assumption A3); a pinned image with the provider (none exists).

## Investigated (read, not assumed)

- The provider's sign-in page, README, discovery document (`src/op/discovery.rs`) and operator guide; the design note
  `oidc-provider.md`, the app-naming breakdown `oidc-provider-app-naming.md`, the lab (`lab/RUNBOOK.md`, `lab.sh`,
  `lab/node/*`) and the lab results note, in the `oidc-pr` worktree.
- That the provider has no container, no Dockerfile and no image; that `setup --from` fails against `vta:0.100.0-0faeda7d`
  (`provision/integration` 0.3 against 0.5): from the lab results note (finding F2) and `lab.sh`.
- That discovery has no `end_session_endpoint` (only back-channel logout is advertised).
- The step-5 branch's layout, run-book and assumptions format (`feat/hcp-step5-native-sites`, `d6951d5`).

## Assumptions

**A1. The button says "Sign in with your VTA".** This is the user's decision, not an assumption: the VTA is an important concept,
so the button names it rather than the app that holds it. The label is `DEFAULT_BUTTON_LABEL` in `site.mjs`; `OIDC_BUTTON_LABEL`
in `server.mjs` still overrides it. The provider's own page (VTI's wording, "Signing in with your wallet") is deliberately
unchanged. **Superseded alternative:** "Sign in with your wallet", chosen earlier because the design note (`oidc-provider.md`,
line 16) names the feature "sign in with your wallet", the provider's page says "Scan this code with your wallet", no document
fixed a button label, and the wallet (Keyring) is what the person touches while the VTA is behind it. It stays available by
setting `OIDC_BUTTON_LABEL`.

**A2. A separate example directory, not a change to `examples/hcp-schools`.** The step-5 branch rewrites that directory's
server and page (the fork binary goes away); editing it from `origin/main` would conflict. The demo is a small school page of
its own that can be mounted in a school site later. Reason: "link to it instead" of duplicating the step-5 branch. **Fallback:**
once step 5 is merged, mount `createSite(...).handler` in `hcp-site/server.mjs` and drop this page.

**A3. The provider runs as host binaries built from the VTI branch, not in the starter's Docker stack.** Reason: no provider
image exists and the pinned VTA image cannot provision it (F2). The starter's rule "never build vta/vtc/mediator images" is
kept: no image is built. Binaries are built with cargo in a task directory. **Fallback:** when a pinned VTA serves
`provision/integration` 0.5, run the lab's VTA step in the starter's container (`lab.sh up` without `VTA_BIN`); and when a
provider image exists, run it beside the stack. Pins are never edited by hand.

**A4. The real run uses the VTI lab's stand-in wallet and browser.** `real-run.mjs` imports the lab's `http.mjs` and `oob.mjs`
by path (`VTI_OIDC_LAB`) rather than copying them: they are the VTI repository's code, they are 300 lines of wallet protocol,
and copying would fork them. Reason: "reuse the lab driver rather than inventing". **Fallback:** a copy under a pinned VTI
commit if the lab files move.

**A5. Logout ends only the site's session.** The provider advertises no `end_session_endpoint` (RP-initiated logout) and the
demo does not receive back-channel logout (the provider supports it for clients configured with `backchannel_logout_uri`).
So after logout the person is signed out of the school page but not of the provider; pressing the button again asks the wallet
again (the provider keeps no browser session beyond the login). **Fallback:** add a back-channel receiver (`POST
/backchannel-logout`, verify the logout token, drop sessions by `sid`) when the school page needs the provider's end-of-session.

**A6. State in memory, one process.** Sessions and pending logins live in a `Map`; a restart signs everyone out. Reason: a
demo, and the point is the protocol. The `oidc_txn` cookie (10 minutes) binds a login to the browser that started it; a
callback is single use. **Fallback:** a signed cookie session or a database.

**A7. Redirect URIs are `https`.** The provider refuses anything else in `redirect_uris`. The lab registers
`https://app-1.oidc-lab.test/callback`, which no browser reaches; `real-run.mjs` delivers the callback to the demo by path.
`OIDC_SECURE_COOKIES=1` is for a real https front. **Fallback:** none: an `http://localhost` redirect cannot be registered.

**A8. The relying party is written here, from the lab's client.** `oidc-rp.mjs` follows `lab/node/oidc-client.mjs` (PKCE,
`client_secret_basic`, ID-token verification) and adds state and nonce handling, the RFC 9207 `iss` check, the algorithm
allow-list (ES256, EdDSA; RS256 refused as the provider never offers it) and error codes. Reason: the lab client is a test
tool without state handling, and it lives in another repository. **Fallback:** a certified library (`openid-client`) once the
demo may take a dependency; the page and tests stay.

**A9. The claims page shows every claim.** It prints each claim with a one-line meaning for the ones the provider sends (`iss`,
`sub`, `aud`, `exp`, `iat`, `auth_time`, `nonce`, `sid`, `groups`, `email`), plus the header and the raw token. The notes are
reading aids written from the design note, not from the provider's code (the exact claim set depends on the client's
configuration; the real run returned `aud, auth_time, exp, iat, iss, nonce, sid, sub`, and the note on `auth_time` is a reading
of the name, not checked in the provider's code). **Fallback:** show the raw claims only.

**A10. The kit's other pieces are linked, not run.** HCP connect lives on the step-5 branch; the kit's `vta-kit-signin` is a
different login (the kit's own flow, not OIDC) and the demo does not use it. Reason: step 5 is where the kit is a dependency
here; the sign-in crate has no JavaScript surface. **Fallback:** a second page that uses the kit's sign-in, once the kit
publishes one for Node.

**A11. Node 20 for the site, 22 for the lab run.** The site needs only `fetch` and `node:crypto`; the lab's page script needs
WebCrypto Ed25519 (Node 22). The headless tests run on 20 or later.

**A12. The provider branch is on an older `main`.** `feat/oidc-provider` has merge-base `233a095` and may need a rebase before
review (the published note of 2026-12-20). The demo uses only the standard OIDC surface (discovery, `/authorize`, `/token`,
JWKS), which is unlikely to move. **Fallback:** re-run `real-run.mjs` after a rebase.

## Polish after the by-hand Chrome run

**A13. Referrer policy `same-origin`.** The page's meta referrer was `no-referrer`, under which Chrome sends `Origin: null` on
the logout form post, so the check (which refuses a literal `null`) gave 403. Same-origin makes Chrome send the real Origin.
The check still refuses `null` and foreign origins. The headless tests set Origin by hand, so a test asserts the policy itself.
**Fallback:** also accept `null` only when `Sec-Fetch-Site: same-origin` is present.

**A14. Errors are mapped from the provider's `error_description`, not only `error`.** The provider sends `access_denied` for
three different things and tells them apart only by description (read in `op/authorize.rs`: "the person declined this
sign-in", "the sign-in did not complete", "this account is not allowed to sign in"). The demo matches those exact strings;
anything else gets "Sign-in did not complete. Start again." and provider text is never echoed. If the provider rewords them
the demo degrades to the generic message. "Did not complete" covers code expiry and the two-tab case alike (the provider
cannot tell them apart). **Fallback:** match on `error` alone and show the generic message.

**A15. Wording.** Identity is "your VTA"; the phone step is explained once ("approve on your phone in your wallet app (it holds
your VTA sign-in)"); "wallet" appears only as "wallet app". The provider's own pages are not changed here.

**A16. Error pages.** The demo's own error pages (refused callback, 403, 404, 421, 502) share one styled, viewport-aware page
with a Start again link to `/`. The provider's own "not started in this browser" page (reached with Back) is the provider's and
is not changed by this demo. **Fallback:** a provider-side link, in the VTI branch.

**A17. Log out copy.** The signed-in page says Log out only ends the school session. The provider has no end-session endpoint
(A5), so its session stays until Not me.

## Polish 2 after the real-Chrome re-check (D6)

**A18. "Did not complete" also names the allow list.** A VTA that is not on the list is refused by the provider at `prove`, so
the request is never approved and the resume answers "the sign-in did not complete"; the site's "not on the list" text only
shows if admission is withdrawn between approval and resume. Investigated in the D6 provider log (`reason="not on the allow
list"`). The one message now reads "not approved in time, or was started again somewhere else, or your VTA is not on the list
for this site". **Fallback:** a provider-side distinct description for the allow-list refusal, then map it here.

**A19. Back after Log out: no-store was already sent.** Every response already had `Cache-Control: no-store`, yet Chrome
restored the signed-in page, which is its back/forward cache, not the HTTP cache. Added Pragma and `Vary: Cookie` (cheap, and
harmless) and a `pageshow` handler that reloads a restored signed-in page. **Assumption:** the reload fixes it in Chrome; not run
in a browser here (headless tests check the headers and the script text only). **Fallback:** an `unload` listener (deprecated)
or accept the old page, since the session is gone and every action on it fails.

**A20. A stale callback while signed in redirects to /signed-in.** The text "not started from this browser, or it took too
long" is this site's, not the provider's (read in `site.mjs`). With no login in progress there is no state to validate and
nothing is read from the callback (no code exchange, no session made), so redirecting a person who already has a session
reveals nothing new. A callback with a login in progress is validated as before; with no session the error stays.
**Fallback:** keep the error and add a "Go to the signed-in page" link when a session exists.

**A21. Long inline values wrap.** `code{word-break:break-all}` for every page (the `sub` in the opening sentence made the page
435 px wide). **Fallback:** `overflow-wrap:anywhere`.

**A22. Not changed here (provider side or by design).** `/link` shows client ids, the confirm page says "Your VTA is did:key:...",
the no-JavaScript page stays "Starting.", and the two-tab case: all in the provider. The "wallet app" line on the school home is
A15 and stays.

## Same-tier summary

| Choice | Chosen | Fallback |
|---|---|---|
| Button copy | "Sign in with your VTA" (the user's decision) | "Sign in with your wallet" (one setting) |
| Where it lives | own example directory | mount in the step-5 site |
| How the provider runs | host binaries from the VTI branch | starter container, once a pin serves 0.5 |
| Real-run wallet and browser | the VTI lab stand-ins | a phone, and a TLS front |
| Logout | the site's session only | back-channel logout receiver |
| OIDC library | about 130 lines here | `openid-client` |
