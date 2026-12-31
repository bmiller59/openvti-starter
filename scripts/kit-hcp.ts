// The developer kit's HCP example against the lab of `npm run start:hcp`, which must be running in another terminal
// (that terminal is the phone: type y there to approve, n to decline, r to revoke).
//   npm run kit:hcp -- typescript            ask for access, wait for the approval, show what arrived
//   npm run kit:hcp -- typescript show       read again under the connection kept (after a restart, or after r)
//   npm run kit:hcp -- python                the same, with the kit's connect service and its Python client
//   npm run kit:hcp -- python confirm        the person said it is theirs
//   npm run kit:hcp -- python show           read again
//   npm run kit:hcp -- python down           remove the two Python containers and what they kept
// The example is copied once to kit-apps/hcp-<language>/ (git-ignored): edit it there and run the command again. The VTA's
// address, the lab's certificate authority and the service's secret are filled in.
// KIT_DIR (default ../vta-developer-kit) is the kit checkout. The kit's Python wheel and TypeScript packages are
// downloaded from its release and checked against the release's SHA256SUMS (the packages by npm, over https).
// WHEEL=<file.whl> uses a wheel of your own; KIT_FROM_SOURCE=1 packs the TypeScript packages from the checkout.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { die } from "./env.js";
import { composeNamed, composeProject } from "./lib/tunnel.js";
import { appDir, didFromLog, LAB_CATEGORY, LAB_NETWORK, parseHcpStep, parseLang, pinnedSpec, pythonOverride, releaseTarball, releaseUrl, releaseWheel, sha256For, sideProject, wheelFor } from "./lib/kit-examples.js";

const usage = "usage: npm run kit:hcp -- python|typescript [show | confirm | down]";
const [first, second] = process.argv.slice(2);
const lang = parseLang(first) ?? die(usage);
const step = parseHcpStep(second) ?? die(usage);
if (lang === "typescript" && (step === "confirm" || step === "down"))
  die(`the TypeScript example has no "${step}": it confirms by itself and runs once. Use: npm run kit:hcp -- typescript [show]`);

