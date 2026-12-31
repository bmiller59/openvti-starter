// The two HCP school sites against a real VTA and mediator on this machine, with no phone.
//   npm run demo:hcp              start the developer kit's lab (VTA, mediator, redis, TLS front), seed a made-up profile,
//                                 start both sites and play the phone in this terminal; q stops everything again
//   npm run demo:hcp -- --keep    on q, leave the lab's containers running (the next start is quick)
//   npm run demo:hcp -- down      remove the lab's containers, volumes and keys
// STAND-IN, not Keyring: the terminal is the phone. It shows each consent request; y approves, n declines; r revokes the
// sites' grants. The lab is the kit's own (../vta-developer-kit/lab), on this repository's pinned images.
// It uses 127.0.0.1:18443, 18100, 8788 and 8789. Stop the starter's OIDC provider first (npm run oidc:down, npm run down).
// KIT_DIR (default ../vta-developer-kit) is the kit checkout. Needs `npm install && npm run build` there and
// `npm install` in examples/hcp-schools. Steps and limits: docs/two-use-cases.md.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { die } from "./env.js";
import { labImages, stackDefault } from "./lib/demo-hcp.js";
import { pins } from "./pins.js";

const kit = resolve(process.env.KIT_DIR ?? "../vta-developer-kit");
const labDir = resolve(".vta/hcp-lab");
const stackScript = join(kit, "lab/stack.sh");
if (!existsSync(stackScript)) die(`the developer kit is not at ${kit}. See docs/two-use-cases.md, section 3a (or set KIT_DIR).`);
const p = pins();
const images = labImages({ vta: p.vti.vta, mediator: p.messaging.mediator });
// The lab is its own compose project: a COMPOSE_PROJECT_NAME set for this repository's stack would make it reuse that stack's volumes.
const env = { ...process.env, COMPOSE_PROJECT_NAME: "hcplab", STARTER: process.cwd(), LAB_DIR: labDir, VTA_IMAGE: images.vta, MEDIATOR_IMAGE: images.mediator };
const stack = (cmd: string) => spawnSync("bash", [stackScript, cmd], { stdio: "inherit", env }).status === 0;
// `npm run kit:hcp -- python` leaves two containers on the lab's network; they go first, or the network cannot be removed.
const labDown = () => {
  if (existsSync(".vta/kit/python.override.yaml")) spawnSync("npm", ["run", "--silent", "kit:hcp", "--", "python", "down"], { stdio: "inherit" });
  return stack("down");
};

if (process.argv.includes("down")) {
  const ok = labDown();
  rmSync(labDir, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}

if (!existsSync(join(kit, "packages/hcp/dist/src/index.js"))) die(`the kit is not built. Run: npm --prefix ${kit} install && npm --prefix ${kit} run build`);
if (!existsSync("examples/hcp-schools/node_modules/@vta-developer-kit/hcp")) die("the sites are not installed. Run: (cd examples/hcp-schools && npm install)");

const has = (image: string) => spawnSync("docker", ["image", "inspect", image], { stdio: "ignore" }).status === 0;
for (const [name, image] of [["vta", images.vta], ["mediator", images.mediator]]) {
  if (!has(image)) die(`the image ${image} is not here. Run: npm run images:pull ${name}`);
}
const script = readFileSync(stackScript, "utf8");
for (const name of ["REDIS_IMAGE", "FRONT_IMAGE"]) {
  const image = process.env[name] ?? stackDefault(script, name);
  if (image && !has(image)) {
    console.log(`pulling ${image} (the lab needs it)`);
    if (spawnSync("docker", ["pull", image], { stdio: "inherit" }).status !== 0) die(`could not pull ${image}`);
  }
}

const free = (port: number) =>
  new Promise<boolean>((ok) => {
    const s = createServer();
    s.once("error", () => ok(false));
    s.listen(port, "127.0.0.1", () => s.close(() => ok(true)));
  });
const labUp = spawnSync("docker", ["ps", "-q", "--filter", "label=com.docker.compose.project=hcplab"], { encoding: "utf8" }).stdout.trim() !== "";
// The lab's VTA is also published for looking at it from this machine; VTA_PORT moves that if something else has the port.
const vtaPort = Number(process.env.VTA_PORT ?? 18100);
for (const port of [...(labUp ? [] : [18443, vtaPort]), 8788, 8789]) {
  if (await free(port)) continue;
  die(`port ${port} is in use. ${port === vtaPort && port !== 18443 ? "Set VTA_PORT to a free port (VTA_PORT=18101 npm run start:hcp)." : port === 18443 ? "The starter's VTA publishes 18443 once the OIDC provider has been up, even after oidc:down: run `npm run oidc:down && npm run down`." : "Are the school sites already running? Run examples/hcp-schools/schools-stop.sh."}`);
}

if (!stack("up")) die("the lab did not start (see above). `npm run demo:hcp -- down` removes what did.");
const phone = spawnSync(
  process.execPath,
  ["--import", "tsx", "--import", join(kit, "lab/node/hook.mjs"), "scripts/demo-hcp-phone.ts"],
  { stdio: "inherit", env: { ...env, KIT_DIR: kit, NODE_EXTRA_CA_CERTS: join(labDir, "ca/root.crt") } },
);
spawnSync("examples/hcp-schools/schools-stop.sh", { stdio: "inherit" });
if (process.argv.includes("--keep")) console.log("the lab is still running. Remove it with: npm run demo:hcp -- down");
else labDown();
process.exit(phone.status ?? 1);
