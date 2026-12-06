import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { aclLines, phoneAdminEntry, phoneDid } from "../lib/agent-connect.js";

// examples/agent-connect/agent-connect.sh against fake binaries (plugin, claude, npm, docker) in a temporary folder:
// no network, no Docker, no phone. The point is the shutdown: nothing may be left behind on any way out.
const REPO = new URL("../../", import.meta.url).pathname;
const SCRIPT = join(REPO, "examples/agent-connect/agent-connect.sh");
const EX = join(REPO, "examples/agent-connect");
const W = mkdtempSync(join(tmpdir(), "agent-connect-test-"));
after(() => rmSync(W, { recursive: true, force: true }));

const triple = (() => {
  const os = process.platform, arch = process.arch;
  if (os === "linux") return arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  return arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
})();
const realCurl = execFileSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
const sh = (file: string, body: string) => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); };
const sha = (f: string) => execFileSync("sha256sum", [f], { encoding: "utf8" }).split(" ")[0];
const alive = (pid: number) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error("timed out waiting"); await sleep(50); }
}

type World = { dir: string; env: NodeJS.ProcessEnv; run: string; log: string; home: string; pinFile: string; site: string };
function world(name: string, opts: { badSum?: boolean } = {}): World {
  const dir = join(W, name);
  const bin = join(dir, "bin"), site = join(dir, "site"), pkg = join(dir, "pkg"), plugin = join(dir, "plugin"), root = join(dir, "root");
  const log = join(dir, "calls.log"), home = join(dir, "home"), run = join(dir, "run");
  for (const d of [bin, site, pkg, plugin, root, home]) mkdirSync(d, { recursive: true });
  writeFileSync(log, "");
  // the fake plugin binary (inside the release tarball)
  sh(join(pkg, "vta-agent-memory"), `case "$1" in
  --version) echo "vta-agent-memory 0.0.0-fake" ;;
  pair) echo "pairing link: fake"; mkdir -p "$HOME/.config/vta-agent-memory/keys"; echo k > "$HOME/.config/vta-agent-memory/keys/seed"; echo '{}' > "$VTA_AGENT_MEMORY_CONFIG"; echo "pair $*" >> "${join(dir, "args.log")}" ;;
  status) echo paired ;;
esac`);
  const tarball = `vta-agent-memory-${triple}.tar.gz`;
  execFileSync("tar", ["-czf", join(site, tarball), "-C", pkg, "vta-agent-memory"]);
  const sum = opts.badSum ? "0".repeat(64) : sha(join(site, tarball));
  writeFileSync(join(site, "SHA256SUMS"), `${sum}  ${tarball}\n`);
  // the fake plugin source: a git repo with one tag
  const g = (...a: string[]) => execFileSync("git", ["-C", plugin, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
  g("init", "-q"); writeFileSync(join(plugin, "README"), "fake"); g("add", "."); g("commit", "-q", "-m", "x"); g("tag", "v9.9.9-test");
  const commit = g("rev-parse", "HEAD").trim();
  // the fake lab: .env and pins.json under a fake repo root
  writeFileSync(join(root, ".env"), "VTA_URL=https://lab.test\nVTA_DID=did:webvh:Qmfake:lab.test\n");
  writeFileSync(join(root, "pins.json"), JSON.stringify({ vti: { vta: { version: "0.95.0" } } }));
  // fake tools first on PATH
  sh(join(bin, "curl"), `case "$*" in *lab.test*) exit 0 ;; esac\nexec ${realCurl} "$@"`);
  sh(join(bin, "npm"), `echo "npm $*" >> "${log}"`);
  sh(join(bin, "docker"), `echo "docker $*" >> "${log}"\ncase "$*" in *"exec -T vta sh -c"*|*"exec -T vta sh -s"*) cat > /dev/null; [ -f "${dir}/mgmt" ] && cat "${dir}/mgmt"; exit 0 ;; esac\nexit 0`);
  sh(join(bin, "claude"), `echo "claude $*" >> "${log}"
case "$1 $2" in "plugin marketplace"|"plugin install") exit 0 ;; esac
echo "$$" > "${dir}/claude.pid"
sleep 300 &
echo $! > "${dir}/child.pid"
echo "env AGENT_CONNECT_RUN=$AGENT_CONNECT_RUN HOME=$HOME CFG=$CLAUDE_CONFIG_DIR BIN=$VTA_AGENT_MEMORY_BIN STORE=$VTI_SECURE_STORE" >> "${log}"
if [ -f "${dir}/claude-exits" ]; then exit 0; fi
wait`);
  const pinFile = join(dir, "test.pin");
  writeFileSync(pinFile, `PLUGIN_REPO=OpenVTC/vta-agent-memory\nPLUGIN_VERSION=v9.9.9-test\nPLUGIN_COMMIT=${commit}\nSHA256_${triple}=${sha(join(site, tarball))}\n`);
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: dir, AGENT_CONNECT_TEST: "1", AGENT_CONNECT_DIR: run, AC_ROOT: root,
    AC_BASE_URL: `file://${site}`, AC_GIT_URL: plugin, AC_PIN_FILE: pinFile, VTA_VERSION: "", COMPOSE_PROJECT_NAME: "fakelab",
  };
  return { dir, env, run, log, home, pinFile, site };
}
const calls = (w: World) => readFileSync(w.log, "utf8");
const pidOf = (w: World, f: string) => Number(readFileSync(join(w.dir, f), "utf8").trim());
const script = (w: World, args: string[], extra: NodeJS.ProcessEnv = {}) => spawnSync("bash", [SCRIPT, ...args], { env: { ...w.env, ...extra }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
function bg(w: World, args: string[], extra: NodeJS.ProcessEnv = {}): { c: ChildProcess; out: () => string; done: Promise<number | null> } {
  const c = spawn("bash", [SCRIPT, ...args], { env: { ...w.env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  c.stdout!.on("data", (b) => (out += b)); c.stderr!.on("data", (b) => (out += b));
  return { c, out: () => out, done: new Promise((r) => c.on("exit", (code, sig) => r(code ?? (sig ? 128 + (sig === "SIGKILL" ? 9 : 0) : null)))) };
}
const noLeftovers = (w: World) => { assert.equal(existsSync(w.run), false, "run folder removed"); assert.deepEqual(readdirSync(w.home), [], "the real home was never written"); };
const pinned = (w: World, e: NodeJS.ProcessEnv = {}) => ({ PLUGIN_REPO: "OpenVTC/vta-agent-memory", PLUGIN_VERSION: "v9.9.9-test", ...e });

test("start with a pinned release: installs checked, pairs, runs claude, and removes everything when claude exits (child left behind is killed)", async () => {
  const w = world("normal");
  writeFileSync(join(w.dir, "claude-exits"), "");
  const r = script(w, ["start", "--granter-did", "did:key:z6Mkfakegranter"], pinned(w));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /checksum ok \(pinned in plugin\.pin\)/);
  assert.match(calls(w), /claude plugin marketplace add .*\/run\/plugin/);
  assert.match(calls(w), /claude plugin install vta-agent-memory@vta-agent-memory --scope project/);
  assert.match(calls(w), /claude --dangerously-load-development-channels plugin:vta-agent-memory@vta-agent-memory/);
  assert.match(calls(w), /env AGENT_CONNECT_RUN=.*\/run HOME=.*\/run\/home CFG=.*\/run\/claude BIN=.*\/run\/bin\/vta-agent-memory STORE=file/);
  assert.match(readFileSync(join(w.dir, "args.log"), "utf8"), /--vta-did did:webvh:Qmfake:lab\.test --notice-file .*--granter-did did:key:z6Mkfakegranter/);
  assert.equal(alive(pidOf(w, "child.pid")), false, "the orphan the fake claude left is gone");
  assert.doesNotMatch(calls(w), /npm /, "the lab is not touched");
  noLeftovers(w);
});

test("a checksum mismatch stops before anything runs and leaves nothing", () => {
  const w = world("badsum", { badSum: true });
  const r = script(w, ["start"], { PLUGIN_REPO: "x/y", PLUGIN_VERSION: "v9.9.9-test" }); // not the pinned release: sums come from SHA256SUMS
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CHECKSUM MISMATCH/);
  assert.doesNotMatch(calls(w), /claude/);
  noLeftovers(w);
  // the pinned path is also fail closed when the pin file's sum is wrong
  const w2 = world("badpin");
  writeFileSync(w2.pinFile, readFileSync(w2.pinFile, "utf8").replace(/SHA256_(.*)=.*/, "SHA256_$1=" + "1".repeat(64)));
  const r2 = script(w2, ["start"], pinned(w2));
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /CHECKSUM MISMATCH/);
  noLeftovers(w2);
});

test("a tag that points at another commit than the pinned one is refused", () => {
  const w = world("badcommit");
  writeFileSync(w.pinFile, readFileSync(w.pinFile, "utf8").replace(/PLUGIN_COMMIT=.*/, "PLUGIN_COMMIT=" + "a".repeat(40)));
  const r = script(w, ["start"], pinned(w));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not the pinned/);
  noLeftovers(w);
});

test("a non-tunnel (local) lab is refused with the reason", () => {
  const w = world("local");
  writeFileSync(join(w.dir, "root", ".env"), "VTA_URL=http://localhost:8100\nVTA_DID=did:webvh:Qmfake:localhost\n");
  const r = script(w, ["start"], pinned(w));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no mediator/);
  noLeftovers(w);
});

async function startAndWait(w: World, args: string[] = ["start", "--granter-did", "did:key:z6Mkfakegranter"]) {
  const p = bg(w, args, pinned(w));
  await until(() => existsSync(join(w.dir, "child.pid")) && /AGENT_CONNECT_RUN=/.test(calls(w)));
  return p;
}

for (const [sig, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 143]] as const) {
  test(`${sig} while Claude runs: exit ${code}, the whole run is gone`, async () => {
    const w = world(`sig-${sig}`);
    const p = await startAndWait(w);
    const [claude, child] = [pidOf(w, "claude.pid"), pidOf(w, "child.pid")];
    assert.ok(alive(claude) && alive(child));
    p.c.kill(sig);
    const rc = await p.done;
    assert.equal(rc, code);
    assert.equal(alive(claude), false);
    assert.equal(alive(child), false);
    noLeftovers(w);
  });
}

