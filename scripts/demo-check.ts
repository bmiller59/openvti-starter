// Smoke test for the two demos, against the running local stack. Prints ok / FAIL / not run (with the reason) per check;
// exit 1 if anything FAILED, 2 if nothing could run, else 0. Writes .vta/demo-check.json.
//   npm run demo:check
// Needs `npm run up` (the VTA). The OIDC part also needs `npm run oidc:up` (opt-in; docs/two-use-cases.md).
// What it proves and what is a stand-in: docs/two-use-cases.md. Nothing here touches a phone or a real browser.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { VtaClient } from "@starter/vta-client";
import { LOCAL_VTA_URL, env, loadAdmin } from "./env.js";

type Row = { id: string; what: string; status: "ok" | "FAIL" | "not run"; detail: string };
const rows: Row[] = [];
const add = (id: string, what: string, status: Row["status"], detail: string) => {
  rows.push({ id, what, status, detail });
  console.log(`${status.padEnd(7)} ${id}  ${what}${detail ? `\n          ${detail.replace(/\n/g, "\n          ")}` : ""}`);
};
const OIDC_ENV = ".vta/oidc-lab-env.json";

// 1. the VTA is up and serves the Trust Tasks both demos need
const vtaUrl = (env("VTA_URL") ?? LOCAL_VTA_URL).replace(/\/+$/, ""); // .env has the address `npm run up` provisioned, whatever its port
let admin: VtaClient | undefined;
try {
  admin = await VtaClient.connect(vtaUrl, loadAdmin(), undefined);
  await admin.authenticate();
  const types = await admin.discover();
  add("vta", "the VTA answers and the admin signs in", "ok", `${admin.vtaDid}`);
  const hcp = types.filter((t) => /\/hcp\//.test(t));
  add("hcp-served", "the VTA serves HCP (disclosure) Trust Tasks", hcp.length ? "ok" : "FAIL", hcp.length ? `${hcp.length} hcp task types, e.g. ${hcp.slice(0, 3).join(", ")}` : "no hcp/* task type in discovery: is this VTA built with the `hcp` feature?");
  const prov = types.filter((t) => /provision\/integration/.test(t));
  add("provision-0.5", "the VTA serves provision/integration 0.5 (what the OIDC provider's setup needs)", prov.some((t) => /integration\/0\.5/.test(t)) ? "ok" : "FAIL", prov.join(", ") || "no provision/integration type in discovery");
} catch (e) {
  add("vta", "the VTA answers and the admin signs in", "not run", `no VTA at ${vtaUrl} (${String(e).slice(0, 120)}). Run: npm run up`);
}

// 2. OIDC sign-in with the scripted stand-in wallet, against the real provider
const oidcPort = existsSync(OIDC_ENV) ? JSON.parse(readFileSync(OIDC_ENV, "utf8")).port : 0;
if (!oidcPort || spawnSync("curl", ["-fsS", "-m", "5", "-o", "/dev/null", `http://127.0.0.1:${oidcPort}/health`]).status !== 0) {
  add("oidc", "OIDC sign-in end to end (stand-in wallet, real provider)", "not run", "the provider is not up. Run: npm run oidc:up   (needs the image: npm run images:build oidc-provider)");
} else {
  const r = spawnSync("node", ["examples/oidc-sign-in/lab/real-run.mjs", OIDC_ENV], { encoding: "utf8", timeout: 180_000 });
  const lines = (r.stdout ?? "").split("\n").filter((l) => /^(ok|PASS|FAIL)/.test(l));
  add("oidc", "OIDC sign-in end to end (stand-in wallet, real provider)", r.status === 0 ? "ok" : "FAIL", r.status === 0 ? lines.join("\n") : `${lines.join("\n")}\n${(r.stderr ?? "").slice(0, 600)}`);
}

// 3. the HCP school site (native kit library) headless, on the kit's fake VTA
if (!existsSync("examples/hcp-schools/node_modules/@vta-developer-kit/hcp")) {
  add("hcp-site", "the HCP school sites' tests on the developer kit library (kit's fake VTA)", "not run", "the kit is not installed. See docs/two-use-cases.md: clone the kit beside this repository, `npm install` and `npm run build` there, then `npm install` in examples/hcp-schools");
} else {
  const r = spawnSync("node", ["--test", "examples/hcp-schools/hcp-site/*.test.mjs"], { encoding: "utf8", timeout: 300_000 });
  const m = /# pass (\d+)[\s\S]*# fail (\d+)/.exec(r.stdout ?? "");
  add("hcp-site", "the HCP school sites' tests on the developer kit library (kit's fake VTA)", r.status === 0 ? "ok" : "FAIL", m ? `pass ${m[1]}, fail ${m[2]}` : (r.stderr ?? "").slice(0, 400));
}

mkdirSync(".vta", { recursive: true });
writeFileSync(".vta/demo-check.json", JSON.stringify({ when: new Date().toISOString(), rows }, null, 2));
const fail = rows.filter((r) => r.status === "FAIL").length, ran = rows.filter((r) => r.status !== "not run").length;
console.log(`\n${rows.filter((r) => r.status === "ok").length} ok, ${fail} failed, ${rows.length - ran} not run.`);
process.exit(fail ? 1 : ran ? 0 : 2);
