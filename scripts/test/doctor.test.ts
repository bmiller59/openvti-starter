import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  blocking, cloudflaredCheck, viteOriginCheck, devPortCheck, dockerCheck, formatChecks, imageChecks, imagesNeeded, mediatorPortCheck, memoryCheck, nodeCheck,
  mediatorPort, stackPort, stackPortCheck, STACK_PORTS, summary, vtiCheckout,
} from "../lib/doctor.js";
import { imageSpecs, imageStatus, type Docker, type ImageKind } from "../lib/images.js";
import { pins } from "../pins.js";

test("node: old versions fail with a fix, new ones pass", () => {
  assert.equal(nodeCheck("v22.3.0").level, "ok");
  const c = nodeCheck("v18.19.0");
  assert.equal(c.level, "fail");
  assert.match(c.fix!, /Node 20/);
});

test("docker: each missing piece has its own message", () => {
  assert.match(dockerCheck({ cli: false, daemon: false, compose: false }).detail, /not found/);
  assert.match(dockerCheck({ cli: true, daemon: false, compose: false }).detail, /daemon/);
  assert.match(dockerCheck({ cli: true, daemon: true, compose: false }).detail, /\(v2\) is missing/);
  assert.equal(dockerCheck({ cli: true, daemon: true, compose: true }).level, "ok");
});

test("memory warns, never blocks", () => {
  assert.equal(memoryCheck(2 * 1024 * 1024, 4, "an image build").level, "warn");
  assert.equal(memoryCheck(16 * 1024 * 1024, 4, "x").level, "ok");
  assert.equal(memoryCheck(undefined, 4, "x").level, "ok");
});

test("a busy stack port fails with the env override and a free port, unless this stack holds it", () => {
  const busy = { port: 8100, what: "VTA", env: "VTA_PORT", busy: true, ownStack: false };
  const c = stackPortCheck(busy, 8101);
  assert.equal(c.level, "fail");
  assert.match(c.fix!, /VTA_PORT=8101 npm run up/);
  assert.match(c.fix!, /lsof -i :8100/);
  assert.equal(stackPortCheck({ ...busy, ownStack: true }, 8101).level, "ok");
  assert.equal(stackPortCheck({ ...busy, busy: false }, undefined).level, "ok");
});

test("a busy template port only warns and suggests an allowed origin", () => {
  const c = devPortCheck({ port: 5173, what: "Vite", busy: true, ownStack: false }, 3000);
  assert.equal(c.level, "warn");
  assert.match(c.fix!, /--port 3000/);
  assert.doesNotMatch(c.fix!, /CORS change/);
  assert.match(c.fix!, /proxy the VTA through Vite, so any port works/);
  assert.doesNotMatch(devPortCheck({ port: 5173, what: "x", busy: true, ownStack: false }, 8200).fix!, /CORS change/, "the proxy removed the port rule");
  assert.doesNotMatch(devPortCheck({ port: 4000, what: "inbox", busy: true, ownStack: false, server: true }, 4001).fix!, /proxy/, "a server has no Vite proxy");
});

test("mediator port and cloudflared", () => {
  assert.equal(mediatorPortCheck(true).level, "fail");
  assert.equal(mediatorPortCheck(false).level, "ok");
  const moved = mediatorPortCheck(true, 7047, 7048);
  assert.equal(moved.name, "Port 7047 (mediator)");
  assert.match(moved.fix!, /MEDIATOR_PORT=7048 npm run up/);
  assert.match(mediatorPortCheck(true).fix!, /MEDIATOR_PORT=<free port>/);
  assert.equal(cloudflaredCheck(false).level, "fail");
});

const specs = imageSpecs(pins());
/** A fake Docker holding `present`; pulls are never needed (imageStatus does not pull). */
const dockerWith = (present: string[]): Docker => ({ has: (r) => present.includes(r), pull: () => ({ ok: false, stderr: "" }) });
const rowsFor = (mode: "auto" | "local" | "registry", present: string[], kinds: ImageKind[] = ["vta", "vtc"]) => imageStatus(specs, dockerWith(present), mode, kinds);

