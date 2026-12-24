// Headless: the demo site against a mock OIDC provider on localhost (a real HTTP server that signs real ES256 ID tokens
// and checks PKCE and client authentication). Proves the round trip, the claim display, logout, and the refusals.
// It does NOT prove the real vti-oidc-provider agrees: that is the lab run in docs/oidc-sign-in-demo.md.
//   node --test examples/oidc-sign-in/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { createSite, DEFAULT_BUTTON_LABEL } from "./site.mjs";
import { OidcRp } from "./oidc-rp.mjs";

const b64u = (b) => Buffer.from(b).toString("base64url");
const CLIENT = { id: "app-1", secret: "s3cret value" };

/** A provider that approves (or declines) at once. `mode` changes what it does wrong. */
async function mockProvider({ decline = false, tamper = null } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const other = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "ES256", use: "sig" };
  const codes = new Map();
  const seen = { tokenCalls: 0, basicOk: false, pkceOk: false };
  let redirectUri;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const json = (o, status = 200) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
    const base = `http://127.0.0.1:${srv.address().port}`;
    if (u.pathname === "/.well-known/openid-configuration")
      return json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks.json`, subject_types_supported: ["pairwise"], id_token_signing_alg_values_supported: ["ES256", "EdDSA"] });
    if (u.pathname === "/jwks.json") return json({ keys: [jwk] });
    if (u.pathname === "/authorize") {
      const q = u.searchParams;
      assert.equal(q.get("code_challenge_method"), "S256");
      assert.equal(q.get("response_type"), "code");
      assert.equal(q.get("client_id"), CLIENT.id);
      redirectUri = q.get("redirect_uri");
      const back = new URL(redirectUri);
      back.searchParams.set("state", tamper === "state" ? "forged" : q.get("state"));
      if (decline) {
        back.searchParams.set("error", decline.error ?? "access_denied");
        back.searchParams.set("error_description", decline.description ?? "the person declined this sign-in");
      }
      else {
        const code = b64u(crypto.randomBytes(12));
        codes.set(code, { challenge: q.get("code_challenge"), nonce: q.get("nonce") });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { location: back });
      return res.end();
    }
    if (u.pathname === "/token" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.tokenCalls++;
        const f = new URLSearchParams(body);
        const want = "Basic " + Buffer.from(`${encodeURIComponent(CLIENT.id)}:${encodeURIComponent(CLIENT.secret).replace(/%20/g, "+")}`).toString("base64");
        seen.basicOk = req.headers.authorization === want;
        const rec = codes.get(f.get("code"));
        codes.delete(f.get("code")); // a code is single use
        if (!seen.basicOk || !rec) return json({ error: "invalid_grant" }, 400);
        seen.pkceOk = b64u(crypto.createHash("sha256").update(f.get("code_verifier")).digest()) === rec.challenge;
        if (!seen.pkceOk || f.get("redirect_uri") !== redirectUri) return json({ error: "invalid_grant" }, 400);
        const now = Math.floor(Date.now() / 1000);
        const claims = { iss: base, sub: "pairwise-sub-3f9a", aud: CLIENT.id, iat: now, exp: now + (tamper === "expired" ? -10 : 300), auth_time: now, nonce: tamper === "nonce" ? "other" : rec.nonce, groups: ["editors"] };
        const header = { alg: tamper === "alg" ? "RS256" : "ES256", typ: "JWT", kid: "k1" };
        const signing = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
        const key = tamper === "signature" ? other.privateKey : privateKey;
        const sig = crypto.sign("sha256", Buffer.from(signing), { key, dsaEncoding: "ieee-p1363" });
        json({ access_token: "at", token_type: "Bearer", expires_in: 300, id_token: `${signing}.${b64u(sig)}` });
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  return { issuer: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() };
}

/** The demo site on a port of its own, and a minimal browser: it follows redirects by hand and keeps cookies. */
async function setup(opts) {
  const prov = await mockProvider(opts);
  let site, server, origin;
  const rp = new OidcRp({ issuer: prov.issuer, clientId: CLIENT.id, clientSecret: CLIENT.secret, redirectUri: "http://127.0.0.1:0/callback" });
  site = createSite({ rp, schoolName: "Test School" });
  server = await site.listen(0);
  origin = `http://127.0.0.1:${server.address().port}`;
  rp.cfg.redirectUri = `${origin}/callback`;
  const jar = new Map();
  const absorb = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      if (/max-age=0/i.test(c)) jar.delete(nv.slice(0, i));
      else jar.set(nv.slice(0, i), nv.slice(i + 1));
    }
  };
  const get = async (url, init = {}) => {
    const res = await fetch(url, { redirect: "manual", ...init, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(init.headers ?? {}) } });
    absorb(res);
    return res;
  };
  /** Follow redirects like a browser, to the end. */
  const browse = async (url, init) => {
    let res = await get(url, init);
    for (let i = 0; i < 8 && res.status === 302; i++) res = await get(new URL(res.headers.get("location"), url), {});
    return { res, text: await res.text() };
  };
  return { prov, site, origin, jar, get, browse, close: () => (server.close(), prov.close()) };
}

