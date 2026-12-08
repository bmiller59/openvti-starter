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
    writeFileSync(path.join(homes, "visit-leftover", ".hcp-site-visit"), "");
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

test("stop: a second signal exits at once, with the CLI group killed and no visit folder left", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hcp-site-stop2-"));
  const homes = path.join(dir, "visits");
  mkdirSync(homes);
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
      FAKE_HCP_APPROVE_MS: "600000",
      FAKE_HCP_IGNORE_TERM: "1", // the CLI ignores SIGTERM, so a first signal would wait for its grace period
    },
  });
  let out = "";
  site.stdout.on("data", (d) => (out += d));
  const exited = new Promise((r) => site.on("exit", (code, s) => r({ code, signal: s })));
  let extra = [];
  t.after(() => {
    if (alive(site.pid)) site.kill("SIGKILL");
    for (const p of extra) if (alive(p)) process.kill(p, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  await waitFor(() => out.includes("hcp-site: http://"));
  await fetch(`http://127.0.0.1:${port}/start`, { method: "POST", body: "how=one-scan", redirect: "manual" });
  await waitFor(() => existsSync(pids) && readFileSync(pids, "utf8").trim().split("\n").length === 2);
  extra = readFileSync(pids, "utf8").trim().split("\n").map(Number);
  site.kill("SIGTERM");
  await sleep(300);
  assert.ok(alive(site.pid), "the first signal is waiting for the CLI");
  const t0 = Date.now();
  site.kill("SIGTERM");
  const { code } = await exited;
  assert.equal(code, 130);
  assert.ok(Date.now() - t0 < 2000, "the second signal does not wait");
  await waitFor(() => extra.every((p) => !alive(p)), 3000);
  assert.deepEqual(readdirSync(homes), []);
});

test("schools-stop.sh and schools-start.sh: only a site on the right port is stopped; a live pid file blocks a start", async (t) => {
  if (process.platform !== "linux") return t.skip("uses /proc");
  const dir = mkdtempSync(path.join(os.tmpdir(), "hcp-site-scripts-"));
  const kids = [];
  t.after(() => {
    for (const k of kids) if (alive(k.pid)) k.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(path.join(dir, "visits"), { recursive: true });
  mkdirSync(path.join(dir, "hcp-site"));
  for (const f of ["schools-stop.sh", "schools-start.sh"])
    writeFileSync(path.join(dir, f), readFileSync(path.join(here, "..", f)), { mode: 0o755 });
  // A stand-in for a site: a node process with server.mjs on its command line and a port in its environment.
  const decoy = (port) => {
    const k = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)", "server.mjs"], {
      stdio: "ignore",
      env: { ...process.env, HCP_SITE_PORT: port },
    });
    kids.push(k);
    return k;
  };
  const pidfile = path.join(dir, "visits", "roundrock.pid");
  const stop = () => spawnSync("bash", [path.join(dir, "schools-stop.sh")], { encoding: "utf8" });
  const other = spawn("sleep", ["300"], { stdio: "ignore" });
  kids.push(other);
  writeFileSync(pidfile, `${other.pid}\n`);
  let r = stop();
  assert.ok(alive(other.pid), "an unrelated process with a recycled pid is not killed");
  assert.match(r.stderr, /not this example's site/);
  const wrong = decoy("9999");
  writeFileSync(pidfile, `${wrong.pid}\n`);
  stop();
  assert.ok(alive(wrong.pid), "a server.mjs on another port is not killed");
  const mine = decoy("8788");
  const exited = new Promise((r2) => mine.on("exit", r2));
  writeFileSync(pidfile, `${mine.pid}\n`);
  const start = spawnSync("bash", [path.join(dir, "schools-start.sh")], { encoding: "utf8" });
  assert.equal(start.status, 1, "a start is refused while the pid file names a live site");
  assert.match(start.stdout, /already running/);
  // Async: the stand-in is our child, and its exit has to be reaped while the script waits for it.
  const asyncStop = spawn("bash", [path.join(dir, "schools-stop.sh")]);
  let stdout = "";
  asyncStop.stdout.on("data", (d) => (stdout += d));
  await new Promise((r2) => asyncStop.on("close", r2));
  await exited;
  assert.match(stdout, /roundrock stopped/);
  assert.ok(!existsSync(pidfile));
});
