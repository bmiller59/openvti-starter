// node --test examples/hcp-schools/hcp-site/shutdown.test.mjs
// Stopping the site (SIGTERM from docker stop, SIGINT from Ctrl-C) leaves no CLI process and no visit folder behind;
// and install-plugin.sh's sha256 check. The real server.mjs runs as a child, with the fake CLI as its plugin.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fake = path.join(here, "testing", "fake-cli.mjs");
const server = path.join(here, "server.mjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(ok, ms = 8000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(25);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

for (const sig of ["SIGTERM", "SIGINT"]) {
  test(`stop: ${sig} stops the CLI and its children, removes the visit folders and exits 0`, async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hcp-site-stop-"));
    const homes = path.join(dir, "visits");
    mkdirSync(path.join(homes, "visit-leftover", ".config"), { recursive: true }); // from a crash
    writeFileSync(path.join(homes, "visit-leftover", ".config", "key"), "x");
    const pids = path.join(dir, "pids");
    const port = await freePort();
    const site = spawn(process.execPath, [server], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        HCP_SITE_PLUGIN: fake,
        HCP_SITE_HOME: homes,
        HCP_SITE_PORT: String(port),
        HCP_SITE_MEDIATOR_DID: "did:example:test-mediator",
        FAKE_HCP_GRANDCHILD: pids,
        FAKE_HCP_APPROVE_MS: "600000", // the visit is still under way when the site is stopped
      },
    });
    let out = "";
    site.stdout.on("data", (d) => (out += d));
    site.stderr.on("data", (d) => (out += d));
    const exited = new Promise((r) => site.on("exit", (code, s) => r({ code, signal: s })));
    let extra = [];
    t.after(() => {
      if (alive(site.pid)) site.kill("SIGKILL");
      for (const p of extra) if (alive(p)) process.kill(p, "SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    });
    await waitFor(() => out.includes("hcp-site: http://"));
    assert.deepEqual(readdirSync(homes), [], "the leftover folder from an earlier crash is swept at start");

    const res = await fetch(`http://127.0.0.1:${port}/start`, { method: "POST", body: "how=one-scan", redirect: "manual" });
    assert.equal(res.status, 303);
    await waitFor(() => existsSync(pids) && readFileSync(pids, "utf8").trim().split("\n").length === 2);
    extra = readFileSync(pids, "utf8").trim().split("\n").map(Number); // grandchild, CLI
    assert.ok(extra.every(alive), "the CLI and its child run during the visit");
    assert.equal(readdirSync(homes).length, 1, "the visit has a home folder");

    site.kill(sig);
    const { code, signal } = await exited;
    assert.deepEqual({ code, signal }, { code: 0, signal: null }, out);
    assert.ok(extra.every((p) => !alive(p)), "no CLI or child process is left");
    assert.deepEqual(readdirSync(homes), [], "no visit folder is left");
  });
}

test("install-plugin.sh: installs when the pinned sha256 matches, refuses and installs nothing when it does not", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hcp-site-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rel = path.join(dir, "release");
  const bin = path.join(dir, "bin");
  mkdirSync(rel);
  mkdirSync(bin);
  const src = path.join(dir, "src");
  mkdirSync(src);
  writeFileSync(path.join(src, "vta-agent-memory"), "#!/bin/sh\necho 0.0.0\n", { mode: 0o755 });
  const target = "x86_64-unknown-linux-gnu";
  const asset = `vta-agent-memory-${target}.tar.gz`;
  assert.equal(spawnSync("tar", ["-czf", path.join(rel, asset), "-C", src, "vta-agent-memory"]).status, 0);
  const sum = createHash("sha256").update(readFileSync(path.join(rel, asset))).digest("hex");
  const pin = (hash) =>
    writeFileSync(
      path.join(dir, "plugin.pin"),
      `PLUGIN_REPO=example/repo\nPLUGIN_VERSION=v1.2.3\nSHA256_${target}=${hash}\n`,
    );
  const run = (extraEnv = {}) =>
    spawnSync("sh", [path.join(here, "..", "install-plugin.sh"), target], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, PIN_FILE: path.join(dir, "plugin.pin"), INSTALL_DIR: bin, PLUGIN_BASE_URL: `file://${rel}`, ...extraEnv },
    });
  pin("0".repeat(64));
  const bad = run();
  assert.notEqual(bad.status, 0, "a wrong sum fails");
  assert.ok(!existsSync(path.join(bin, "vta-agent-memory")), "and installs nothing");
  pin(sum);
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(existsSync(path.join(bin, "vta-agent-memory")));
  rmSync(path.join(bin, "vta-agent-memory"));
  const other = run({ PLUGIN_VERSION: "v9.9.9" }); // not the pinned release: needs that release's own SHA256SUMS
  assert.notEqual(other.status, 0);
  writeFileSync(path.join(rel, "SHA256SUMS"), `${sum}  ${asset}\n`);
  assert.equal(run({ PLUGIN_VERSION: "v9.9.9" }).status, 0, "another release is checked against its own SHA256SUMS");
});

test("plugin.pin: names a release and a sha256 for both Linux targets", () => {
  const pin = readFileSync(path.join(here, "..", "plugin.pin"), "utf8");
  for (const k of ["PLUGIN_REPO", "PLUGIN_VERSION"]) assert.match(pin, new RegExp(`^${k}=\\S+$`, "m"));
  for (const t of ["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"])
    assert.match(pin, new RegExp(`^SHA256_${t}=[0-9a-f]{64}$`, "m"));
});
