import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appPortArg, browserArgs, codeShown, findBrowser, signInRequest, spkiPin } from "../lib/demo-browser.js";

test("the throwaway browser maps only the two demo names to loopback and trusts one certificate by its key", () => {
  const a = browserArgs({ profile: "/x/p", issuerHost: "oidc-lab.test", appHost: "app-1.oidc-lab.test", frontPort: 19443, pin: "PIN=", url: "https://app-1.oidc-lab.test/" });
  assert.ok(a.includes("--user-data-dir=/x/p"));
  assert.ok(a.includes("--host-resolver-rules=MAP oidc-lab.test 127.0.0.1:19443, MAP app-1.oidc-lab.test 127.0.0.1:19443"));
  assert.ok(a.includes("--ignore-certificate-errors-spki-list=PIN="));
  assert.ok(!a.includes("--ignore-certificate-errors"), "never trusts every certificate");
});

test("the certificate pin is the base64 SHA-256 of its public key", () => {
  const d = mkdtempSync(join(tmpdir(), "pin-"));
  const sh = (c: string) => spawnSync("sh", ["-c", c], { cwd: d, encoding: "utf8" }).stdout.trim();
  sh("openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=x -keyout k.pem -out c.pem 2>/dev/null");
  const want = sh("openssl x509 -in c.pem -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | openssl base64");
  assert.equal(spkiPin(readFileSync(join(d, "c.pem"), "utf8")), want);
  rmSync(d, { recursive: true, force: true });
});

test("the stand-in wallet learns of a sign-in only from an auth/oob/request and its answer", () => {
  const sent = JSON.stringify({ type: "https://trusttasks.org/spec/auth/oob/request/0.2", issuer: "did:key:zKb" });
  assert.deepEqual(signInRequest(sent, JSON.stringify({ payload: { requestId: "abc" } })), { requestId: "abc", sessionKey: "did:key:zKb" });
  assert.equal(signInRequest(sent, JSON.stringify({ payload: { code: "x" } })), undefined);
  assert.equal(signInRequest(sent.replace("oob/request", "oob/redeem"), JSON.stringify({ payload: { requestId: "abc" } })), undefined);
  assert.equal(signInRequest("not json", "{}"), undefined);
});

test("the browser: BROWSER_BIN wins, then PATH, then none", () => {
  assert.equal(findBrowser({ BROWSER_BIN: "/opt/b" }), "/opt/b");
  assert.equal(findBrowser({ PATH: "/a:/b" }, "/h", (f) => f === "/b/chromium"), "/b/chromium");
  assert.equal(findBrowser({ PATH: "/a" }, "/h", () => false), undefined);
});

test("the stand-in claims only once the page has its code image (a claimed request serves none)", () => {
  assert.equal(codeShown("GET", "/signin/qr/VHKa0QuHSYdM__ZdqmOaww", 200), "VHKa0QuHSYdM__ZdqmOaww");
  assert.equal(codeShown("GET", "/signin/qr/VHKa0QuHSYdM__ZdqmOaww", 404), undefined);
  assert.equal(codeShown("POST", "/signin/qr/x", 200), undefined);
  assert.equal(codeShown("GET", "/signin/signin.js", 200), undefined);
});

test("--app-port names the port of your own app, and nothing else", () => {
  assert.equal(appPortArg(["node", "x"]), undefined);
  assert.equal(appPortArg(["--as=bob", "--app-port=8011"]), 8011);
  assert.throws(() => appPortArg(["--app-port=http://x"]), /not a port/);
  assert.throws(() => appPortArg(["--app-port=0"]), /not a port/);
});