test("stop from another terminal ends the run and removes it; a second stop is a no-op; the lab is untouched", async () => {
  const w = world("stop");
  const p = await startAndWait(w);
  const child = pidOf(w, "child.pid");
  const s = script(w, ["stop"]);
  assert.equal(s.status, 0, s.stderr);
  await p.done;
  assert.equal(alive(child), false);
  noLeftovers(w);
  const again = script(w, ["stop"]);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /nothing to stop/);
  assert.doesNotMatch(calls(w), /npm run down/);
});

test("stop --down takes the lab down through the repo's own command, only when asked", () => {
  const w = world("down");
  assert.equal(script(w, ["stop"]).status, 0);
  assert.doesNotMatch(calls(w), /npm run down/);
  assert.equal(script(w, ["stop", "--down"]).status, 0);
  assert.match(calls(w), /npm run down/);
});

test("--keep leaves the run folder, stop removes it", async () => {
  const w = world("keep");
  writeFileSync(join(w.dir, "claude-exits"), "");
  const r = script(w, ["start", "--keep", "--granter-did", "did:key:z6Mkfakegranter"], pinned(w));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(w.run, "home/.config/vta-agent-memory/keys/seed")), "the keys are still there, by request");
  assert.equal(alive(pidOf(w, "child.pid")), false, "but nothing is running");
  assert.equal(script(w, ["status"]).stdout.includes("exists"), true);
  assert.equal(script(w, ["stop"]).status, 0);
  noLeftovers(w);
});