test("the button says \"Sign in with your VTA\" and links to /login", async () => {
  assert.equal(DEFAULT_BUTTON_LABEL, "Sign in with your VTA");
  const t = await setup();
  const { text } = await t.browse(`${t.origin}/`);
  assert.match(text, new RegExp(`<a class="button" href="/login">${DEFAULT_BUTTON_LABEL}</a>`));
  t.close();
});

test("a login round trip ends on a page that shows the ID token's claims, then logout ends the session", async () => {
  const t = await setup();
  const { res, text } = await t.browse(`${t.origin}/login`);
  assert.equal(res.status, 200);
  assert.equal(new URL(res.url).pathname, "/signed-in");
  assert.match(text, /data-claim="sub">pairwise-sub-3f9a</);
  for (const k of ["iss", "sub", "aud", "exp", "iat", "auth_time", "nonce", "groups"]) assert.match(text, new RegExp(`<th scope="row">${k}</th>`), k);
  assert.match(text, /pairwise/);
  assert.ok(t.prov.seen.basicOk && t.prov.seen.pkceOk, "client auth and PKCE were checked by the provider");
  assert.ok(t.jar.has("oidc_sid"), "the session cookie is set");
  assert.equal(t.jar.has("oidc_txn"), false, "the login-in-progress cookie is gone");
  // logout
  const out = await t.get(`${t.origin}/logout`, { method: "POST", headers: { origin: t.origin } });
  assert.equal(out.status, 302);
  assert.equal(t.site.sessions.size, 0);
  const after = await t.browse(`${t.origin}/signed-in`);
  assert.equal(new URL(after.res.url).pathname, "/", "signed out: back to the button");
  t.close();
});

test("logout from another origin is refused and the session stays", async () => {
  const t = await setup();
  await t.browse(`${t.origin}/login`);
  const r = await t.get(`${t.origin}/logout`, { method: "POST", headers: { origin: "http://evil.example" } });
  assert.equal(r.status, 403);
  assert.equal(t.site.sessions.size, 1);
  t.close();
});

test("the session cookie is HttpOnly and SameSite=Lax", async () => {
  const t = await setup();
  let res = await t.get(`${t.origin}/login`);
  res = await t.get(res.headers.get("location"));
  res = await t.get(res.headers.get("location"));
  const sid = res.headers.getSetCookie().find((c) => c.startsWith("oidc_sid="));
  assert.match(sid, /HttpOnly/);
  assert.match(sid, /SameSite=Lax/);
  t.close();
});

test("a callback with the wrong state is refused and nothing is signed in", async () => {
  const t = await setup({ tamper: "state" });
  const { text } = await t.browse(`${t.origin}/login`);
  assert.match(text, /Sign-in did not complete\. Start again\./);
  assert.equal(t.site.sessions.size, 0);
  assert.equal(t.prov.seen.tokenCalls, 0, "the code is not even redeemed");
  t.close();
});

test("a callback with no login started from this browser is refused", async () => {
  const t = await setup();
  const r = await t.browse(`${t.origin}/callback?code=x&state=y`);
  assert.match(r.text, /not started from this browser/);
  t.close();
});

for (const [tamper, code] of [["signature", "bad_signature"], ["nonce", "nonce_mismatch"], ["expired", "expired"], ["alg", "bad_alg"]]) {
  test(`an ID token with a ${tamper} problem is refused (${code})`, async () => {
    const t = await setup({ tamper });
    const { text } = await t.browse(`${t.origin}/login`);
    assert.match(text, /Sign-in did not complete\. Start again\./);
    assert.equal(t.site.sessions.size, 0);
    t.close();
  });
}

