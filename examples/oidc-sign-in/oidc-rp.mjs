/**
 * A small OpenID Connect relying party: the part of "Sign in with your wallet" that is the app's own work. Code flow
 * with PKCE (S256), `client_secret_basic`, and the checks a relying party must make on the ID token. No dependencies
 * (node:crypto and fetch only).
 *
 * It follows the lab client of the VTI repository's OIDC provider (`vti-oidc-provider/lab/node/oidc-client.mjs`), with
 * the provider's rules: the signature is ES256 or EdDSA (the provider never offers RS256, so this refuses it too), the
 * issuer is the one configured, and the nonce is the one this login sent.
 *
 * `transport` is for tests and the lab: a function `(url, { method, headers, body }) => { status, headers, text }`.
 * The default is `fetch`.
 *
 * @module examples/oidc-sign-in/oidc-rp
 */
import crypto from "node:crypto";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const ALGS = ["ES256", "EdDSA"];

/** A response from `fetch`, in the shape `transport` returns. */
async function fetchTransport(url, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(url, { method, headers, body, redirect: "manual" });
  return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
}

export class OidcError extends Error {
  /** `code` is a short stable word the page can show: what failed, not the provider's raw text. */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export class OidcRp {
  /** cfg: { issuer, clientId, clientSecret, redirectUri, scope?, transport? } */
  constructor(cfg) {
    for (const k of ["issuer", "clientId", "clientSecret", "redirectUri"]) {
      if (!cfg[k]) throw new Error(`OidcRp: ${k} is required`);
    }
    this.cfg = { scope: "openid", transport: fetchTransport, ...cfg };
    this.disc = null;
    this.jwks = null;
  }

  async #get(url) {
    const r = await this.cfg.transport(url, { method: "GET" });
    if (r.status !== 200) throw new OidcError("provider_unreachable", `GET ${url}: HTTP ${r.status}`);
    return JSON.parse(r.text);
  }

  /** Read discovery and the JWKS. Call once at start, and again after a signature fails on an unknown `kid` (rotation). */
  async discover() {
    const disc = await this.#get(`${this.cfg.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
    if (disc.issuer !== this.cfg.issuer) throw new OidcError("issuer_mismatch", `discovery says issuer ${disc.issuer}`);
    this.disc = disc;
    this.jwks = await this.#get(disc.jwks_uri);
    return disc;
  }

  /** The URL to send the browser to, and what to remember until it comes back: `{ url, txn }`. */
  beginLogin() {
    if (!this.disc) throw new Error("call discover() first");
    const verifier = b64u(crypto.randomBytes(48));
    const txn = { state: b64u(crypto.randomBytes(18)), nonce: b64u(crypto.randomBytes(18)), verifier };
    const q = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: this.cfg.redirectUri,
      response_type: "code",
      scope: this.cfg.scope,
      state: txn.state,
      nonce: txn.nonce,
      code_challenge: b64u(crypto.createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
    });
    return { url: `${this.disc.authorization_endpoint}?${q}`, txn };
  }

  /**
   * The browser came back with `params` (the callback's query). Check it against `txn`, swap the code for tokens and
   * verify the ID token. Returns `{ header, claims, idToken }`; throws `OidcError` with a `code` otherwise.
   */
  async finishLogin(params, txn) {
    if (!txn) throw new OidcError("no_login_in_progress", "no login was started from this browser");
    if (params.get("state") !== txn.state) throw new OidcError("state_mismatch", "state does not match");
    // RFC 9207: when the provider says who answered, it must be the issuer we asked.
    if (params.has("iss") && params.get("iss") !== this.cfg.issuer) throw new OidcError("issuer_mismatch", "iss parameter");
    if (params.has("error")) throw new OidcError(params.get("error"), params.get("error_description") ?? params.get("error"));
    const code = params.get("code");
    if (!code) throw new OidcError("no_code", "the callback has no code");
    const r = await this.cfg.transport(this.disc.token_endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: this.#basic(),
        "cache-control": "no-cache",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: this.cfg.redirectUri,
        code_verifier: txn.verifier,
      }).toString(),
    });
    let tok;
    try {
      tok = JSON.parse(r.text);
    } catch {
      throw new OidcError("token_endpoint", `token endpoint: HTTP ${r.status}, not JSON`);
    }
    if (r.status !== 200) throw new OidcError(tok.error ?? "token_endpoint", tok.error_description ?? `HTTP ${r.status}`);
    if (!tok.id_token) throw new OidcError("no_id_token", "the token response has no id_token");
    return { ...this.verifyIdToken(tok.id_token, txn.nonce), idToken: tok.id_token };
  }

  #basic() {
    const enc = (s) => encodeURIComponent(s).replace(/%20/g, "+");
    return "Basic " + Buffer.from(`${enc(this.cfg.clientId)}:${enc(this.cfg.clientSecret)}`).toString("base64");
  }

  /** The checks a relying party must make (OIDC Core 3.1.3.7). Returns `{ header, claims }` or throws. */
  verifyIdToken(jwt, nonce) {
    const parts = String(jwt).split(".");
    if (parts.length !== 3) throw new OidcError("bad_id_token", "not a three-part JWT");
    const [h, p, s] = parts;
    let header, claims;
    try {
      header = JSON.parse(Buffer.from(h, "base64url"));
      claims = JSON.parse(Buffer.from(p, "base64url"));
    } catch {
      throw new OidcError("bad_id_token", "header or payload is not JSON");
    }
    if (!ALGS.includes(header.alg)) throw new OidcError("bad_alg", `alg ${header.alg} is not accepted`);
    const jwk = this.jwks?.keys?.find((k) => k.kid === header.kid);
    if (!jwk) throw new OidcError("unknown_kid", `no JWKS key for kid ${header.kid}`);
    const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const data = Buffer.from(`${h}.${p}`);
    const sig = Buffer.from(s, "base64url");
    const ok =
      header.alg === "ES256"
        ? crypto.verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig)
        : crypto.verify(null, data, key, sig);
    if (!ok) throw new OidcError("bad_signature", "the ID token's signature does not verify");
    if (claims.iss !== this.cfg.issuer) throw new OidcError("issuer_mismatch", `iss ${claims.iss}`);
    if (![].concat(claims.aud).includes(this.cfg.clientId)) throw new OidcError("audience_mismatch", "aud");
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) throw new OidcError("expired", "the ID token has expired");
    if (claims.nonce !== nonce) throw new OidcError("nonce_mismatch", "nonce");
    if (typeof claims.sub !== "string" || !claims.sub) throw new OidcError("bad_id_token", "no sub");
    return { header, claims };
  }
}
