import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseModeFlags } from "../lib/modes.js";
import { npmArgs, usage, USE_CASES, useCase } from "../lib/usecases.js";

const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts as Record<string, string>;

test("every use case has a start and a stop npm command, and every step runs a script that exists", () => {
  for (const u of USE_CASES) {
    assert.equal(scripts[`start:${u.name}`], `tsx scripts/start.ts ${u.name}`);
    assert.equal(scripts[`stop:${u.name}`], `tsx scripts/start.ts ${u.name} down`);
    assert.ok(u.up.length && u.down.length);
    for (const s of [...u.up, ...u.down]) assert.ok(scripts[s.script], `${u.name}: ${s.script}`);
  }
  assert.deepEqual(Object.keys(scripts).filter((k) => k.startsWith("start:")).sort(), USE_CASES.map((u) => `start:${u.name}`).sort());
});

test("only the phone cases open public tunnels, and they come after the local ones", () => {
  assert.deepEqual(USE_CASES.filter((u) => u.tunnels).map((u) => u.name), ["oidc-phone", "hcp-phone"]);
  assert.deepEqual(USE_CASES.slice(-2).map((u) => u.tunnels), [true, true]);
  for (const u of USE_CASES) {
    const tunnel = u.up.some((s) => s.args?.includes("--tunnel") || s.script === "phone:oidc");
    assert.equal(tunnel, u.tunnels, u.name);
  }
});

test("local cases ask for only what they need", () => {
  const flags = (name: string) => parseModeFlags(useCase(name)!.up[0]!.args ?? []);
  assert.deepEqual([flags("vta").mode, flags("vta").vtc], ["local", false]);
  assert.deepEqual([flags("vtc").mode, flags("vtc").vtc], ["local", true]);
  assert.deepEqual([flags("oidc").mode, flags("oidc").vtc], ["local", false]);
  assert.deepEqual([flags("hcp-phone").mode, flags("hcp-phone").vtc], ["tunnel", false]);
  assert.deepEqual(npmArgs(useCase("hcp")!.down[0]!), ["run", "--silent", "demo:hcp", "--", "down"]);
  assert.match(usage(), /start:oidc-phone .*public tunnels/);
});

test("the README's table names every start command", () => {
  const readme = readFileSync("README.md", "utf8");
  const table = readme.slice(readme.indexOf("## What do you want to build?"), readme.indexOf("## Prerequisites"));
  for (const u of USE_CASES) assert.ok(table.includes(`npm run start:${u.name}\``), u.name);
});