test("a person who declines (or is not on the allow list) gets a plain message, not a stack", async () => {
  const t = await setup({ decline: true });
  const { res, text } = await t.browse(`${t.origin}/login`);
  assert.equal(res.status, 400);
  assert.match(text, /You declined this sign-in/);
  assert.equal(t.site.sessions.size, 0);
  t.close();
});

// The provider's real error_description strings (vti-oidc-provider, op/authorize.rs), each its own plain message.
for (const [description, want, startAgain] of [
  ["the person declined this sign-in", /You declined this sign-in/, true],
  ["the sign-in did not complete", /did not finish in time|was not approved in time/, true],
  ["this account is not allowed to sign in", /not on the list for this site/, false],
]) {
  test(`provider says "${description}": its own message, not the old catch-all`, async () => {
    const t = await setup({ decline: { description } });
    const { res, text } = await t.browse(`${t.origin}/login`);
    assert.equal(res.status, 400);
    assert.match(text, want);
    assert.doesNotMatch(text, /wallet declined|identity is not on the list/i);
    assert.match(text, /<a class="button" href="\/">Start again<\/a>/);
    assert.equal(startAgain || !/did not finish/.test(text), true);
    t.close();
  });
}

test("an unknown provider error gets the generic message and its text is never echoed unescaped", async () => {
  const evil = `<script>alert(1)</script>`;
  const t = await setup({ decline: { error: "server_error", description: evil } });
  const { res, text } = await t.browse(`${t.origin}/login`);
  assert.equal(res.status, 400);
  assert.match(text, /Sign-in did not complete\. Start again\./);
  assert.ok(!text.includes(evil) && !text.includes("<script>alert"), "provider text is not in the page");
  t.close();
  const u = await setup({ decline: { description: evil } }); // access_denied with an unknown description
  const r = await u.browse(`${u.origin}/login`);
  assert.match(r.text, /Sign-in did not complete\. Start again\./);
  assert.ok(!r.text.includes("<script>alert"));
  u.close();
});

