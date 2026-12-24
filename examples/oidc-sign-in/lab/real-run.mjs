// The demo site against a RUNNING real `vti-oidc-provider serve`, with the VTI lab's stand-in wallet and browser.
//   node real-run.mjs <lab-env.json>   (VTI_OIDC_LAB overrides the vendored lab/vti-lab/lab/node)
// <lab-env.json> is what the VTI lab's `lab.sh up` writes. The provider's issuer is https://<name>, served here as plain
// http on a loopback port, so the site's calls to the provider go through the lab's transport (Host header set).
// Real: the provider (HTTP, config, allow list, keys), this site's OIDC code, the page script. Stand-in: the wallet (a
// scripted did:key persona) and the browser (cookie jar, no TLS, no phone). Nothing here proves a real wallet or browser.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createSite } from "../site.mjs";
import { OidcRp } from "../oidc-rp.mjs";

const labDir = process.env.VTI_OIDC_LAB ?? path.join(path.dirname(new URL(import.meta.url).pathname), "vti-lab", "lab", "node");
if (!process.argv[2]) {
  console.error("usage: node real-run.mjs <lab-env.json>");
  process.exit(2);
}
const lab = (f) => import(pathToFileURL(path.join(labDir, f)));
const { Jar, request } = await lab("http.mjs");
const { persona, walletRun, browserSignIn, resumePost } = await lab("oob.mjs");
const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const client = cfg.clients["app-1"];
const issuer = `https://${cfg.issuerHost}`;
const target = { port: cfg.port, host: cfg.issuerHost, issuer };
const env = { target, issuer, serviceDid: cfg.serviceDid };

// The site's own calls to the provider: https://<issuer host>/path -> plain http on the loopback port, Host kept.
const transport = async (url, { method = "GET", headers = {}, body } = {}) => {
  const u = new URL(url);
  const r = await request(target, method, u.pathname + u.search, { headers, body });
  return { status: r.status, headers: r.headers, text: r.text };
};
const rp = new OidcRp({ issuer, clientId: "app-1", clientSecret: client.secret, redirectUri: client.redirectUri, transport });
await rp.discover();
const site = createSite({ rp, schoolName: "Round Rock Academy" });
const srv = await site.listen(0);
const base = `http://127.0.0.1:${srv.address().port}`;

// A browser's cookies for the site (the provider's are in `jar`).
const siteJar = new Map();
const siteGet = async (p, init = {}) => {
  const res = await fetch(new URL(p, base), { redirect: "manual", ...init, headers: { cookie: [...siteJar].map(([k, v]) => `${k}=${v}`).join("; "), ...(init.headers ?? {}) } });
  for (const c of res.headers.getSetCookie()) {
    const [nv] = c.split(";");
    const i = nv.indexOf("=");
    if (/max-age=0/i.test(c)) siteJar.delete(nv.slice(0, i));
    else siteJar.set(nv.slice(0, i), nv.slice(i + 1));
  }
  return res;
};

const ALICE = persona("alice (listed)", 21);
const DEVICE = persona("phone key", 40);
const out = { steps: [] };
const step = (name, observed) => (out.steps.push({ name, observed }), console.log(`ok   ${name}: ${observed}`));
try {
  // 1. the button's link: /login sends the browser to the provider's /authorize
  const home = await (await siteGet("/")).text();
  assert.match(home, /class="button" href="\/login"/);
  step("home page has the sign-in button", (/class="button"[^>]*>([^<]*)</.exec(home) ?? [])[1]);
  const login = await siteGet("/login");
  assert.equal(login.status, 302);
  const authz = new URL(login.headers.get("location"));
  assert.equal(authz.origin, issuer);
  step("/login redirects to the provider's /authorize", `${authz.pathname}, code_challenge_method=${authz.searchParams.get("code_challenge_method")}`);

  // 2. the provider's page, the stand-in wallet approves, then "Continue"
  const jar = new Jar();
  const bs = await browserSignIn(env, jar, authz.search.slice(1), (w) =>
    walletRun(env, { ...w, approver: ALICE, device: DEVICE, notAfter: Math.floor(Date.now() / 1000) + 3600 }),
  );
  assert.equal(bs.stage, "resume", `browser stage ${bs.stage}; wallet ${JSON.stringify(bs.wallet?.steps)}`);
  step("provider page + stand-in wallet", bs.wallet.steps.map((s) => `${s.stage}:${s.status}`).join(" "));
  let back = bs.resume.location;
  if (!back) {
    const cont = await resumePost(env, jar, "continue");
    back = cont.location;
  }
  assert.ok(back && back.searchParams.get("code"), `no code in the redirect: ${back}`);
  assert.equal(`${back.origin}${back.pathname}`, client.redirectUri);
  step("provider redirects back to the registered redirect_uri", `${back.origin}${back.pathname}?code=...&state=...`);

  // 3. the browser delivers the callback to the site (the registered https host is not reachable here, so by path)
  const cb = await siteGet(back.pathname + back.search);
  assert.equal(cb.status, 302, `callback ${cb.status}: ${(await cb.text()).slice(0, 300)}`);
  const signed = await (await siteGet("/signed-in")).text();
  const sub = /data-claim="sub">([^<]+)</.exec(signed)?.[1];
  assert.ok(sub && sub !== ALICE.did, "a pairwise sub, not the DID");
  for (const k of ["iss", "sub", "aud", "exp", "iat", "nonce"]) assert.match(signed, new RegExp(`<th scope="row">${k}</th>`), k);
  assert.ok(!signed.includes(ALICE.did) && !signed.includes(ALICE.did.slice("did:key:".length)), "the person's DID is not on the page");
  const claims = [...signed.matchAll(/<th scope="row">([^<]+)<\/th>/g)].map((m) => m[1]);
  step("signed-in page shows the ID token's claims", `claims ${claims.join(",")}; sub ${sub}`);
  out.sub = sub;
  out.claims = claims;

  // 4. logout
  const lo = await siteGet("/logout", { method: "POST", headers: { origin: base } });
  assert.equal(lo.status, 302);
  const after = await siteGet("/signed-in");
  assert.equal(after.status, 302);
  step("logout ends the site's session", `/signed-in now ${after.status} to ${after.headers.get("location")}`);
  out.pass = true;
} catch (e) {
  out.pass = false;
  out.error = String(e.stack ?? e);
  console.error("FAIL", out.error);
} finally {
  srv.close();
}
fs.writeFileSync(path.join(path.dirname(process.argv[2]), "oidc-demo-results.json"), JSON.stringify(out, null, 1));
console.log(out.pass ? "PASS" : "FAIL");
process.exit(out.pass ? 0 : 1);