test("images needed per mode", () => {
  assert.deepEqual(imagesNeeded("farm", true), []);
  assert.deepEqual(imagesNeeded("local", false), ["vta"]);
  assert.deepEqual(imagesNeeded("local", true), ["vta", "vtc"]);
  assert.deepEqual(imagesNeeded("tunnel", true), ["vta", "vtc", "mediator"]);
});

test("a missing prebuilt image warns: images:pull first, the local build second; up will pull it", () => {
  const cs = imageChecks(rowsFor("auto", [specs.vta.pinned]), specs);
  assert.equal(cs[0].level, "ok");
  assert.equal(cs[1].level, "warn");
  assert.match(cs[1].detail, /up\` will pull/);
  assert.match(cs[1].fix!, /^npm run images:pull vtc/);
  assert.ok(cs[1].fix!.indexOf("images:pull") < cs[1].fix!.indexOf("images:build vtc"));
  assert.equal(blocking(cs).length, 0);
  assert.doesNotMatch(formatChecks(cs), /pull access denied/);
});

test("a local build counts as present in auto mode", () => {
  const cs = imageChecks(rowsFor("auto", [specs.vta.local, specs.vtc.local]), specs);
  assert.deepEqual(cs.map((c) => c.level), ["ok", "ok"]);
  assert.match(cs[0].detail, /built here/);
});

test("IMAGES=local with no local build blocks, and says to build or unset IMAGES", () => {
  const cs = imageChecks(rowsFor("local", [specs.vta.local]), specs);
  assert.equal(cs[1].level, "fail");
  assert.match(cs[1].fix!, /images:build vtc/);
  assert.match(cs[1].fix!, /unset IMAGES/);
});

test("the default-on VTC image is optional: a warning, not a failure", () => {
  const cs = imageChecks(rowsFor("local", [specs.vta.local]), specs, true);
  assert.equal(cs[1].level, "warn");
  assert.match(cs[1].detail, /left out/);
  assert.match(cs[1].fix!, /WITH_VTC=0/);
  assert.equal(blocking(cs).length, 0);
});

test("VTI checkout missing is a warning with the clone command", () => {
  const c = vtiCheckout({ exists: false, dir: "../vti", repoUrl: "https://example.org/vti" });
  assert.equal(c.level, "warn");
  assert.match(c.fix!, /git clone https:\/\/example\.org\/vti/);
  assert.equal(vtiCheckout({ exists: true, dir: "../vti", repoUrl: "u" }).level, "ok");
});

test("formatting and the summary", () => {
  const cs = [nodeCheck("v22.0.0"), dockerCheck({ cli: true, daemon: false, compose: true })];
  const text = formatChecks(cs);
  assert.match(text, /ok {4}Node/);
  assert.match(text, /FAIL {2}Docker[^\n]*\n {8}-> start Docker/);
  assert.equal(blocking(cs).length, 1);
  assert.match(summary(cs), /1 problem\(s\) block/);
  assert.equal(summary([nodeCheck("v22.0.0")]), "All good.");
});

test("a server port (inbox-verifier) gets its own command and no CORS note", () => {
  const c = devPortCheck({ port: 4000, what: "inbox-verifier", busy: true, ownStack: false, server: true, use: (p) => `INBOX_PORT=${p} npm start -w @starter/inbox-verifier` }, 4001);
  assert.match(c.fix!, /INBOX_PORT=4001/);
  assert.doesNotMatch(c.fix!, /CORS/);
});

test("a Vite server outside the VTA's CORS list warns and says what still works; inside, or unknown, stays quiet", () => {
  const c = viteOriginCheck(3050, false)!;
  assert.equal(c.level, "warn");
  assert.match(c.name, /port 3050/);
  assert.match(c.detail, /http:\/\/localhost:3050 is outside/);
  assert.match(c.fix!, /templates still work/);
  assert.match(c.fix!, /CORS_ORIGINS_TOML to include http:\/\/localhost:3050/);
  assert.match(c.fix!, /npm run reset && npm run up/);
  assert.equal(viteOriginCheck(3050, true), undefined);
  assert.equal(viteOriginCheck(3050, undefined), undefined, "VTA not running: nothing to compare with");
});

// --- prebuilt images not available (pins.json images.available = false) -------------------------------------

import { imagesToBuild, localBuildFix } from "../lib/doctor.js";

test("unavailable: a missing image fails with the exact local build command first, times, VTI checkout and the tunnel hint", () => {
  const rows = imageStatus(specs, dockerWith([specs.vta.pinned]), "auto", ["vta", "vtc"], {}, false);
  const cs = imageChecks(rows, specs, false, { available: false, mode: "local" });
  assert.deepEqual(cs.map((c) => c.level), ["fail", "fail"], "a registry image sitting here is not counted");
  const fix = cs[0].fix!;
  assert.ok(fix.startsWith("npm run images:build vta"), fix);
  assert.match(fix, /25 to 40 min/);
  assert.match(fix, /VTI checkout/);
  assert.match(fix, /MODE=tunnel also needs the mediator/);
  assert.match(fix, /npm run setup/);
  assert.doesNotMatch(formatChecks(cs), /images:pull|will pull/);
});

test("unavailable: the mediator fix names its time and that tunnel mode needs it; the optional VTC only warns", () => {
  const m = localBuildFix(specs.mediator, "tunnel");
  assert.ok(m.startsWith("npm run images:build mediator"));
  assert.match(m, /about 12 min/);
  assert.match(m, /MODE=tunnel needs the mediator/);
  assert.doesNotMatch(m, /VTI checkout \(/);
  const rows = imageStatus(specs, dockerWith([specs.vta.local]), "auto", ["vta", "vtc"], {}, false);
  const cs = imageChecks(rows, specs, true, { available: false });
  assert.deepEqual(cs.map((c) => c.level), ["ok", "warn"]);
  assert.match(cs[1].fix!, /WITH_VTC=0/);
  assert.equal(blocking(cs).length, 0);
});

test("available (the default) keeps the pull-first advice", () => {
  const cs = imageChecks(rowsFor("auto", [specs.vta.pinned]), specs, false, { available: true });
  assert.match(cs[1].fix!, /^npm run images:pull vtc/);
});

test("setup plan: only what the mode needs and is not built yet", () => {
  const has = (present: string[]) => (ref: string) => present.includes(ref);
  assert.deepEqual(imagesToBuild("local", true, specs, has([])), ["vta", "vtc"]);
  assert.deepEqual(imagesToBuild("local", false, specs, has([])), ["vta"]);
  assert.deepEqual(imagesToBuild("tunnel", true, specs, has([])), ["vta", "vtc", "mediator"]);
  assert.deepEqual(imagesToBuild("tunnel", true, specs, has([specs.vta.local, specs.mediator.local])), ["vtc"]);
  assert.deepEqual(imagesToBuild("farm", true, specs, has([])), []);
  assert.deepEqual(imagesToBuild("local", true, specs, has([specs.vta.local, specs.vtc.local])), []);
});

import { cpuCheck, diskCheck, dockerVmCheck, ramSwapCheck } from "../lib/doctor.js";
const G = 1024 ** 3;

test("disk: under 10 GB fails, under 20 GB warns, unmeasured is not a claim", () => {
  assert.equal(diskCheck(9 * G, "/var/lib/docker").level, "fail");
  assert.match(diskCheck(9 * G).fix!, /images:import/);
  assert.equal(diskCheck(15 * G).level, "warn");
  assert.equal(diskCheck(20 * G).level, "ok");
  assert.equal(diskCheck(undefined).level, "ok");
  assert.match(diskCheck(undefined).detail, /not measured/);
});

test("RAM and swap warn, never fail; non-Linux claims nothing", () => {
  assert.equal(ramSwapCheck({ cores: 4, hostMemBytes: 4 * G, hostSwapBytes: 0 }).level, "warn");
  assert.equal(ramSwapCheck({ cores: 4, hostMemBytes: 16 * G, hostSwapBytes: 0 }).level, "warn");
  assert.equal(ramSwapCheck({ cores: 4, hostMemBytes: 16 * G, hostSwapBytes: 8 * G }).level, "ok");
  assert.equal(ramSwapCheck({ cores: 4, hostMemBytes: 32 * G, hostSwapBytes: 0 }).level, "ok");
  assert.match(ramSwapCheck({ cores: 4 }).detail, /not measured/);
});

test("Docker memory: under 4 GB fails, under 8 GB warns", () => {
  assert.equal(dockerVmCheck({ cores: 8, dockerMemBytes: 3 * G, dockerCpus: 4 }).level, "fail");
  assert.equal(dockerVmCheck({ cores: 8, dockerMemBytes: 7 * G, dockerCpus: 4 }).level, "warn");
  assert.equal(dockerVmCheck({ cores: 8, dockerMemBytes: 8 * G, dockerCpus: 4 }).level, "ok");
  assert.equal(dockerVmCheck({ cores: 8 }).level, "ok");
});

test("CPU check warns only when the cap is one core", () => {
  assert.equal(cpuCheck({ memory: "6g", cpus: 1 }, 2).level, "warn");
  assert.match(cpuCheck({ memory: "6g", cpus: 1 }, 2).detail, /over an hour/);
  assert.equal(cpuCheck({ memory: "6g", cpus: 2 }, 4).level, "ok");
  assert.equal(cpuCheck(undefined, 4).level, "ok");
});

test("the low-memory fix points at the fallbacks", () => {
  assert.match(memoryCheck(1024 * 1024, 4, "x").fix!, /images:import.*RUNTIME=binary.*MODE=farm/);
});

test("stack ports: VTA_PORT / VTC_PORT move the port the preflight probes, as docker-compose.yml publishes it", () => {
  const [vta, vtc] = STACK_PORTS;
  const from = (vars: Record<string, string>) => (name: string) => vars[name];
  assert.equal(stackPort(vta, from({})), 8100);
  assert.equal(stackPort(vtc, from({})), 8200);
  assert.equal(stackPort(vta, from({ VTA_PORT: "8101" })), 8101);
  assert.equal(stackPort(vtc, from({ VTC_PORT: " 8201 " })), 8201);
  assert.equal(stackPort(vtc, from({ VTA_PORT: "8101" })), 8200, "each service reads only its own variable");
  for (const bad of ["", "abc", "0", "65536", "81.5", "-1"]) assert.equal(stackPort(vta, from({ VTA_PORT: bad })), 8100, `VTA_PORT=${JSON.stringify(bad)}`);
  // The fix a busy default suggests names that variable, and the probe then follows it.
  const fix = stackPortCheck({ port: 8100, what: "VTA", env: "VTA_PORT", busy: true, ownStack: false }, 8101).fix!;
  const moved = Number(fix.match(/VTA_PORT=(\d+)/)![1]);
  assert.equal(stackPort(vta, from({ VTA_PORT: String(moved) })), 8101);
});

test("the mediator port follows MEDIATOR_PORT, as docker-compose.yml and up's tunnel do", () => {
  const from = (o: Record<string, string>) => (k: string) => o[k];
  assert.equal(mediatorPort(from({})), 7037);
  assert.equal(mediatorPort(from({ MEDIATOR_PORT: "7047" })), 7047);
  assert.equal(mediatorPort(from({ MEDIATOR_PORT: "nope" })), 7037);
  assert.equal(mediatorPort(from({ VTA_PORT: "8101" })), 7037, "only its own variable");
  assert.match(readFileSync("docker-compose.yml", "utf8"), /\$\{MEDIATOR_PORT:-7037\}:7037/);
});
