/**
 * A demo school page with one sign-in button. It shows the whole app side of a wallet sign-in in about 150 lines:
 *
 *   GET  /            the page; a "Sign in with your wallet" button (a link to /login)
 *   GET  /login       starts the OIDC code + PKCE flow and sends the browser to the provider
 *   GET  /callback    the provider sends the browser back here with a code; the site checks it and reads the ID token
 *   GET  /signed-in   shows the ID token's claims (sub is the person's pairwise subject for THIS app)
 *   POST /logout      ends this site's session (the provider has no end-session endpoint; see README)
 *
 * State is in memory (one process, a demo). Cookies: `oidc_txn` (the login in progress, 10 minutes) and `oidc_sid`
 * (the session, one hour), both HttpOnly and SameSite=Lax. Set `secure` when the site is served over https.
 *
 * @module examples/oidc-sign-in/site
 */
import { createServer } from "node:http";
import crypto from "node:crypto";
import { OidcError, OidcRp } from "./oidc-rp.mjs";

/** The button's words. The design note (oidc-provider.md) calls the feature "sign in with your wallet". */
export const DEFAULT_BUTTON_LABEL = "Sign in with your wallet";

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const TXN_SECS = 600;
const SESSION_SECS = 3600;

function cookieOf(req, name) {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** What a claim means, in plain words, for the signed-in page. Unlisted claims are shown without a note. */
const CLAIM_NOTES = {
  iss: "who issued the token: your VTA's sign-in provider",
  sub: "your pairwise subject: stable for you in this app, different in every other app",
  aud: "the app the token is for (this site's client id)",
  exp: "the token's end of life; this site's own session is separate",
  iat: "when it was issued",
  auth_time: "when you approved in your wallet",
  nonce: "ties the token to the login this browser started",
  sid: "the provider's session id",
  groups: "from the provider's allow list, sent only to apps that ask",
  email: "a synthetic address for this app, not a real mailbox",
};

const TIME_CLAIMS = new Set(["exp", "iat", "auth_time", "nbf"]);

function shown(name, value) {
  if (TIME_CLAIMS.has(name) && typeof value === "number") return `${value} (${new Date(value * 1000).toISOString()})`;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function page(school, body, title) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${esc(title)} - ${esc(school)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}
header{border-bottom:3px solid #7a1f2b;margin-bottom:1.5rem}h1{color:#7a1f2b;margin:.2rem 0}
a.button,button{display:inline-block;background:#7a1f2b;color:#fff;border:0;border-radius:6px;padding:.7rem 1.1rem;font:inherit;text-decoration:none;cursor:pointer}
table{border-collapse:collapse;width:100%}th,td{text-align:left;border-bottom:1px solid #ddd;padding:.4rem .5rem;vertical-align:top}
td code{word-break:break-all}.note{color:#555;font-size:.9rem}.err{border-left:4px solid #b00020;padding:.5rem 1rem;background:#fdecee}</style></head>
<body><header><h1>${esc(school)}</h1></header><main>${body}</main></body></html>`;
}

/**
 * The site's request handler and its state. `cfg`: `{ rp: OidcRp, schoolName?, buttonLabel?, secureCookies?, allowedHosts? }`.
 * Returns `{ handler, sessions }` (the map is exposed for tests).
 */
export function createSite(cfg) {
  const rp = cfg.rp;
  const school = cfg.schoolName ?? "Round Rock Academy";
  const label = cfg.buttonLabel ?? DEFAULT_BUTTON_LABEL;
  const secure = cfg.secureCookies ? "; Secure" : "";
  const txns = new Map(); // state -> { txn, exp }
  const sessions = new Map(); // sid -> { claims, header, idToken, exp }

  const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
    res.end(body);
  };
  const redirect = (res, to, setCookies = []) => {
    res.writeHead(302, { location: to, "cache-control": "no-store", ...(setCookies.length ? { "set-cookie": setCookies } : {}) });
    res.end();
  };
  const sessionOf = (req) => {
    const sid = cookieOf(req, "oidc_sid");
    const s = sid && sessions.get(sid);
    if (!s) return null;
    if (s.exp < Date.now()) {
      sessions.delete(sid);
      return null;
    }
    return s;
  };

  const home = (req, res, error) =>
    send(
      res,
      error ? 400 : 200,
      page(
        school,
        `${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<p>Apply to ${esc(school)}, or look at your application. Sign in with the wallet that holds your VTA identity: you approve on your phone, and this site never sees a password or your identifier.</p>
<p><a class="button" href="/login">${esc(label)}</a></p>`,
        "Sign in",
      ),
    );

  const signedIn = (req, res) => {
    const s = sessionOf(req);
    if (!s) return redirect(res, "/");
    const rows = Object.entries(s.claims)
      .map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td><code>${esc(shown(k, v))}</code>${CLAIM_NOTES[k] ? `<div class="note">${esc(CLAIM_NOTES[k])}</div>` : ""}</td></tr>`)
      .join("");
    send(
      res,
      200,
      page(
        school,
        `<h2>You are signed in</h2>
<p>Your subject here is <code data-claim="sub">${esc(s.claims.sub)}</code>. It is pairwise: another app gets another subject for the same person, so apps cannot match their users up.</p>
<h3>ID token claims</h3><table data-claims>${rows}</table>
<details><summary>Header and raw token</summary><pre>${esc(JSON.stringify(s.header, null, 2))}</pre><pre style="white-space:pre-wrap;word-break:break-all">${esc(s.idToken)}</pre></details>
<form method="post" action="/logout"><p><button type="submit">Log out</button></p></form>`,
        "Signed in",
      ),
    );
  };

  /** A POST from another web page is refused: Origin, when sent, must be this host. */
  const sameOrigin = (req) => {
    const o = req.headers.origin;
    if (o === undefined) return true;
    try {
      return new URL(o).host === req.headers.host;
    } catch {
      return false;
    }
  };

  async function handler(req, res) {
    const url = new URL(req.url, "http://site.invalid");
    try {
      if (cfg.allowedHosts && !cfg.allowedHosts.includes(String(req.headers.host ?? "").replace(/:\d+$/, ""))) {
        return send(res, 421, page(school, "<p>Not allowed from this host name.</p>", "Not allowed"));
      }
      if (req.method === "GET" && url.pathname === "/") return sessionOf(req) ? redirect(res, "/signed-in") : home(req, res);
      if (req.method === "GET" && url.pathname === "/login") {
        if (!rp.disc) await rp.discover();
        const { url: to, txn } = rp.beginLogin();
        for (const [k, v] of txns) if (v.exp < Date.now()) txns.delete(k);
        txns.set(txn.state, { txn, exp: Date.now() + TXN_SECS * 1000 });
        return redirect(res, to, [cookie("oidc_txn", txn.state, TXN_SECS)]);
      }
      if (req.method === "GET" && url.pathname === "/callback") {
        const state = cookieOf(req, "oidc_txn");
        const entry = state && txns.get(state);
        if (state) txns.delete(state); // one use
        const clear = cookie("oidc_txn", "", 0);
        if (!entry || entry.exp < Date.now()) {
          res.setHeader("set-cookie", clear);
          return home(req, res, "That sign-in was not started from this browser, or it took too long. Try again.");
        }
        let out;
        try {
          out = await rp.finishLogin(url.searchParams, entry.txn);
        } catch (e) {
          if (!(e instanceof OidcError)) throw e;
          res.setHeader("set-cookie", clear);
          const why = e.code === "access_denied" ? "Your wallet declined, or your identity is not on the list for this site." : `Sign-in failed (${e.code}).`;
          return home(req, res, why);
        }
        const sid = crypto.randomBytes(24).toString("base64url");
        sessions.set(sid, { ...out, exp: Date.now() + SESSION_SECS * 1000 });
        return redirect(res, "/signed-in", [clear, cookie("oidc_sid", sid, SESSION_SECS)]);
      }
      if (req.method === "GET" && url.pathname === "/signed-in") return signedIn(req, res);
      if (req.method === "POST" && url.pathname === "/logout") {
        if (!sameOrigin(req)) return send(res, 403, page(school, "<p>Refused: the request came from another page.</p>", "Refused"));
        const sid = cookieOf(req, "oidc_sid");
        if (sid) sessions.delete(sid);
        return redirect(res, "/", [cookie("oidc_sid", "", 0)]);
      }
      send(res, 404, page(school, "<p>Not found.</p>", "Not found"));
    } catch (e) {
      console.error("oidc-sign-in:", e?.message ?? e);
      send(res, 502, page(school, `<p class="err" role="alert">Sign-in is not available right now (the provider could not be reached). Try again later.</p>`, "Unavailable"));
    }
  }

  return { handler, sessions, listen: (port, host = "127.0.0.1") => new Promise((ok) => { const s = createServer(handler); s.listen(port, host, () => ok(s)); }) };
}

export { OidcRp };
