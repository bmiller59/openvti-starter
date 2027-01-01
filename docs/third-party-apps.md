# Off-the-shelf apps: sign in with your VTA

Back to the [docs index](README.md). Tested 2026-12-31 on one Linux machine: **oauth2-proxy 7.15.6, Grafana 13.4.1 and
Gitea 29.0.0** (official images, pinned by digest in [`compose.yml`](../examples/third-party-apps/compose.yml)) sign people
in through the provider pinned in [`pins.json`](../pins.json) (VTI `e9d91767a`), and refuse a person who is not on the allow
list. None of the three needed a code change: configuration only.

**What is a stand-in.** The phone is a scripted `did:key` person, not Keyring. The issuer `https://oidc-lab.test` is a
made-up name with a private certificate authority made for the run. The browser is a real headless Chrome with a
throwaway profile. Local playground only ([SECURITY.md](SECURITY.md)).

## Run it

Needs what [two-use-cases.md](two-use-cases.md) needs, plus Chrome or Chromium (`BROWSER_BIN` picks one), `openssl`,
`curl` and about 2 GB of disk for the app images.

```sh
npm run up
npm run apps:up         # recreates the provider with one client per app, starts the apps behind a TLS front on 127.0.0.1:19643
npm run apps:check      # signs in to each app, listed and unlisted person; screenshots in .vta/third-party/shots/
npm run apps:down       # removes the apps and their certificate and secrets
npm run oidc:down && npm run down
```

`npm run apps:check -- grafana` checks one app. `TPA_PORT` moves the front's port. A passing run prints one `ok` line per
app and person, with who the app thinks signed in, and under it the HTTP errors the browser saw.

