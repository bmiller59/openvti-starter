// OPT-IN: bring up the OIDC provider ("Sign in with your VTA") beside the running VTA. Run `npm run up` first.
//   npm run oidc:up      start the provider, upload its DID template, grant its one-time setup DID, wait until it serves,
//                        write .vta/oidc-lab-env.json (what the demo and `npm run demo:check` read)
//   npm run oidc:down    stop and remove the provider and its data (the VTA keeps running)
// The provider image is built by `npm run images:build oidc-provider` (docs/two-use-cases.md). Never part of `npm run up`.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { VtaClient } from "@starter/vta-client";
import { LOCAL_VTA_URL, die, loadAdmin, reachable } from "./env.js";
import { composeEnvNow } from "./lib/compose.js";
import { imageSpecs, realDocker } from "./lib/images.js";
import { pins } from "./pins.js";
import { composeArgv } from "./lib/tunnel.js";

const OIDC_ENV_FILE = ".vta/oidc-lab-env.json";
const ISSUER_HOST = process.env.OIDC_ISSUER_HOST ?? "oidc-lab.test";
const PORT = Number(process.env.OIDC_PORT ?? 18443);
// `oidc-provider:local` (images:build), else the pinned tag a pull leaves (images:pull oidc-provider), else `:local` for the message below.
const spec = imageSpecs(pins()).oidcProvider;
const pick = () => process.env.OIDC_PROVIDER_IMAGE ?? (!realDocker.has(spec.local) && realDocker.has(`${spec.name}:${spec.version}-${spec.ref.slice(0, 8)}`) ? `${spec.name}:${spec.version}-${spec.ref.slice(0, 8)}` : spec.local);
let IMAGE = pick();
const FILES = ["-f", "docker-compose.yml", "-f", "docker-compose.oidc.yml"];

const dc = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
  spawnSync("docker", composeArgv(process.cwd(), [...FILES, "--profile", "oidc", "--profile", "vtc"], args), { encoding: "utf8", env: { ...composeEnvNow(), OIDC_PROVIDER_IMAGE: IMAGE, ...extra } });

if (process.argv[2] === "down") {
  const r = dc(["rm", "-sf", "oidc-provider"]);
  rmSync(OIDC_ENV_FILE, { force: true });
  console.log(r.status === 0 ? "the OIDC provider is stopped and removed with its data (the VTA is untouched)." : `docker compose said:\n${r.stderr}`);
  process.exit(r.status === 0 ? 0 : 1);
}

const here = () => spawnSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" }).status === 0;
// Not here yet: fetch the published image (a no-op with IMAGES=local; a failure leaves the message below).
if (!here() && !process.env.OIDC_PROVIDER_IMAGE) {
  spawnSync("npm", ["run", "--silent", "images:pull", "oidc-provider"], { stdio: "inherit" });
  IMAGE = pick();
}
if (!here()) {
  die(`the image ${IMAGE} is not here. Build it (a Rust build, about 30 minutes; docs/IMAGES.md "Build requirements"):\n  npm run images:build oidc-provider   (or, quicker: npm run images:pull oidc-provider)\nor set OIDC_PROVIDER_IMAGE to an image you were given.`);
}

// The stand-in wallet's persona is the one DID on the allow list (the demo's "alice", from the vendored VTI lab).
const lab = await import(pathToFileURL(resolve("examples/oidc-sign-in/lab/vti-lab/lab/node/oob.mjs")).href);
const aliceDid: string = lab.persona("alice (listed)", 21).did;

