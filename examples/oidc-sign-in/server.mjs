#!/usr/bin/env node
/**
 * The demo school page with a wallet sign-in button, from the environment:
 *
 *   OIDC_ISSUER=https://signin.example.org OIDC_CLIENT_ID=app-1 OIDC_CLIENT_SECRET=... \
 *   OIDC_REDIRECT_URI=https://school.example.org/callback node server.mjs
 *
 * Optional: OIDC_SITE_PORT (8790), OIDC_SITE_HOST (127.0.0.1), SCHOOL_NAME, OIDC_BUTTON_LABEL,
 * OIDC_ALLOWED_HOSTS (comma-separated host names without a port; empty: any), OIDC_SECURE_COOKIES=1 behind https.
 * The redirect URI must be one of the client's `redirect_uris` in the provider's `provider.toml` (absolute https).
 *
 * @module examples/oidc-sign-in/server
 */
import { createSite, OidcRp } from "./site.mjs";

const need = (k) => {
  if (!process.env[k]) {
    console.error(`${k} is required (see examples/oidc-sign-in/README.md)`);
    process.exit(2);
  }
  return process.env[k];
};
const rp = new OidcRp({
  issuer: need("OIDC_ISSUER"),
  clientId: need("OIDC_CLIENT_ID"),
  clientSecret: need("OIDC_CLIENT_SECRET"),
  redirectUri: need("OIDC_REDIRECT_URI"),
});
const site = createSite({
  rp,
  schoolName: process.env.SCHOOL_NAME,
  buttonLabel: process.env.OIDC_BUTTON_LABEL,
  secureCookies: process.env.OIDC_SECURE_COOKIES === "1",
  allowedHosts: process.env.OIDC_ALLOWED_HOSTS ? process.env.OIDC_ALLOWED_HOSTS.split(",") : undefined,
});
const port = Number(process.env.OIDC_SITE_PORT ?? 8790);
const host = process.env.OIDC_SITE_HOST ?? "127.0.0.1";
await rp.discover();
await site.listen(port, host);
console.log(`sign-in demo on http://${host}:${port}/ (issuer ${process.env.OIDC_ISSUER})`);