const kit = resolve(process.env.KIT_DIR ?? "../vta-developer-kit");
const work = resolve(".vta/kit");
const labCa = resolve(".vta/hcp-lab/ca");
const connectDir = join(kit, "examples/python-connect");
const override = join(work, "python.override.yaml");
const run = (cmd: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => spawnSync(cmd, args, { stdio: "inherit", cwd: o.cwd, env: { ...process.env, ...o.env } }).status ?? 1;
const need = (cmd: string, args: string[], cwd?: string) => {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  if (run(cmd, args, { cwd }) !== 0) die(`\`${cmd} ${args[0]}\` failed (see above).`);
};
const missing = (file: string) => die(`${file} is not there: this developer kit checkout does not have it yet. Point KIT_DIR at one that does (docs/developer-kit.md, "Common errors").`);
const project = sideProject(composeProject(process.cwd()), "hcp");
const composeArgs = (args: string[]) => composeNamed(project, [join(connectDir, "compose/compose.yaml"), join(connectDir, "compose/lab.yaml"), override], args);
const composeEnv = { LAB_CA: labCa, VTA_EXAMPLE_CATEGORY: LAB_CATEGORY };
const compose = (args: string[]) => run("docker", composeArgs(args), { env: composeEnv });

if (step === "down") {
  if (!existsSync(override)) {
    console.log("nothing to remove: the Python example was not started from this checkout.");
    process.exit(0);
  }
  process.exit(compose(["down", "-v"]));
}

if (spawnSync("docker", ["network", "inspect", LAB_NETWORK], { stdio: "ignore" }).status !== 0)
  die("the HCP lab is not running. In another terminal: npm run start:hcp (and leave it running: it is the phone).");
const didLog = ".vta/hcp-lab/vta.hcplab.test.did.jsonl";
if (!existsSync(didLog) || !existsSync(join(labCa, "root.crt"))) die("the lab here was not started from this checkout. Run `npm run start:hcp` in this folder.");
const did = didFromLog(readFileSync(didLog, "utf8")) ?? die(`no VTA DID in ${didLog}`);

const dir = resolve(appDir("hcp", lang));
mkdirSync(dir, { recursive: true });
const copyOnce = (from: string, name: string) => {
  const to = join(dir, name);
  if (!existsSync(to)) {
    if (!existsSync(from)) missing(from);
    copyFileSync(from, to);
    console.log(`copied ${name} to ${appDir("hcp", lang)}/ (yours to edit)`);
  }
  chmodSync(to, 0o644);
  return to;
};

/** The release's wheel for this machine into `dist`, only if its SHA-256 is the one the release lists. */
function downloadWheel(): void {
  const name = releaseWheel(process.arch) ?? die(`the kit release has wheels for x86_64 and arm64 only. Build one and pass WHEEL=<file.whl>.`);
  const down = join(work, "download");
  mkdirSync(down, { recursive: true });
  for (const f of [name, "SHA256SUMS"]) need("curl", ["-fSL", "--retry", "3", "-o", join(down, f), releaseUrl(f)]);
  const sum = createHash("sha256").update(readFileSync(join(down, name))).digest("hex");
  if (sum !== sha256For(readFileSync(join(down, "SHA256SUMS"), "utf8"), name)) die(`${name} does not match the release's SHA256SUMS. Delete ${down} and try again.`);
  mkdirSync(dist, { recursive: true });
  copyFileSync(join(down, name), join(dist, name));
}

if (lang === "typescript") {
  const examples = join(kit, "examples/typescript");
  copyOnce(join(examples, "hcp.mjs"), "hcp.mjs");
  if (!existsSync(join(dir, "node_modules/@vta-developer-kit/hcp"))) {
    let kitPackages = ["interface", "hcp"].map(releaseTarball);
    if (process.env.KIT_FROM_SOURCE === "1") {
      if (!existsSync(join(kit, "scripts/release.mjs"))) missing(join(kit, "scripts/release.mjs"));
      need("npm", ["--prefix", kit, "install"]);
      need("npm", ["--prefix", kit, "run", "build"]);
      const packages = join(work, "packages");
      need("node", [join(kit, "scripts/release.mjs"), "local", packages]);
      kitPackages = readdirSync(packages).filter((f) => f.endsWith(".tgz")).map((f) => join(packages, f));
    }
    const didcomm = pinnedSpec(readFileSync(join(examples, "README.md"), "utf8"), "@openvtc/vti-didcomm-js") ?? "@openvtc/vti-didcomm-js";
    if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`);
    need("npm", ["install", "--no-audit", "--no-fund", ...kitPackages, didcomm], dir);
  }
  // In a container on the lab's network, as you, so what it keeps (hcp-state/) stays yours.
  const user = process.getuid ? ["--user", `${process.getuid()}:${process.getgid!()}`] : [];
  process.exit(
    run("docker", ["run", "--rm", "-i", "--init", "--network", LAB_NETWORK, ...user, "-v", `${dir}:/app`, "-w", "/app", "-v", `${labCa}:/lab-ca:ro`,
      "-e", "NODE_EXTRA_CA_CERTS=/lab-ca/root.crt", "-e", "HCP_ALLOW_PRIVATE=1", "-e", `HCP_CATEGORY=${LAB_CATEGORY}`,
      process.env.NODE_IMAGE ?? "node:22-bookworm-slim", "node", "hcp.mjs", ...(step === "show" ? [] : [did])]),
  );
}

// Python: the kit's compose recipe (connect service beside the app), joined to the lab.
const example = copyOnce(join(connectDir, "example.py"), "example.py");
if (!existsSync(join(connectDir, "compose/lab.yaml"))) missing(join(connectDir, "compose/lab.yaml"));
const dist = join(connectDir, "dist");
if (process.env.WHEEL) {
  mkdirSync(dist, { recursive: true });
  copyFileSync(process.env.WHEEL, join(dist, basename(process.env.WHEEL)));
}
const found = () => (existsSync(dist) ? wheelFor(readdirSync(dist), process.arch) : undefined);
if (!found()) downloadWheel();
const wheel = found() ?? die(`no wheel for this machine in ${dist}. docs/developer-kit.md, "The Python wheel".`);
console.log(`using the wheel ${wheel}`);
mkdirSync(join(work, "secret"), { recursive: true, mode: 0o700 });
const secret = join(work, "secret/connect");
if (!existsSync(secret)) writeFileSync(secret, `${randomBytes(32).toString("base64")}\n`);
chmodSync(secret, 0o444); // read by the containers' user; the 0700 folder keeps other users of this machine out
writeFileSync(override, pythonOverride(secret, example));

// Built only to connect. Without buildx every build makes a new image, so a build before `show` would restart the service,
// which then forgets how an ended connection ended. Building first also avoids compose trying to pull the local image.
const up = step === "connect" ? [["build"], ["up", "-d"]] : [["up", "-d", "--no-recreate"]];
if (up.some((a) => compose(a) !== 0)) die("could not start the connect service and the app (see above).");
// The service says "listening on" once it can be asked; the first call would fail before that.
let listening = false;
for (let i = 0; i < 60 && !listening; i++) {
  const r = spawnSync("docker", composeArgs(["logs", "connect"]), { encoding: "utf8", env: { ...process.env, ...composeEnv } });
  listening = /listening on/.test(r.stdout + r.stderr);
  if (!listening) spawnSync("sleep", ["1"]);
}
if (!listening) die(`the connect service did not start. See: docker logs ${project}-connect-1`);
process.exit(compose(["exec", "-T", "app", "python3", "/app/example.py", ...(step === "connect" ? ["connect", did] : [step])]));
