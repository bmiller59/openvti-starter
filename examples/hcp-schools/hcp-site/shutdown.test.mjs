// node --test examples/hcp-schools/hcp-site/shutdown.test.mjs
// Stopping the site (SIGTERM from a service manager, SIGINT from Ctrl-C) exits 0 and leaves nothing running; the kept
// grant stays in the sealed store for the next start. The real server.mjs runs as a child, on the kit's library, with
// no network (nothing is contacted until a visitor types an address). Skips when the kit is not installed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.join(here, "server.mjs");
const kit = await import("@vta-developer-kit/hcp").catch(() => null);
const skip = kit ? false : "the developer kit is not installed (npm install in examples/hcp-schools)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Start the site; resolves with the child once it says it is listening, or fails after `ms`. */
async function start(env, ms = 10000) {
  const port = await freePort();
  const child = spawn(process.execPath, [server], {
    env: { PATH: process.env.PATH, HCP_SITE_PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const exited = new Promise((r) => child.on("exit", (code, sig) => r({ code, sig })));
  const end = Date.now() + ms;
  while (!/listening|http:\/\/127/.test(out)) {
    if (Date.now() > end) {
      child.kill("SIGKILL");
      throw new Error(`site did not start: ${out}`);
    }
    await sleep(25);
  }
  return { child, port, exited, out: () => out };
}

for (const sig of ["SIGTERM", "SIGINT"]) {
  test(`stop: ${sig} exits 0 and the site's key folder stays private`, { skip }, async () => {
    const dir = path.join(mkdtempSync(path.join(os.tmpdir(), "hcp-shutdown-")), "id");
    try {
      const s = await start({ HCP_SITE_IDENTITY: dir });
      const page = await fetch(`http://127.0.0.1:${s.port}/`);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /name="vta"/, "typed address is the way in: one scan is off");
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.ok(existsSync(path.join(dir, "identity.seed")));
      s.child.kill(sig);
      const r = await Promise.race([s.exited, sleep(8000).then(() => "timeout")]);
      assert.deepEqual(r, { code: 0, sig: null }, s.out());
      await assert.rejects(fetch(`http://127.0.0.1:${s.port}/`), "the port is closed");
    } finally {
      rmSync(path.dirname(dir), { recursive: true, force: true });
    }
  });
}

test("start: with no HCP_SITE_IDENTITY the site refuses, naming it", { skip }, async () => {
  const child = spawn(process.execPath, [server], { env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((r) => child.on("exit", r));
  assert.equal(code, 2);
  assert.match(err, /HCP_SITE_IDENTITY/);
});
