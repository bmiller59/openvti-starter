import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { parse } from "yaml";
import { appDir, caddyfile, didFromLog, parseHcpStep, parseLang, pinnedSpec, pythonOverride, releaseTarball, releaseUrl, releaseWheel, sha256For, sideProject, signInCompose, wheelFor } from "../lib/kit-examples.js";

test("language and step arguments", () => {
  assert.equal(parseLang("python"), "python");
  assert.equal(parseLang("ts"), undefined);
  assert.equal(parseHcpStep(undefined), "connect");
  assert.equal(parseHcpStep("show"), "show");
  assert.equal(parseHcpStep("revoke"), undefined);
  assert.equal(appDir("hcp", "typescript"), "kit-apps/hcp-typescript");
});

test("the lab VTA's DID is read from its saved log, not a key id", () => {
  const log = `${JSON.stringify({ state: { verificationMethod: [{ id: "did:webvh:Qm1:vta.hcplab.test#key-0" }], id: "did:webvh:Qm1:vta.hcplab.test" } })}\n`;
  assert.equal(didFromLog(log), "did:webvh:Qm1:vta.hcplab.test");
  assert.equal(didFromLog("{}"), undefined);
});

test("package versions come from the kit's README", () => {
  const readme = "npm install $K/*.tgz @openvtc/vti-didcomm-js@0.18.0 openid-client@6.9.1";
  assert.equal(pinnedSpec(readme, "@openvtc/vti-didcomm-js"), "@openvtc/vti-didcomm-js@0.18.0");
  assert.equal(pinnedSpec(readme, "openid-client"), "openid-client@6.9.1");
  assert.equal(pinnedSpec("nothing", "openid-client"), undefined);
});

test("the wheel for this machine's architecture, never the other", () => {
  const files = ["vta_kit_connect-0.1.0-py3-none-manylinux_2_28_aarch64.whl", "vta_kit_connect-0.1.0-py3-none-manylinux_2_28_x86_64.whl", "x.txt"];
  assert.match(wheelFor(files, "x64")!, /x86_64/);
  assert.match(wheelFor(files, "arm64")!, /aarch64/);
  assert.equal(wheelFor(files, "ia32"), undefined);
  assert.equal(wheelFor(files.slice(0, 1), "x64"), undefined);
});

test("the release files: the names the kit publishes, and only the listed checksum counts", () => {
  assert.equal(releaseUrl("SHA256SUMS"), "https://github.com/OpenVTC/vta-developer-kit/releases/download/kit-v0.1.0/SHA256SUMS");
  assert.equal(releaseWheel("x64"), "vta_kit_connect-0.1.0-py3-none-manylinux_2_28_x86_64.whl");
  assert.equal(releaseWheel("arm64"), "vta_kit_connect-0.1.0-py3-none-manylinux_2_28_aarch64.whl");
  assert.equal(releaseWheel("ia32"), undefined);
  assert.match(releaseTarball("hcp"), /\/kit-v0\.1\.0\/vta-developer-kit-hcp-0\.1\.0\.tgz$/);
  const sums = "aaa  a.whl\nbbb  example.py\n";
  assert.equal(sha256For(sums, "example.py"), "bbb");
  assert.equal(sha256For(sums, "a"), undefined);
});

test("the compose override names the secret file and mounts your example, with paths that need quoting", () => {
  const o = parse(pythonOverride("/a b/secret", "/a b/example.py"));
  assert.deepEqual(o.services.app.volumes, ["/a b/example.py:/app/example.py:ro"]);
  assert.equal(o.secrets.connect.file, "/a b/secret");
});

test("the sign-in front proxies only the issuer, to the provider beside the VTA", () => {
  assert.match(caddyfile("oidc-lab.test", 18443), /^oidc-lab\.test \{\n\treverse_proxy vta:18443\n\}$/m);
});

test("the sign-in containers: their own project, the app on loopback only, secrets named and never written", () => {
  assert.equal(sideProject("openvti-starter", "oidc"), "openvti-starter-kit-oidc");
  const base = { image: "i", frontImage: "f", network: "s_default", issuerHost: "oidc-lab.test", appPort: 8011, appDir: "/a", workDir: "/w", settings: { OIDC_CLIENT_ID: "app-1" } };
  for (const lang of ["python", "typescript"] as const) {
    const c = JSON.parse(signInCompose({ ...base, lang }));
    assert.deepEqual(c.services.app.ports, ["127.0.0.1:8011:8000"]);
    assert.equal(c.services.app.environment.OIDC_CLIENT_SECRET, null);
    assert.equal(c.services.app.environment.SESSION_SECRET, lang === "python" ? null : undefined);
    assert.ok(c.services.app.volumes.includes("/a:/app:ro"));
    // pip must keep the public CAs: the lab's is set on the app's own command, never on the whole container.
    assert.equal(c.services.app.environment.REQUESTS_CA_BUNDLE, undefined);
    if (lang === "python") assert.match(c.services.app.command[2], /pip install .* && REQUESTS_CA_BUNDLE=\/ca\/root\.crt exec python app\.py$/);
    assert.deepEqual(c.services.front.networks.default.aliases, ["oidc-lab.test"]);
    assert.deepEqual(c.networks.default, { name: "s_default", external: true });
  }
});

test("both commands print their usage for a wrong argument, without touching Docker", () => {
  for (const s of ["kit-oidc", "kit-hcp"]) {
    const r = spawnSync(process.execPath, ["--import", "tsx", `scripts/${s}.ts`, "ruby"], { encoding: "utf8" });
    assert.equal(r.status, 1, s);
    assert.match(r.stderr, /usage: npm run kit:/, s);
  }
});