// The provider's port is published on the vta service, which compose recreates once; the VTC shares the vta's network
// namespace, so a VTC that is already running is recreated with it (it keeps its volume).
const hasVtc = dc(["ps", "-a", "-q", "vtc"]).stdout.trim() !== "";
// On a public name (OIDC_PUBLIC=1, `npm run start:oidc-phone`) nobody is allowed by default: the stand-in's key comes from a
// fixed seed in this repository, so anyone could sign in as it.
const allow = process.env.OIDC_PUBLIC === "1" ? "" : aliceDid;
const up = dc(["up", "-d", "vta", ...(hasVtc ? ["vtc"] : []), "oidc-provider"], { OIDC_ALLOW_DIDS: allow, OIDC_PORT: String(PORT), OIDC_ISSUER_HOST: ISSUER_HOST });
if (up.status !== 0) die(`could not start the provider:\n${up.stderr}\nIs the VTA up? Run \`npm run up\` first.`);

let did = "";
for (let i = 0; i < 60 && !did; i++) {
  did = dc(["exec", "-T", "oidc-provider", "cat", "/var/lib/oidc/setup-key.json"]).stdout.match(/(did:key:z[A-Za-z0-9]+)/)?.[1] ?? "";
  if (!did) spawnSync("sleep", ["2"]);
}
if (!did) die("the provider did not write its setup key in 2 minutes. See `docker compose -p <project> logs oidc-provider`.");
console.log(`provider setup DID: ${did}`);

const baseUrl = (process.env.VTA_URL ?? LOCAL_VTA_URL).replace(/\/+$/, "");
const admin = await reachable("VTA", baseUrl, () => VtaClient.connect(baseUrl, loadAdmin(), undefined));
await reachable("VTA", baseUrl, () => admin.authenticate());

// 1. the DID template the provider ships (it is not a built-in): `pnm did-templates create`, here as the Trust Task.
const template = JSON.parse(dc(["exec", "-T", "oidc-provider", "vti-oidc-provider", "template"]).stdout);
try {
  await admin.call("https://trusttasks.org/spec/vta/did-templates/create/3.1", { template });
  console.log(`uploaded the DID template "${template.name}"`);
} catch (e) {
  const m = JSON.stringify((e as { body?: unknown }).body ?? String(e));
  if (!/conflict|already|exists/i.test(m)) die(`could not upload the DID template: ${m}`);
  console.log(`the DID template "${template.name}" is already at the VTA`);
}
// 2. the one-time hand-off grant for the setup DID, in the provider's own context.
await admin.createContext("oidc-provider", "OIDC provider");
console.log((await admin.grantHandoff(did, "oidc-provider")) ? `granted one-time hand-off admin on "oidc-provider" to ${did}` : "setup DID already granted");

// 3. wait for the provider to serve, then write the lab env the demo reads.
let ready = false;
for (let i = 0; i < 90 && !ready; i++) {
  ready = spawnSync("curl", ["-fsS", "-o", "/dev/null", `http://127.0.0.1:${PORT}/health`]).status === 0;
  if (!ready) spawnSync("sleep", ["2"]);
}
if (!ready) die("the provider is not serving after 3 minutes. See `docker compose -p <project> logs oidc-provider`.");
const client = JSON.parse(dc(["exec", "-T", "oidc-provider", "cat", "/var/lib/oidc/client.json"]).stdout);
const toml = dc(["exec", "-T", "oidc-provider", "cat", "/var/lib/oidc/provider.toml"]).stdout;
const serviceDid = /service_did\s*=\s*"([^"]+)"/.exec(toml)?.[1];
if (!serviceDid) die("provider.toml has no service_did.");
mkdirSync(".vta", { recursive: true });
writeFileSync(OIDC_ENV_FILE, JSON.stringify({ port: PORT, issuerHost: ISSUER_HOST, serviceDid, clients: { "app-1": { secret: client.secret, redirectUri: client.redirectUri } } }, null, 1), { mode: 0o600 });
console.log(`the OIDC provider is serving on 127.0.0.1:${PORT} (issuer https://${ISSUER_HOST}, provider DID ${serviceDid})\nwrote ${OIDC_ENV_FILE}${process.env.OIDC_PUBLIC === "1" ? "" : "\nTry it: npm run demo:check"}`);
