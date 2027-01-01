import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { APPS, appEnv, appHost, clientToml, newSecret, redirectUri, secretDigest } from "../lib/third-party-apps.js";

const compose = readFileSync("examples/third-party-apps/compose.yml", "utf8");
const caddy = readFileSync("examples/third-party-apps/Caddyfile", "utf8");

test("a client table holds the digest of the secret, never the secret", () => {
  for (const app of APPS) {
    const secret = newSecret();
    const toml = clientToml(app, secret);
    assert.ok(!toml.includes(secret));
    assert.ok(toml.includes(`client_secret_sha256 = "${createHash("sha256").update(secret).digest("hex")}"`));
    assert.ok(toml.includes(`redirect_uris = ["${redirectUri(app)}"]`));
  }
  assert.equal(secretDigest("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("only Gitea has PKCE turned off, and every app gets a synthetic address off its own domain", () => {
  for (const app of APPS) {
    const toml = clientToml(app, "s");
    assert.equal(toml.includes("require_pkce = false"), app.id === "gitea");
    assert.ok(toml.includes('synthetic_email_domain = "vta.invalid"'));
  }
});

test("secrets are long enough and an app's env file names the variable its container reads", () => {
  assert.ok(newSecret().length >= 32);
  for (const app of APPS) assert.ok(appEnv(app, "the-secret").startsWith(`${app.secretVar}=the-secret\n`));
  assert.match(appEnv(APPS[0], "s"), /^OAUTH2_PROXY_COOKIE_SECRET=.{32}$/m);
});

test("each app has a name on the front, a route to it, and a service whose redirect matches its registration", () => {
  for (const app of APPS) {
    assert.ok(compose.includes(appHost(app)), `${app.id}: no network alias`);
    assert.ok(caddy.includes(`https://${appHost(app)} {`), `${app.id}: no route`);
    assert.ok(compose.includes(`  ${app.id}:\n`), `${app.id}: no service`);
  }
  assert.ok(compose.includes(`OAUTH2_PROXY_REDIRECT_URL: ${redirectUri(APPS[0])}`));
});

test("every image is pinned by tag and digest", () => {
  const images = [...compose.matchAll(/^ {4}image: (\S+)$/gm)].map((m) => m[1]);
  assert.equal(images.length, 4);
  for (const i of images) assert.match(i, /:[\w.-]+@sha256:[0-9a-f]{64}$/);
});