test("a runner killed with SIGKILL leaves orphans and a folder; status shows them and stop clears them", async () => {
  const w = world("crash");
  const p = await startAndWait(w);
  const child = pidOf(w, "child.pid");
  p.c.kill("SIGKILL");
  await p.done;
  assert.ok(alive(child), "the orphan survives a SIGKILL of the runner");
  const st = script(w, ["status"]);
  assert.match(st.stdout, /stale/);
  assert.match(st.stdout, /sleep 300/);
  assert.equal(script(w, ["stop"]).status, 0);
  await until(() => !alive(child), 5000);
  noLeftovers(w);
});

test("start after a crash cleans the leftovers first", async () => {
  const w = world("crash-restart");
  const p = await startAndWait(w);
  const child = pidOf(w, "child.pid");
  p.c.kill("SIGKILL"); await p.done;
  writeFileSync(join(w.dir, "claude-exits"), "");
  const r = script(w, ["start", "--granter-did", "did:key:z6Mkfakegranter"], pinned(w));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /did not end cleanly/);
  assert.equal(alive(child), false);
  noLeftovers(w);
});

test("a second start while one runs is refused and does not disturb it", async () => {
  const w = world("twice");
  const p = await startAndWait(w);
  const r = script(w, ["start"], pinned(w));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /already going/);
  assert.ok(alive(pidOf(w, "child.pid")));
  p.c.kill("SIGTERM"); await p.done;
  noLeftovers(w);
});

