// The pure parts of `npm run apps:*` (scripts/third-party-apps.ts), so they can be tested.
import { createHash, randomBytes } from "node:crypto";

export const ISSUER_HOST = "oidc-lab.test";

export type App = {
  id: string;
  name: string;
  redirectPath: string;
  /** The [[clients]] keys this app needs beyond id, secret and redirect URI. */
  settings: Record<string, string | boolean>;
  /** The env file the app's container reads: the variable that holds the client secret, and any other secrets. */
  secretVar: string;
  extraSecrets: string[];
};

// A synthetic address must be on a domain that is not the app's own (the provider refuses that).
const EMAIL = { email: "synthetic", synthetic_email_domain: "vta.invalid" };

export const APPS: App[] = [
  { id: "oauth2-proxy", name: "oauth2-proxy", redirectPath: "/oauth2/callback", settings: { ...EMAIL }, secretVar: "OAUTH2_PROXY_CLIENT_SECRET", extraSecrets: ["OAUTH2_PROXY_COOKIE_SECRET"] },
  { id: "grafana", name: "Grafana", redirectPath: "/login/generic_oauth", settings: { ...EMAIL, groups: true }, secretVar: "GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET", extraSecrets: ["GF_SECURITY_ADMIN_PASSWORD"] },
  // Gitea sends no PKCE challenge as an OpenID Connect client, so its client has to be told not to require one.
  { id: "gitea", name: "Gitea", redirectPath: "/user/oauth2/vta/callback", settings: { ...EMAIL, require_pkce: false }, secretVar: "GITEA_OIDC_SECRET", extraSecrets: [] },
];

export const appHost = (app: App) => `${app.id}.${ISSUER_HOST}`;
export const redirectUri = (app: App) => `https://${appHost(app)}${app.redirectPath}`;

/** 32 random bytes, base64url without padding: what `vti-oidc-provider clients new-secret` makes (and 32+ characters). */
export const newSecret = () => randomBytes(32).toString("base64url");
export const secretDigest = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** One `[[clients]]` table for provider.toml. Holds the secret's digest, never the secret. */
export function clientToml(app: App, secret: string): string {
  const lines = [
    "[[clients]]",
    `client_id = ${JSON.stringify(app.id)}`,
    `client_secret_sha256 = ${JSON.stringify(secretDigest(secret))}`,
    `redirect_uris = [${JSON.stringify(redirectUri(app))}]`,
    `app_name = ${JSON.stringify(app.name)}`,
    ...Object.entries(app.settings).map(([k, v]) => `${k} = ${typeof v === "boolean" ? v : JSON.stringify(v)}`),
  ];
  return `${lines.join("\n")}\n`;
}

/** The env file of one app's container. */
export function appEnv(app: App, secret: string, make: () => string = newSecret): string {
  // oauth2-proxy wants a cookie secret of 16, 24 or 32 bytes: 32 characters here.
  const extra = app.extraSecrets.map((name) => `${name}=${name === "OAUTH2_PROXY_COOKIE_SECRET" ? make().slice(0, 32) : make()}`);
  return `${[`${app.secretVar}=${secret}`, ...extra].join("\n")}\n`;
}
