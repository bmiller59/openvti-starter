import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { allowEntry, allowedDid, appEnv, DID_HOST_ID, listedDids, phoneEnv } from "../lib/phone.js";
import { existingVolumes, profileArgs } from "../lib/tunnel.js";
import { imageSpecs, kindArg, kindFromArg, IMAGE_KINDS, OPTIN_KINDS } from "../lib/images.js";
import { pins } from "../pins.js";

const read = (f: string) => readFileSync(f, "utf8");

test("the DID host pin is a full commit and a version; its image is opt-in and compose defaults to it", () => {
  const d = pins().messaging.didHost!;
  assert.match(d.ref, /^[0-9a-f]{40}$/);
  assert.match(d.version, /^\d+\.\d+\.\d+$/);
  assert.ok(OPTIN_KINDS.includes("didHost") && !IMAGE_KINDS.includes("didHost"));
  assert.equal(kindFromArg("did-host"), "didHost");
  assert.equal(kindArg("didHost"), "did-host");
  assert.equal(imageSpecs(pins()).didHost.buildCmd, "npm run images:build did-host");
  assert.match(read("docker-compose.yml"), new RegExp(`\\$\\{DID_HOST_IMAGE:-${d.image}:local\\}`));
  assert.ok(read("docker/did-host.Dockerfile").includes("DID_HOST_REF"));
});

test("the DID host is behind its own profile, on loopback, with a volume that tunnel teardown and reset see", () => {
  const c = parse(read("docker-compose.yml"));
  assert.deepEqual(c.services["did-host"].profiles, ["didhost"]);
  assert.match(c.services["did-host"].ports[0], /^127\.0\.0\.1:/);
  assert.ok("did-host-data" in c.volumes);
  assert.ok(profileArgs("tunnel", false).includes("didhost"));
  assert.ok(!profileArgs("local", true).includes("didhost"));
  assert.deepEqual(existingVolumes(["p_did-host-data"], "p"), ["did-host-data"]);
});

test("DID host entrypoint: self-managed setup, then the VTA alone is admitted, before serving", () => {
  assert.equal(spawnSync("sh", ["-n", "did-host-entrypoint.sh"]).status, 0);
  const dir = mkdtempSync(join(tmpdir(), "didhost-"));
  try {
    const stub = join(dir, "did-hosting-daemon");
    writeFileSync(stub, `#!/bin/sh\necho "$@" >> "${dir}/calls"\n`);
    chmodSync(stub, 0o755);
    const run = (host: string) => spawnSync("sh", ["did-host-entrypoint.sh"], {
      encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, DID_HOST_DIR: dir, DID_HOST_PUBLIC_HOST: host, DID_HOST_ADMIN_DID: "did:webvh:abc:vta.example" },
    });
    assert.equal(run("dids.example").status, 0);
    const calls = read(join(dir, "calls")).trim().split("\n");
    assert.match(calls[0]!, /^setup --from /);
    assert.match(calls[1]!, /^add-acl .*--did did:webvh:abc:vta\.example --role owner/);
    assert.match(calls[2]!, /^--config /);
    assert.equal(calls.length, 3);
    const recipe = read(join(dir, "recipe.toml"));
    assert.match(recipe, /vta_mode = "self-managed"/);
    assert.match(recipe, /public_url = "https:\/\/dids\.example"/);
    // A later boot only serves; another host is refused.
    assert.equal(run("dids.example").status, 0);
    assert.equal(read(join(dir, "calls")).trim().split("\n").length, 4);
    const other = run("elsewhere.example");
    assert.equal(other.status, 1);
    assert.match(other.stderr, /npm run down/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("provider entrypoint: webvh_server is a top-level key and the public redirect URI is registered", () => {
  const dir = mkdtempSync(join(tmpdir(), "oidc-phone-"));
  try {
    const stub = (name: string, body: string) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
    stub("vti-oidc-provider", [
      'case "$*" in',
      "  *--setup-key-out*) exit 0;;",
      `  "setup --from"*) cp "$3" "${dir}/setup.toml"; echo 'trusted_proxies = []' > "${dir}/provider.toml"; exit 0;;`,
      `  "clients new-secret"*) echo 'client_secret = s3cret'; echo 'client_secret_sha256 = "${"a".repeat(64)}"';;`,
      "  *) exit 0;;",
      "esac",
    ].join("\n"));
    stub("wget", `echo '{"id":"did:webvh:abc:vta.example"}' > "$2"`);
    const r = spawnSync("sh", ["oidc-provider-entrypoint.sh"], {
      encoding: "utf8", timeout: 20_000,
      env: { PATH: `${dir}:${process.env.PATH}`, OIDC_DIR: dir, OIDC_ISSUER_HOST: "issuer.example", OIDC_WEBVH_SERVER: DID_HOST_ID, OIDC_REDIRECT_URI: "https://app.example/callback" },
    });
    assert.equal(r.status, 0, r.stderr);
    const setup = read(join(dir, "setup.toml"));
    assert.ok(setup.indexOf(`webvh_server   = "${DID_HOST_ID}"`) >= 0 && setup.indexOf("webvh_server") < setup.indexOf("["));
    assert.match(read(join(dir, "provider.toml")), /redirect_uris = \["https:\/\/app\.example\/callback"\]/);
    assert.doesNotMatch(read(join(dir, "allow.toml")), /did/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("on a public name nobody is allowed by default, and only a well-formed DID can be added", () => {
  assert.equal(phoneEnv({ didHost: "d", oidcHost: "o", appHost: "a", vtaDid: "did:webvh:x" }).OIDC_PUBLIC, "1");
  assert.match(read("scripts/oidc-up.ts"), /OIDC_PUBLIC === "1" \? "" : aliceDid/);
  const did = "did:webvh:QmXyZ123:dids.example.trycloudflare.com:abc-def";
  assert.equal(allowedDid(` ${did} `), did);
  for (const bad of [undefined, "", "list", 'did:webvh:a"\n[[allow]]', "did:web:x y.example.com", "https://x"]) assert.equal(allowedDid(bad), undefined, String(bad));
  assert.deepEqual(listedDids(`${allowEntry(did)}${allowEntry("did:key:z6Mkabcdefghij")}`), [did, "did:key:z6Mkabcdefghij"]);
});

test("the demo page behind its tunnel: https redirect, secure cookies, only its own host", () => {
  const e = appEnv({ issuerHost: "o.example", clientId: "app-1", secret: "s", redirectUri: "https://a.example/callback", port: 8790 });
  assert.equal(e.OIDC_ISSUER, "https://o.example");
  assert.equal(e.OIDC_SECURE_COOKIES, "1");
  assert.equal(e.OIDC_ALLOWED_HOSTS, "a.example");
});