test("a folder that is not ours is never deleted", () => {
  const w = world("notours");
  mkdirSync(w.run, { recursive: true }); writeFileSync(join(w.run, "precious"), "x");
  const s = script(w, ["stop"]);
  assert.equal(s.status, 0);
  assert.match(s.stderr, /not a run folder/);
  assert.ok(existsSync(join(w.run, "precious")));
  const r = script(w, ["start"], pinned(w));
  assert.notEqual(r.status, 0);
  assert.ok(existsSync(join(w.run, "precious")));
});

test("start --up runs the repo's tunnel command first; without it the lab is never started", () => {
  const w = world("up");
  writeFileSync(join(w.dir, "claude-exits"), "");
  const r = script(w, ["start", "--up", "--granter-did", "did:key:z6Mkfakegranter"], pinned(w));
  assert.equal(r.status, 0, r.stderr);
  assert.match(calls(w), /npm run up -- --tunnel/);
});

test("vta-config: below 0.97.0 the line is needed and may be set; from 0.97.0 set is refused and a present line is an error to clear", () => {
  const w = world("vtaconfig");
  const did = "did:peer:2.Ez6LSfakefakefake";
  assert.match(script(w, ["vta-config", "check"]).stdout, /VTA 0\.95\.0: no \[hcp\] management_client line\. Below 0\.97\.0 it is needed/);
  const set = script(w, ["vta-config", "set", did]);
  assert.equal(set.status, 0, set.stderr);
  assert.match(calls(w), /docker compose -p fakelab exec -T vta sh -s -- did:peer:2\.Ez6LSfakefakefake \/var\/lib\/vta\/config\.toml/);
  assert.match(calls(w), /docker compose -p fakelab restart vta/);
  assert.notEqual(script(w, ["vta-config", "set", "not a did; rm -rf /"]).status, 0, "the DID is validated before it reaches a shell");
  // 0.97.0: set refused, present line flagged, clear edits and restarts
  const new097 = { VTA_VERSION: "0.97.0" };
  const refused = script(w, ["vta-config", "set", did], new097);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /must NOT/);
  writeFileSync(join(w.dir, "mgmt"), `management_client = "${did}"\n`);
  const chk = script(w, ["vta-config", "check"], new097);
  assert.notEqual(chk.status, 0);
  assert.match(chk.stdout, /must not be there/);
  const before = calls(w).length;
  assert.equal(script(w, ["vta-config", "clear"], new097).status, 0);
  assert.match(calls(w).slice(before), /restart vta/);
});

test("the plugin version is named in one place only (plugin.pin), and its sums cover every platform the script supports", () => {
  const pin = readFileSync(join(EX, "plugin.pin"), "utf8");
  const version = /^PLUGIN_VERSION=(.+)$/m.exec(pin)![1];
  for (const t of ["aarch64-apple-darwin", "aarch64-unknown-linux-gnu", "x86_64-apple-darwin", "x86_64-unknown-linux-gnu"]) assert.match(pin, new RegExp(`^SHA256_${t}=[0-9a-f]{64}$`, "m"));
  assert.match(pin, /^PLUGIN_COMMIT=[0-9a-f]{40}$/m);
  for (const f of readdirSync(EX)) {
    if (f === "plugin.pin") continue;
    const text = readFileSync(join(EX, f), "utf8");
    assert.equal(text.includes(version), false, `${f} repeats the pinned version ${version}`);
  }
});

