// `npm run start:oidc-phone`: everything a phone needs to sign in to the demo school page with its VTA, over public quick tunnels.
// It runs `npm run up` in tunnel mode (VTA + mediator, no VTC), then adds three tunnels and:
//   1. a DID hosting server (did-host), registered at the VTA, so the wallet's per-app identity and the provider's DID resolve;
//   2. the OIDC provider on a public issuer, its DID published on that host, with an EMPTY allow list;
//   3. the demo school page on its own https address.
// `npm run down` stops all of it and deletes it (a tunnel stack cannot be resumed). Docs: docs/phone-sign-in.md.
// Lab only: the tunnels are public and the keys are plaintext. Use made-up data.
import "./lib/cli.js";
import { spawn, spawnSync } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import qrcode from "qrcode-generator";
import { VtaClient } from "@starter/vta-client";
import { die, env, loadAdmin, reachable } from "./env.js";
import { composeEnvNow, readTunnel, startTunnel, tunnelNames, waitFor200, writeTunnel } from "./lib/compose.js";
import { kindArg, useImages } from "./lib/images.js";
import { appEnv, DID_HOST_ID, phoneEnv, REGISTER_SERVER_TASK } from "./lib/phone.js";
import { composeFor, webvhAtHost } from "./lib/tunnel.js";
import { pins } from "./pins.js";

const DID_HOST_PORT = Number(process.env.DID_HOST_PORT ?? 8534);
const OIDC_PORT = Number(process.env.OIDC_PORT ?? 18443);
const APP_PORT = Number(process.env.OIDC_SITE_PORT ?? 8790);

function run(args: string[], extra: Record<string, string> = {}): void {
  const r = spawnSync("npm", ["run", "--silent", ...args], { stdio: "inherit", env: { ...process.env, DEV_BANNER_SHOWN: "1", ...extra } });
  if (r.status !== 0) die(`\`npm run ${args.join(" ")}\` failed. The stack is left running for inspection; tear it down with: npm run down`);
}
const fail = (msg: string): never => die(`${msg}\nThe stack is left running for inspection. Tear it down with: npm run down`);

if (readTunnel()) die("a tunnel stack is already recorded. Run npm run down first.");

// Before anything is started: both extra images, pulled when published, else built here (once; a Rust build).
const extras = () => useImages(pins(), ["oidcProvider", "didHost"], { pull: true, get: env });
const missing = extras().filter((r) => !r.ok);
for (const r of missing) {
  const name = kindArg(r.kind);
  console.log(`no prebuilt ${name} image here or in the registry: building it now (once; a Rust build, docs/IMAGES.md "Build requirements").`);
  run(["images:build", name]);
}
if (missing.length) for (const r of extras()) if (!r.ok) die(`no usable image:\n  ${r.message}`);

run(["up", "--", "--tunnel", "--no-vtc"]);
const state = readTunnel() ?? die("`npm run up` did not record a tunnel stack.");
const vtaUrl = `https://${state.vtaHost}`;
const vtaDid = env("VTA_DID") ?? fail("no VTA_DID in .env after `npm run up`.");

console.log("\nstarting 3 more quick tunnels (DID host, OIDC provider, demo page)...");
for (const [key, name, port] of [["didHost", "did-host", DID_HOST_PORT], ["oidcHost", "oidc", OIDC_PORT], ["appHost", "app", APP_PORT]] as const) {
  try {
    const t = await startTunnel(name, port);
    state[key] = t.host;
    state.pids.push(t.pid);
    writeTunnel(state);
  } catch (e) { fail((e as Error).message); }
}
await tunnelNames([state.didHost!, state.oidcHost!, state.appHost!]).catch((e) => fail(e.message));
const extra = phoneEnv({ didHost: state.didHost!, oidcHost: state.oidcHost!, appHost: state.appHost!, vtaDid });
Object.assign(process.env, extra);

console.log("starting the DID host...");
const up = spawnSync("docker", composeFor("tunnel", false, ["up", "-d", "--wait", "--no-build", "did-host"]), { stdio: "inherit", env: composeEnvNow() });
if (up.status !== 0) fail("the DID host did not become healthy; see `docker compose -p <project> --profile didhost logs did-host`.");
const logUrl = `https://${state.didHost}/.well-known/did.jsonl`;
if (!(await waitFor200(logUrl, 120_000))) fail(`the DID host's own DID log is not reachable at ${logUrl}.`);
const hostDid = webvhAtHost(await (await fetch(logUrl)).text(), state.didHost!);
if (!hostDid.ok || !hostDid.did) fail(`the DID host: ${hostDid.detail}`);

const admin = await reachable("VTA", vtaUrl, () => VtaClient.connect(vtaUrl, loadAdmin(), undefined));
await reachable("VTA", vtaUrl, () => admin.authenticate());
await admin.call(REGISTER_SERVER_TASK, { id: DID_HOST_ID, did: hostDid.did, label: "starter DID host" });
console.log(`registered the DID host at the VTA as "${DID_HOST_ID}" (${hostDid.did})`);

console.log("\nstarting the OIDC provider...");
run(["oidc:up"], { ...extra, VTA_URL: vtaUrl });
const discovery = `https://${state.oidcHost}/.well-known/openid-configuration`;
if (!(await waitFor200(discovery, 120_000))) fail(`the provider does not answer at ${discovery}.`);

const cfg = JSON.parse(readFileSync(".vta/oidc-lab-env.json", "utf8"));
const client = cfg.clients["app-1"];
const log = openSync(".vta/oidc-app.log", "w", 0o600);
const app = spawn(process.execPath, ["examples/oidc-sign-in/server.mjs"], {
  detached: true, stdio: ["ignore", log, log],
  env: { ...process.env, ...appEnv({ issuerHost: cfg.issuerHost, clientId: "app-1", secret: client.secret, redirectUri: client.redirectUri, port: APP_PORT }), SCHOOL_NAME: "Round Rock Academy" },
});
app.unref();
state.appPid = app.pid;
writeTunnel(state);
if (!(await waitFor200(`https://${state.appHost}/`, 90_000))) fail("the demo page does not answer through its tunnel; see .vta/oidc-app.log.");

const qr = qrcode(0, "L");
qr.addData(vtaDid);
qr.make();
console.log(`
${qr.createASCII(1, 2)}
Ready. These addresses are public until you run \`npm run down\`.

  Demo page   https://${state.appHost}/
  Your VTA    ${vtaDid}
              (the code above holds the same text: your phone's camera app can read it so you can copy it)

On the phone (Tessero Keyring):
  1. Settings, My VTA, "No code? Use your agent's address": paste the VTA address above, "Continue".
  2. Keyring shows "Your owner code". Here: npm run agent-connect:link -- <code>    Leave Keyring open: it continues by itself.
  3. On another screen open the demo page and press "Sign in with your VTA". Scan the code inside Keyring (QR Code), not with the
     camera app. The code lasts 2 minutes. "Check it", "Continue", and type the number the page shows.
  4. The first try is refused: nobody is on the allow list yet. Keyring shows the identifier it made for this app, with "Copy identifier".
     Here: npm run oidc:allow -- <that did:webvh:...>    then start the sign-in again.
Stop and delete everything: npm run stop:oidc-phone`);
