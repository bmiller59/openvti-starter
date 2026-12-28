// Pure parts of the phone sign-in (`npm run start:oidc-phone`, `npm run oidc:allow`), tested in scripts/test/phone.test.ts.
export const REGISTER_SERVER_TASK = "https://trusttasks.org/spec/vta/webvh/servers/register/1.0";
export const LIST_SERVERS_TASK = "https://trusttasks.org/spec/vta/webvh/servers/list/1.0";
/** The id the DID host is registered under at the VTA, and the one the OIDC provider's setup names. */
export const DID_HOST_ID = "starter";

/** A DID that may be put on the OIDC provider's allow list. Strict: it is written into a TOML string. */
export function allowedDid(raw: string | undefined): string | undefined {
  const s = (raw ?? "").trim();
  return /^did:(webvh|web|key|scid|webs):[A-Za-z0-9._:%-]{10,400}$/.test(s) ? s : undefined;
}
export const allowEntry = (did: string): string => `[[allow]]\ndid = "${did}"\n\n`;
export const listedDids = (toml: string): string[] => [...toml.matchAll(/^\s*did\s*=\s*"([^"]+)"/gm)].map((m) => m[1]);

/** The variables the three extra services read, from the tunnel hosts. */
export function phoneEnv(hosts: { didHost: string; oidcHost: string; appHost: string; vtaDid: string }): Record<string, string> {
  return {
    DID_HOST_PUBLIC_HOST: hosts.didHost,
    DID_HOST_ADMIN_DID: hosts.vtaDid,
    OIDC_ISSUER_HOST: hosts.oidcHost,
    OIDC_REDIRECT_URI: `https://${hosts.appHost}/callback`,
    OIDC_WEBVH_SERVER: DID_HOST_ID,
    OIDC_PUBLIC: "1",
  };
}

/** The demo school page's environment (examples/oidc-sign-in/server.mjs), https behind its tunnel. */
export function appEnv(o: { issuerHost: string; clientId: string; secret: string; redirectUri: string; port: number }): Record<string, string> {
  return {
    OIDC_ISSUER: `https://${o.issuerHost}`,
    OIDC_CLIENT_ID: o.clientId,
    OIDC_CLIENT_SECRET: o.secret,
    OIDC_REDIRECT_URI: o.redirectUri,
    OIDC_SECURE_COOKIES: "1",
    OIDC_ALLOWED_HOSTS: new URL(o.redirectUri).host,
    OIDC_SITE_PORT: String(o.port),
  };
}