test("npm scripts and the README row exist", () => {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).scripts;
  assert.ok(pkg["agent-connect"] && pkg["agent-connect:link"]);
  assert.match(readFileSync(join(REPO, "README.md"), "utf8"), /examples\/agent-connect/);
});

test("link helpers: only Keyring-shaped DIDs pass, the entry is an unrestricted admin, the list is readable", () => {
  assert.equal(phoneDid("did:key:z6Mk" + "a".repeat(40)), "did:key:z6Mk" + "a".repeat(40));
  assert.equal(phoneDid("did:peer:2.Ez6LSabcdefghijk"), "did:peer:2.Ez6LSabcdefghijk");
  assert.equal(phoneDid("did:web:example.com"), undefined);
  assert.equal(phoneDid("did:key:z6Mk"), undefined);
  assert.equal(phoneDid(undefined), undefined);
  const e = phoneAdminEntry("did:key:z6Mkx");
  assert.deepEqual([e.role, e.act.scope, e.keys.scope, e.purposes.scope], ["admin", "all", "all", "any"]);
  assert.deepEqual(aclLines({ entries: [{ role: "admin", subject: "did:key:z6Mkx", label: "l" }] }), ["admin  did:key:z6Mkx  l"]);
  assert.deepEqual(aclLines({ entries: [{ role: "admin", subject: "old", createdAt: "2026-12-06T10:00:00Z" }, { role: "admin", subject: "new", createdAt: "2026-12-06T11:00:00Z" }] }), ["admin  new", "admin  old"]);
  assert.deepEqual(aclLines({}), []);
});

test("a stale pid file (reused pid of an unrelated process) is not 'running' and stop never signals that process", async () => {
  const w = world("stalepid");
  const other = spawn("sleep", ["200"], { stdio: "ignore" });
  mkdirSync(w.run, { recursive: true });
  writeFileSync(join(w.run, ".agent-connect-run"), "");
  writeFileSync(join(w.run, "runner.pid"), String(other.pid));
  const st = script(w, ["status"]);
  assert.match(st.stdout, /stale/);
  assert.equal(script(w, ["stop"]).status, 0);
  assert.equal(alive(other.pid!), true, "the unrelated process was left alone");
  noLeftovers(w);
  // and a start is not refused as "already going"
  mkdirSync(w.run, { recursive: true });
  writeFileSync(join(w.run, ".agent-connect-run"), "");
  writeFileSync(join(w.run, "runner.pid"), String(other.pid));
  writeFileSync(join(w.dir, "claude-exits"), "");
  const r = script(w, ["start", "--granter-did", "did:key:z6Mkfakegranter"], pinned(w));
  assert.equal(r.status, 0, r.stderr);
  other.kill("SIGKILL");
});

test("a relative or '..' AGENT_CONNECT_DIR is refused", () => {
  const w = world("badrun");
  for (const d of ["relative/dir", `${w.dir}/x/../y`]) {
    const r = script(w, ["status"], { AGENT_CONNECT_DIR: d });
    assert.notEqual(r.status, 0, d);
    assert.match(r.stderr, /AGENT_CONNECT_DIR must/);
  }
});

test("the real home is never removed even when the run folder is pointed at it", () => {
  const w = world("realhome");
  writeFileSync(join(w.home, ".agent-connect-run"), "");
  writeFileSync(join(w.home, "keepme"), "x");
  const r = script(w, ["stop"], { AGENT_CONNECT_DIR: w.home });
  assert.equal(existsSync(join(w.home, "keepme")), true);
  assert.match(r.stderr, /not a run folder/);
});

test("the AC_* test hooks are ignored without AGENT_CONNECT_TEST", () => {
  const w = world("nohooks");
  const r = script(w, ["start"], { AGENT_CONNECT_TEST: "" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no lab found/, "the fake AC_ROOT was not used");
  assert.equal(existsSync(w.run), false);
});
