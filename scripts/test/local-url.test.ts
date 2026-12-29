import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { localUrl } from "../env.js";
import { mediatorPort, mediatorPortCheck, stackPorts } from "../lib/doctor.js";

test("the local addresses follow VTA_PORT and VTC_PORT", () => {
  const get = (v: Record<string, string>) => (n: string) => v[n];
  assert.equal(localUrl("VTA_PORT", get({})), "http://localhost:8100");
  assert.equal(localUrl("VTC_PORT", get({})), "http://localhost:8200");
  assert.equal(localUrl("VTA_PORT", get({ VTA_PORT: "28100" })), "http://localhost:28100");
  assert.deepEqual(stackPorts(get({ VTA_PORT: "28100" })).map((p) => p.port), [28100, 8200]);
  assert.equal(mediatorPort(get({ MEDIATOR_PORT: "27037" })), 27037);
  assert.match(mediatorPortCheck(true, 27037).fix!, /lsof -i :27037.*MEDIATOR_PORT/);
});

test("every script sees the port, from the environment or .env", () => {
  const dir = mkdtempSync(join(tmpdir(), "local-url-"));
  try {
    const file = join(dir, "env");
    writeFileSync(file, "VTA_PORT=28101\n");
    const print = (extra: Record<string, string>) => {
      const e: NodeJS.ProcessEnv = { ...process.env, ENV_FILE: file, ...extra };
      if (!extra.VTA_PORT) delete e.VTA_PORT;
      return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", 'const m = await import("./scripts/env.ts"); console.log(m.LOCAL_VTA_URL)'], { encoding: "utf8", env: e }).stdout.trim();
    };
    assert.equal(print({}), "http://localhost:28101");
    assert.equal(print({ VTA_PORT: "28102" }), "http://localhost:28102");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
