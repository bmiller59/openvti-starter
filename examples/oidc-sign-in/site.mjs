/**
 * A demo school page with one sign-in button. It shows the whole app side of a wallet sign-in in about 150 lines:
 *
 *   GET  /            the page; a "Sign in with your VTA" button (a link to /login)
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

/** The button's words. Decided by the user: the VTA is an important concept, so the button names it. */
export const DEFAULT_BUTTON_LABEL = "Sign in with your VTA";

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
  auth_time: "when you approved on your phone",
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

// The referrer policy is same-origin, not no-referrer, on purpose: under no-referrer Chrome sends "Origin: null" on the
// logout form's same-origin POST, which sameOrigin() rightly refuses (the Log out button answered 403). Same-origin
// sends the real Origin to this site only and no referrer to any other site.

/** The provider's `error_description` strings (vti-oidc-provider op/authorize.rs) mapped to plain messages. */
const DENIED = {
  "the person declined this sign-in": "You declined this sign-in. Nothing was shared with this site.",
  "the sign-in did not complete": "The sign-in was not approved in time, or was started again somewhere else, or your VTA is not on the list for this site. Nothing was shared with this site.",
  "this account is not allowed to sign in": "Your VTA is not on the list for this site. Ask the school to add you.",
};
const GENERIC_FAIL = "Sign-in did not complete. Start again.";

/** A message for an OidcError. Only fixed strings are returned: provider text is looked up, never echoed. */
function failureMessage(e) {
  if (e.code === "access_denied" && Object.hasOwn(DENIED, e.message)) return DENIED[e.message];
  return GENERIC_FAIL;
}

function page(school, body, title) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin"><link rel="icon" href="data:,"><title>${esc(title)} - ${esc(school)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}
header{border-bottom:3px solid #7a1f2b;margin-bottom:1.5rem}h1{color:#7a1f2b;margin:.2rem 0}
a.button,button{display:inline-block;background:#7a1f2b;color:#fff;border:0;border-radius:6px;padding:.7rem 1.1rem;font:inherit;text-decoration:none;cursor:pointer}
table{border-collapse:collapse;width:100%}th,td{text-align:left;border-bottom:1px solid #ddd;padding:.4rem .5rem;vertical-align:top}
code{word-break:break-all}.note{color:#555;font-size:.9rem}.err{border-left:4px solid #b00020;padding:.5rem 1rem;background:#fdecee}</style></head>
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
  // Nothing here may be cached or shared between people: pages depend on the session cookie, and Back after Log out must not
  // show the old page. no-store, Pragma (old proxies) and Vary: Cookie say so on every response.
  const NO_CACHE = { "cache-control": "no-store", pragma: "no-cache", vary: "Cookie" };
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...NO_CACHE, "x-content-type-options": "nosniff", ...headers });
    res.end(body);
  };
  const redirect = (res, to, setCookies = []) => {
    res.writeHead(302, { location: to, ...NO_CACHE, ...(setCookies.length ? { "set-cookie": setCookies } : {}) });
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

  const home = (req, res) =>
    send(
      res,
      200,
      page(
        school,
        `<p>Apply to ${esc(school)}, or look at your application. Sign in with your VTA: approve on your phone in your wallet app (it holds your VTA sign-in). This site never sees a password or your identifier.</p>
<p><a class="button" href="/login">${esc(label)}</a></p>`,
        "Sign in",
      ),
    );

  /** The demo's own error page: styled, phone-sized (see page()), and a way back to the start. */
  const errorPage = (res, status, message, title = "Sign-in problem") =>
    send(res, status, page(school, `<p class="err" role="alert">${esc(message)}</p><p><a class="button" href="/">Start again</a></p>`, title));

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
<form method="post" action="/logout"><p><button type="submit">Log out</button></p></form>
<script>addEventListener("pageshow",function(e){if(e.persisted)location.reload()})</script>
<p class="note">Log out only ends the school session. Your VTA's sign-in provider keeps its own session until you choose Not me on its page.</p>`,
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
        return errorPage(res, 421, "Not allowed from this host name.", "Not allowed");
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
          // Back twice from the signed-in page, then Continue: a callback with no login in progress. If this browser is
          // already signed in there is nothing to finish and nothing is read from the callback (no code is exchanged, the
          // state is not trusted), so send the person to the page they already have. Anyone else gets the error.
          if (sessionOf(req)) return redirect(res, "/signed-in", [clear]);
          res.setHeader("set-cookie", clear);
          return errorPage(res, 400, "That sign-in was not started from this browser, or it took too long.");
        }
        let out;
        try {
          out = await rp.finishLogin(url.searchParams, entry.txn);
        } catch (e) {
          if (!(e instanceof OidcError)) throw e;
          res.setHeader("set-cookie", clear);
          return errorPage(res, 400, failureMessage(e));
        }
        const sid = crypto.randomBytes(24).toString("base64url");
        sessions.set(sid, { ...out, exp: Date.now() + SESSION_SECS * 1000 });
        return redirect(res, "/signed-in", [clear, cookie("oidc_sid", sid, SESSION_SECS)]);
      }
      if (req.method === "GET" && url.pathname === "/signed-in") return signedIn(req, res);
      if (req.method === "POST" && url.pathname === "/logout") {
        if (!sameOrigin(req)) return errorPage(res, 403, "Refused: the request came from another page.", "Refused");
        const sid = cookieOf(req, "oidc_sid");
        if (sid) sessions.delete(sid);
        return redirect(res, "/", [cookie("oidc_sid", "", 0)]);
      }
      errorPage(res, 404, "Not found.", "Not found");
    } catch (e) {
      console.error("oidc-sign-in:", e?.message ?? e);
      errorPage(res, 502, "Sign-in is not available right now (the provider could not be reached). Try again later.", "Unavailable");
    }
  }

  return { handler, sessions, listen: (port, host = "127.0.0.1") => new Promise((ok) => { const s = createServer(handler); s.listen(port, host, () => ok(s)); }) };
}

export { OidcRp };
