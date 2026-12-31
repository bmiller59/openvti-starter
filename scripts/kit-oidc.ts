// "Sign in with your VTA" with the developer kit's example app, in a real browser, with no phone. Run `npm run start:oidc` first.
//   npm run kit:oidc -- python                  the kit's examples/python-oidc (Flask and Authlib)
//   npm run kit:oidc -- typescript              the kit's examples/typescript/oidc.mjs (openid-client)
//   npm run kit:oidc -- python --as=bob         approve as a person who is NOT on the allow list (to see the refusal)
//   npm run kit:oidc -- python --no-open        do not start a browser: print the command to run one yourself
// The app is copied once to kit-apps/oidc-<language>/ (git-ignored): edit it there and run the command again. It runs in a
// container with the provider's address, client secret and certificate filled in. Then `demo:browser` shows it: this
// terminal plays the phone. Ctrl-C stops the browser and removes the containers.
// KIT_DIR (default ../vta-developer-kit) is the kit checkout, cloned if missing. KIT_APP_PORT (8011) is the app's local port.
import "./lib/cli.js";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { die } from "./env.js";
import { kitClone } from "./lib/kit.js";
import { appDir, caddyfile, parseLang, pinnedSpec, sideProject, signInCompose } from "./lib/kit-examples.js";
import { composeNamed, composeProject } from "./lib/tunnel.js";

const [first, ...rest] = process.argv.slice(2);
const lang = parseLang(first) ?? die("usage: npm run kit:oidc -- python|typescript [--as=bob] [--no-open]");
const kit = resolve(process.env.KIT_DIR ?? "../vta-developer-kit");
const appPort = Number(process.env.KIT_APP_PORT ?? 8011);
const CADDY = process.env.CADDY_IMAGE ?? "caddy:2.10-alpine";
const IMAGE = lang === "python" ? (process.env.PYTHON_IMAGE ?? "python:3.11-slim") : (process.env.NODE_IMAGE ?? "node:22-bookworm-slim");

const ENV_FILE = ".vta/oidc-lab-env.json";
if (!existsSync(ENV_FILE)) die("the OIDC provider is not up. Run: npm run start:oidc");
const cfg = JSON.parse(readFileSync(ENV_FILE, "utf8"));
const client = cfg.clients["app-1"];
if (spawnSync("curl", ["-fsS", "-m", "5", "-o", "/dev/null", `http://127.0.0.1:${cfg.port}/health`]).status !== 0)
  die("the OIDC provider does not answer. Run: npm run start:oidc");

const run = (cmd: string, args: string[], cwd?: string) => {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  if (spawnSync(cmd, args, { stdio: "inherit", cwd }).status !== 0) die(`\`${cmd} ${args[0]}\` failed (see above).`);
};
if (!existsSync(kit)) {
  const [cmd, ...a] = kitClone(kit);
  run(cmd!, a);
}

// Your copy of the example, made once.
const dir = resolve(appDir("oidc", lang));
const files = lang === "python" ? ["app.py", "requirements.txt"] : ["oidc.mjs"];
const from = join(kit, "examples", lang === "python" ? "python-oidc" : "typescript");
mkdirSync(dir, { recursive: true });
for (const f of files) {
  if (existsSync(join(dir, f))) continue;
  if (!existsSync(join(from, f))) die(`${join(from, f)} is not there: this developer kit checkout does not have that example yet. Point KIT_DIR at one that does (docs/developer-kit.md, "Common errors").`);
  copyFileSync(join(from, f), join(dir, f));
  chmodSync(join(dir, f), 0o644);
  console.log(`copied ${f} to ${appDir("oidc", lang)}/ (yours to edit)`);
}
if (lang === "typescript" && !existsSync(join(dir, "node_modules/openid-client"))) {
  const spec = pinnedSpec(readFileSync(join(from, "README.md"), "utf8"), "openid-client") ?? "openid-client";
  if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`);
  run("npm", ["install", "--no-audit", "--no-fund", spec], dir);
}

// The app and its TLS front are a small compose project of their own, on the starter stack's network.
const stack = composeProject(process.cwd());
const work = resolve(".vta/kit/oidc");
mkdirSync(join(work, "ca"), { recursive: true });
writeFileSync(join(work, "Caddyfile"), caddyfile(cfg.issuerHost, cfg.port));
chmodSync(join(work, "Caddyfile"), 0o644);
const settings = {
  OIDC_ISSUER: `https://${cfg.issuerHost}`,
  OIDC_CLIENT_ID: "app-1",
  OIDC_REDIRECT_URI: client.redirectUri,
  OIDC_ID_TOKEN_ALG: "ES256",
  LISTEN_HOST: "0.0.0.0",
};
const file = join(work, "compose.json");
writeFileSync(file, signInCompose({ lang, image: IMAGE, frontImage: CADDY, network: `${stack}_default`, issuerHost: cfg.issuerHost, appPort, appDir: dir, workDir: work, settings }));
const env = { ...process.env, OIDC_CLIENT_SECRET: client.secret, SESSION_SECRET: randomBytes(32).toString("base64") };
const args = (a: string[]) => composeNamed(sideProject(stack, "oidc"), [file], a);
const compose = (a: string[]) => spawnSync("docker", args(a), { encoding: "utf8", env });
const remove = () => void compose(["down", "--remove-orphans"]);
remove();
const front = compose(["up", "-d", "front"]);
if (front.status !== 0) die(`could not start the TLS front:\n${front.stderr}`);
const ca = join(work, "ca/root.crt");
let got = false;
for (let i = 0; i < 30 && !got; i++) {
  got = compose(["cp", "front:/data/caddy/pki/authorities/local/root.crt", ca]).status === 0;
  if (!got) spawnSync("sleep", ["1"]);
}
if (!got) { const said = compose(["logs", "--tail", "20", "front"]); remove(); die(`the TLS front made no certificate authority:\n${said.stdout}`); }
chmodSync(ca, 0o644);
const started = compose(["up", "-d", "app"]);
if (started.status !== 0) { remove(); die(`could not start the app:\n${started.stderr}`); }

console.log(`waiting for the ${lang} app (the first run downloads ${IMAGE}${lang === "python" ? " and the app's packages" : ""})`);
let ready = false;
for (let i = 0; i < 180 && !ready; i++) {
  const logs = compose(["logs", "app"]);
  ready = /Running on|\| listening$/m.test(logs.stdout);
  if (ready) break;
  if (!compose(["ps", "--status", "running", "-q", "app"]).stdout.trim() || i === 179) {
    const said = compose(["logs", "--tail", "20", "app"]);
    remove();
    die(`the app did not start:\n${said.stdout}${said.stderr}`);
  }
  spawnSync("sleep", ["1"]);
}

console.log(`the app is running (settings filled in: ${Object.keys(settings).join(", ")}, the client secret and the CA). Its log follows.`);
const logs = spawn("docker", args(["logs", "-f", "--no-log-prefix", "app"]), { stdio: "inherit", env });
const browser = spawn(process.execPath, ["--import", "tsx", "scripts/demo-browser.ts", `--app-port=${appPort}`, ...rest], { stdio: "inherit" });
// Ctrl-C reaches the browser helper too; wait for it, then clean up.
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => void browser.kill(s));
browser.on("exit", (code) => {
  logs.kill();
  remove();
  console.log("removed the app and its TLS front. The stack is still up: npm run stop:oidc");
  process.exit(code ?? 0);
});