test("the demo's own error pages are styled, fit a phone and offer Start again", async () => {
  const t = await setup();
  const { text } = await t.browse(`${t.origin}/callback?code=x&state=y`);
  assert.match(text, /<meta name="viewport" content="width=device-width/);
  assert.match(text, /<style>/);
  assert.match(text, /<a class="button" href="\/">Start again<\/a>/);
  const nf = await t.browse(`${t.origin}/nope`);
  assert.match(nf.text, /<style>/);
  assert.match(nf.text, /href="\/">Start again</);
  t.close();
});

test("every page sets a same-origin referrer policy, so Chrome sends the real Origin on the logout post", async () => {
  // Under no-referrer Chrome sends "Origin: null" on a same-origin form POST, and the logout check (which refuses a
  // literal null) answered 403. Same-origin sends the real Origin to this site and nothing to other sites.
  const t = await setup();
  const home = await t.browse(`${t.origin}/`);
  assert.match(home.text, /<meta name="referrer" content="same-origin">/);
  const signed = await t.browse(`${t.origin}/login`);
  assert.match(signed.text, /<meta name="referrer" content="same-origin">/);
  assert.doesNotMatch(signed.text, /no-referrer/);
  for (const o of ["null", "http://evil.example"]) {
    const r = await t.get(`${t.origin}/logout`, { method: "POST", headers: { origin: o } });
    assert.equal(r.status, 403, `Origin ${o} is refused`);
  }
  assert.equal(t.site.sessions.size, 1);
  t.close();
});

test("the copy says your VTA, explains the phone once, and never says your wallet declined", async () => {
  const t = await setup();
  const home = await t.browse(`${t.origin}/`);
  assert.match(home.text, /approve on your phone in your wallet app \(it holds your VTA sign-in\)/);
  const signed = await t.browse(`${t.origin}/login`);
  assert.match(signed.text, /Log out only ends the school session/);
  assert.match(signed.text, /when you approved on your phone/);
  for (const text of [home.text, signed.text]) {
    assert.doesNotMatch(text, /wallet declined|approved in your wallet/i);
    assert.equal(/wallet(?! app)/i.test(text.replace(/<style>[\s\S]*?<\/style>/, "")), false, "no bare 'wallet'");
  }
  t.close();
});

test("a callback is single use: replaying it signs nobody in", async () => {
  const t = await setup();
  let res = await t.get(`${t.origin}/login`);
  res = await t.get(res.headers.get("location")); // provider -> callback URL
  const cb = res.headers.get("location");
  const first = await t.get(cb);
  assert.equal(first.status, 302);
  const saved = new Map(t.jar);
  t.jar.clear();
  t.jar.set("oidc_txn", saved.get("oidc_txn") ?? [...saved.values()][0]);
  const second = await t.get(cb);
  assert.equal(second.status, 400);
  t.close();
});

test("an unreachable provider shows a plain unavailable page", async () => {
  const t = await setup();
  t.prov.close();
  t.site.sessions.clear();
  const rp = new OidcRp({ issuer: "http://127.0.0.1:1", clientId: "a", clientSecret: "b", redirectUri: "http://x/callback" });
  const dead = createSite({ rp });
  const s = await dead.listen(0);
  const res = await fetch(`http://127.0.0.1:${s.address().port}/login`, { redirect: "manual" });
  assert.equal(res.status, 502);
  assert.match(await res.text(), /not available right now/);
  s.close();
  t.close();
});

// ---- polish 2 (real-Chrome re-check, D6) ----

test("a person not on the allow list (provider: did not complete) is told the list may be the reason, with Start again", async () => {
  // The real provider refuses a VTA that is not on the list at `prove`, so the resume answers "the sign-in did not complete".
  const t = await setup({ decline: { description: "the sign-in did not complete" } });
  const { res, text } = await t.browse(`${t.origin}/login`);
  assert.equal(res.status, 400);
  assert.match(text, /not approved in time, or was started again somewhere else/);
  assert.match(text, /or your VTA is not on the list for this site/);
  assert.match(text, /<a class="button" href="\/">Start again<\/a>/);
  t.close();
});

test("the signed-in page and the callback are never cached, and Back after Log out cannot show the old page", async () => {
  const t = await setup();
  let res = await t.get(`${t.origin}/login`);
  res = await t.get(res.headers.get("location")); // provider -> callback URL
  const cb = await t.get(res.headers.get("location"));
  assert.equal(cb.status, 302);
  for (const [name, r] of [["callback", cb], ["signed-in", await t.get(`${t.origin}/signed-in`)]]) {
    assert.match(r.headers.get("cache-control"), /no-store/, `${name}: no-store`);
    assert.equal(r.headers.get("pragma"), "no-cache", `${name}: pragma`);
    assert.match(r.headers.get("vary") ?? "", /cookie/i, `${name}: vary cookie`);
  }
  // Chrome may restore a page from its back/forward cache even under no-store: a restored page reloads itself, and the
  // reload (no session after Log out) goes to the home page.
  const page = await (await t.get(`${t.origin}/signed-in`)).text();
  assert.match(page, /pageshow/);
  assert.match(page, /persisted/);
  assert.match(page, /location\.reload\(\)/);
  t.close();
});

test("Continue after Back, while still signed in, goes to the signed-in page; a stranger still gets the error", async () => {
  const t = await setup();
  let res = await t.get(`${t.origin}/login`);
  res = await t.get(res.headers.get("location"));
  const cb = res.headers.get("location");
  assert.equal((await t.get(cb)).status, 302); // signed in, txn cookie spent
  // The same callback again (Back twice, then Continue): state is unknown now, the session is live.
  const again = await t.get(cb);
  assert.equal(again.status, 302);
  assert.equal(new URL(again.headers.get("location"), t.origin).pathname, "/signed-in");
  assert.equal(t.site.sessions.size, 1, "no second session was made from the stale code");
  // No session: still the error, never a redirect.
  t.jar.clear();
  const stranger = await t.get(cb);
  assert.equal(stranger.status, 400);
  t.close();
});

test("inline code wraps on a phone: the stylesheet breaks long values in every page, not only table cells", async () => {
  const t = await setup();
  const home = await t.browse(`${t.origin}/`);
  const signed = await t.browse(`${t.origin}/login`);
  const nf = await t.browse(`${t.origin}/nope`);
  for (const { text } of [home, signed, nf]) {
    const css = text.match(/<style>([\s\S]*?)<\/style>/)[1];
    assert.match(css, /(^|[};,\n])code\{[^}]*(word-break:break-all|overflow-wrap:anywhere)/, "code wraps");
  }
  t.close();
});