Expected errors in that list, all harmless: `422 POST …/v1/trust-tasks` (the provider's sign-in page polling: "not approved
yet", or a refusal), `404 …/favicon.ico`, the app's own `401`/`403` for a person who is not signed in, and Grafana's `404`
on its own `user-storage` API.

## What every app needs

| Need | Why |
|---|---|
| Issuer `https://<name>`, and `discovery`, `token` and `jwks` reachable **from the app's server** | The provider accepts only an `https` issuer with no port. In a container the name must resolve and the certificate must be trusted there too, not only in your browser. |
| A `[[clients]]` table in `provider.toml` | One per app, with its redirect URI. The secret is made by you or by `vti-oidc-provider clients new-secret`; the provider stores its SHA-256. |
| PKCE `S256` | Required by default. An app that cannot send it needs `require_pkce = false` on its client (a confidential client only). |
| An app that accepts ES256 or EdDSA | The provider never signs RS256. All three apps here took both the algorithms they were tried with (below). |
| `email = "synthetic"` if the app wants an email | The provider has no email addresses. It makes one per person and per app, on the domain you name in `synthetic_email_domain` (not the app's own), and never says it is verified. |

To register your own app with this lab's provider, put its `[[clients]]` table in a file and start the provider with
`OIDC_CLIENTS_FILE=/absolute/path/clients.toml npm run oidc:up` (after `npm run oidc:down`: clients are read at first
boot). The tables the three apps use are built in [`scripts/lib/third-party-apps.ts`](../scripts/lib/third-party-apps.ts):

```toml
[[clients]]
client_id = "grafana"
client_secret_sha256 = "<SHA-256 of the secret, hex>"
redirect_uris = ["https://grafana.oidc-lab.test/login/generic_oauth"]
app_name = "Grafana"                          # shown on the sign-in page
email = "synthetic"
synthetic_email_domain = "vta.invalid"
groups = true                                 # send the allow list's groups
```

## Per app

The full settings are in [`compose.yml`](../examples/third-party-apps/compose.yml). The ones that matter:

### oauth2-proxy

| Setting | Value |
|---|---|
| `OAUTH2_PROXY_PROVIDER` / `OIDC_ISSUER_URL` | `oidc` / the issuer; discovery does the rest |
| `OAUTH2_PROXY_CODE_CHALLENGE_METHOD` | `S256` (**required**, off by default) |
| `OAUTH2_PROXY_SCOPE` | `openid email` |
| `OAUTH2_PROXY_EMAIL_DOMAINS` | `*` |
| `OAUTH2_PROXY_PROVIDER_CA_FILES` | only for a private certificate authority |

Client: `email = "synthetic"`, or no email and `OAUTH2_PROXY_OIDC_EMAIL_CLAIM=sub` (both work). oauth2-proxy exits at start
if discovery fails, so start it after the issuer is reachable.

### Grafana (generic OAuth)

| Setting (`GF_AUTH_GENERIC_OAUTH_…`) | Value |
|---|---|
| `AUTH_URL`, `TOKEN_URL`, `API_URL` | `<issuer>/authorize`, `/token`, `/userinfo` (no discovery) |
| `SCOPES` | `openid email` |
| `USE_PKCE` | `true` (**required**) |
| `VALIDATE_ID_TOKEN`, `JWK_SET_URL` | `true`, `<issuer>/jwks.json`: checking the signature is off by default |
| `ROLE_ATTRIBUTE_PATH` | `contains(groups[*], 'editors') && 'Editor' \|\| 'Viewer'` (tested: `groups = ["editors"]` on the person's allow list entry gave Editor, none gave Viewer) |
| `GF_SERVER_ROOT_URL` | Grafana's public URL (it builds the redirect URI from it) |

With a private certificate authority set **both** `TLS_CLIENT_CA` and `SSL_CERT_FILE`: the JWKS is fetched without
`TLS_CLIENT_CA`. Client: `email = "synthetic"`, or no email and `EMAIL_ATTRIBUTE_PATH=sub` (Grafana then lower-cases the
identifier; prefer the synthetic address).

### Gitea

Gitea takes the provider from its database, not from the environment:

```sh
gitea admin auth add-oauth --provider openidConnect --name vta --key <client_id> --secret <secret> \
  --auto-discover-url <issuer>/.well-known/openid-configuration --scopes email
```

| Setting | Value |
|---|---|
| `[oauth2_client] ENABLE_AUTO_REGISTRATION`, `USERNAME` | `true`, `email` (the user name is `u-<32 hex>`) |
| `[oauth2_client] ACCOUNT_LINKING` | `disabled`: never link accounts by a synthetic email |
| `SSL_CERT_FILE` | only for a private certificate authority |

Client: **`require_pkce = false`** (Gitea sends no challenge) and `email = "synthetic"` (auto registration requires an email).
Redirect URI `<gitea>/user/oauth2/<name>/callback`.

## What failed, and why

Each was run on purpose against the same stack. None is a provider defect: the provider did what its configuration says.

| Tried | What the person saw | Cause and fix |
|---|---|---|
| oauth2-proxy without `CODE_CHALLENGE_METHOD` | 403 at the callback: `a PKCE code_challenge is required` | It sends no PKCE unless told to. Set `S256`. |
| Gitea with the default client (`require_pkce = true`) | "a PKCE code_challenge is required" on Gitea's sign-in page | Its OpenID Connect source sends no PKCE. `require_pkce = false`. |
| Grafana with `USE_PKCE=false` (its default) | `Login failed: Login provider denied login request` | Same refusal. Set `USE_PKCE=true`. |
| oauth2-proxy, client without `email` | 500: `neither the id_token nor the profileURL set an email` | Synthetic email, or `OIDC_EMAIL_CLAIM=sub`. |
| Grafana, client without `email` | Login failed: `Error getting email address` (it tries `/userinfo/emails`, which does not exist) | Synthetic email, or `EMAIL_ATTRIBUTE_PATH=sub`. |
| Gitea, client without `email` | Back on the sign-in page; log: `doesn't return required fields: email` | Synthetic email. |
| Grafana, private CA with only `TLS_CLIENT_CA` and `VALIDATE_ID_TOKEN` | Login failed: `signing key not found for kid` (the log shows an unknown-authority error first) | Also set `SSL_CERT_FILE`. |

Signing algorithms that signed in: oauth2-proxy ES256 and EdDSA; Grafana (validating the ID token) ES256 and EdDSA; Gitea
ES256 and EdDSA (whether Gitea checks the signature was **not** tested).

## Things to know

- **The identifier is per app.** Each app has its own redirect host, so each sees a different `sub` and synthetic email for
  the same person.
- **Signing out of an app does not sign out of the provider** (it has no end-session endpoint): see
  [two-use-cases.md](two-use-cases.md).
- **Removing a person** from the allow list stops new sign-ins; an app's existing session lasts until the app ends it.
- **Not tried:** a real wallet or phone, a public DNS name and certificate, back-channel logout, refresh tokens (off for
  these clients), a decline on the phone (the refusal tested is a person off the allow list), VTC admission, a public client,
  and any other app.
