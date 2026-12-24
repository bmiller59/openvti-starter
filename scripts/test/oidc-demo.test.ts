import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pins } from "../pins.js";

const read = (f: string) => readFileSync(f, "utf8");

test("the OIDC provider pin is a full commit, a version and the image name compose defaults to", () => {
  const o = pins().vti.oidcProvider;
  assert.ok(o, "pins.json vti.oidcProvider");
  assert.match(o.ref, /^[0-9a-f]{40}$/);
  assert.match(o.version, /^\d+\.\d+\.\d+$/);
  assert.match(read("docker-compose.oidc.yml"), new RegExp(`\\$\\{OIDC_PROVIDER_IMAGE:-${o.image}:local\\}`));
});

test("the provider is opt-in: the default compose file and the default image builds never mention it", () => {
  assert.doesNotMatch(read("docker-compose.yml"), /oidc/i);
  const build = read("scripts/images-build.ts");
  assert.match(build, /which === "oidc-provider"/);
  assert.doesNotMatch(build, /plan = which === "all" \? \["vta", "vtc"(, "oidc)/);
});

test("the override puts the provider in the vta's network namespace behind the `oidc` profile and publishes its port on loopback", () => {
  const y = read("docker-compose.oidc.yml");
  assert.match(y, /profiles: \["oidc"\]/);
  assert.match(y, /network_mode: "service:vta"/);
  assert.match(y, /"127\.0\.0\.1:\$\{OIDC_PORT:-18443\}:\$\{OIDC_PORT:-18443\}"/);
  assert.match(y, /tmpfs:/);
});

test("the provider's entrypoint is valid sh and keeps its secrets out of the provider.toml it echoes", () => {
  assert.equal(spawnSync("sh", ["-n", "oidc-provider-entrypoint.sh"]).status, 0);
  const e = read("oidc-provider-entrypoint.sh");
  assert.match(e, /allow_plaintext = true/);
  assert.match(e, /client_secret_sha256/);
});

test("the vendored VTI lab names the commit the provider is pinned to", () => {
  const readme = read("examples/oidc-sign-in/lab/vti-lab/README.md");
  assert.ok(readme.includes(pins().vti.oidcProvider!.ref), "vti-lab/README.md must name vti.oidcProvider.ref; re-copy the lab files when the pin moves");
});

test("the pinned VTA serves provision/integration 0.5 or newer (the provider's setup dispatches 0.5)", () => {
  const [maj, min] = pins().vti.vta.version.split(".").map(Number);
  assert.ok(maj > 0 || min >= 111, "vta-service 0.111.0 is the first pin known to serve 0.5 in this kit");
});
