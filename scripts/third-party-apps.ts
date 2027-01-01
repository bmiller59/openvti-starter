// Off-the-shelf apps (oauth2-proxy, Grafana, Gitea) signing in through the OIDC provider. Run `npm run up` first.
//   npm run apps:up       (re)create the provider with one client per app, then start the apps behind a TLS front
//   npm run apps:check    sign in to each app in a headless Chrome with a throwaway profile, as a person on the allow list
//                         and as one who is not; screenshots in .vta/third-party/shots/
//   npm run apps:down     remove the apps (the provider and the VTA stay: npm run oidc:down, npm run down)
// STAND-IN, not Keyring: the phone is a scripted did:key person. DEV ONLY. docs/third-party-apps.md.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { die } from "./env.js";
import { Browser, tmpProfile } from "./lib/cdp.js";
import { findBrowser, signInRequest, spkiPin } from "./lib/demo-browser.js";
import { APPS, ISSUER_HOST, appEnv, appHost, clientToml, newSecret, type App } from "./lib/third-party-apps.js";
import { composeNamed, composeProject } from "./lib/tunnel.js";

const DIR = resolve(".vta/third-party");
const COMPOSE = "examples/third-party-apps/compose.yml";
const PORT = Number(process.env.TPA_PORT ?? 19643);
const stack = composeProject(process.cwd());
const env: NodeJS.ProcessEnv = { ...process.env, TPA_DIR: DIR, TPA_NETWORK: `${stack}_default`, TPA_PORT: String(PORT) };

const run = (cmd: string, args: string[], more: NodeJS.ProcessEnv = {}, quiet = false) =>
  spawnSync(cmd, args, { encoding: "utf8", stdio: quiet ? "pipe" : "inherit", env: { ...env, ...more }, timeout: 900_000 });
const dc = (args: string[], quiet = false) => run("docker", composeNamed(`${stack}-apps`, [COMPOSE], args), {}, quiet);
const must = (r: ReturnType<typeof run>, what: string) => {
  if (r.status !== 0) die(`${what} failed${r.stderr ? `:\n${r.stderr}` : ""}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A private certificate authority and one certificate for the lab's names, made once. */
function certificates() {
  if (existsSync(`${DIR}/tls.pem`)) return;
  const ssl = (args: string[]) => must(run("openssl", args, {}, true), "openssl");
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  ssl(["req", "-x509", ...key, "-days", "30", "-keyout", `${DIR}/ca.key`, "-out", `${DIR}/ca.pem`, "-subj", "/CN=starter third-party lab CA",
    "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"]);
  const names = [ISSUER_HOST, ...APPS.map(appHost)].map((n) => `DNS:${n}`).join(",");
  ssl(["req", "-x509", ...key, "-days", "30", "-CA", `${DIR}/ca.pem`, "-CAkey", `${DIR}/ca.key`, "-keyout", `${DIR}/tls.key`, "-out", `${DIR}/tls.pem`,
    "-subj", `/CN=${ISSUER_HOST}`, "-addext", `subjectAltName=${names}`, "-addext", "basicConstraints=CA:FALSE", "-addext", "extendedKeyUsage=serverAuth"]);
  chmodSync(`${DIR}/ca.pem`, 0o644); // the apps' own users read it; it holds no key
}

async function up() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  certificates();
  const clients = APPS.map((app) => {
    const secret = newSecret();
    writeFileSync(`${DIR}/${app.id}.env`, appEnv(app, secret), { mode: 0o600 });
    return clientToml(app, secret);
  });
  writeFileSync(`${DIR}/clients.toml`, clients.join("\n"), { mode: 0o644 }); // digests only
  // The provider reads its clients at first boot, so it is recreated.
  must(run("npm", ["run", "--silent", "oidc:down"]), "npm run oidc:down");
  must(run("npm", ["run", "--silent", "oidc:up"], { OIDC_CLIENTS_FILE: `${DIR}/clients.toml` }), "npm run oidc:up");
  must(dc(["up", "-d", "--force-recreate"]), "docker compose up");

  // Gitea takes its provider from its database, not from the environment; it reads the discovery document now.
  const add = 'gitea admin auth add-oauth --provider openidConnect --name vta --key gitea --secret "$GITEA_OIDC_SECRET" ' +
    `--auto-discover-url https://${ISSUER_HOST}/.well-known/openid-configuration --scopes email >/dev/null`;
  let added = false;
  for (let i = 0; i < 60 && !added; i++) {
    added = dc(["exec", "-T", "-u", "git", "gitea", "sh", "-c", add], true).status === 0;
    if (!added) await sleep(2000);
  }
  if (!added) die("could not add the provider to Gitea. See `docker compose -p " + stack + "-apps -f " + COMPOSE + " logs gitea`.");
  console.log(`apps are starting: ${APPS.map((a) => `https://${appHost(a)}`).join(" ")}\nNext: npm run apps:check`);
}

/** curl through the front, trusting the lab's CA. */
const answers = (host: string, path: string) =>
  run("curl", ["-fsS", "-m", "5", "-o", "/dev/null", "--cacert", `${DIR}/ca.pem`, "--resolve", `${host}:${PORT}:127.0.0.1`, `https://${host}:${PORT}${path}`], {}, true).status === 0;

type Result = { app: string; who: string; outcome: string; ok: boolean; problems: string[] };

async function signIn(app: App, listed: boolean): Promise<Result> {
  const cfg = JSON.parse(readFileSync(".vta/oidc-lab-env.json", "utf8"));
  const issuer = `https://${ISSUER_HOST}`;
  const lab = (f: string) => import(pathToFileURL(resolve("examples/oidc-sign-in/lab/vti-lab/lab/node", f)).href);
  const { persona, walletRun } = await lab("oob.mjs");
  const who = listed ? persona("alice (on the list)", 21) : persona("bob (not on the list)", 22);
  const chrome = findBrowser() ?? die("no Chrome or Chromium found (set BROWSER_BIN)");
  const profile = tmpProfile();
  const browser = await Browser.launch(chrome, profile.dir, { width: 1100, height: 850 }, [
    `--host-resolver-rules=MAP *.${ISSUER_HOST} 127.0.0.1:${PORT}, MAP ${ISSUER_HOST} 127.0.0.1:${PORT}`,
    `--ignore-certificate-errors-spki-list=${spkiPin(readFileSync(`${DIR}/tls.pem`, "utf8"))}`,
    "--no-proxy-server",
  ]);
  const tag = `${app.id}-${listed ? "listed" : "refused"}`;
  const shot = (step: string) => browser.screenshot(`${DIR}/shots/${tag}-${step}.png`);
  const posted = new Map<string, string>();
  let sessionKey = "";
  browser.onEvent = (method, p) => {
    if (method === "Network.requestWillBeSent" && p.request.method === "POST" && p.request.postData?.includes("auth/oob/request")) posted.set(p.requestId, p.request.postData);
    if (method === "Network.loadingFinished" && posted.has(p.requestId))
      void browser.send("Network.getResponseBody", { requestId: p.requestId }).then((r) => {
        sessionKey = signInRequest(posted.get(p.requestId)!, r.body)?.sessionKey ?? sessionKey;
      });
  };
  const result: Result = { app: app.name, who: who.label, outcome: "", ok: false, problems: [] };
  try {
    const home = `https://${appHost(app)}`;
    // 1. The app's own sign-in page, then its "sign in with ..." control.
    await browser.goto(app.id === "oauth2-proxy" ? `${home}/` : app.id === "grafana" ? `${home}/login` : `${home}/user/login`);
    if (app.id === "oauth2-proxy") {
      await browser.waitText(/your VTA/);
      await shot("1-app");
      await browser.eval("document.querySelector('button[type=submit]').click()");
    } else {
      const link = app.id === "grafana" ? 'a[href*="login/generic_oauth"]' : 'a[href*="/user/oauth2/vta"]';
      await browser.waitFor(`document.querySelector('${link}')`, 30_000);
      await sleep(1500); // Grafana fades its sign-in page in
      await shot("1-app");
      await browser.eval(`document.querySelector('${link}').click()`);
    }
    // 2. The provider's page: wait for the request and its code image, then the stand-in phone claims and approves it.
    await browser.waitFor("document.querySelector('[data-oob-request-id]')?.textContent && document.querySelector('[data-oob-qr]').naturalWidth > 0", 20_000, "the provider's sign-in page");
    for (let i = 0; i < 50 && !sessionKey; i++) await sleep(100);
    const requestId = await browser.eval<string>("document.querySelector('[data-oob-request-id]').textContent");
    const number = async () => {
      await browser.waitFor("/^\\d+$/.test(document.querySelector('[data-oob-match-number]').textContent.trim())", 20_000, "the number on the page");
      await shot("2-provider-number");
      return browser.eval<string>("document.querySelector('[data-oob-match-number]').textContent.trim()");
    };
    const wallet = await walletRun(
      { target: { port: cfg.port, host: cfg.issuerHost, issuer }, issuer, serviceDid: cfg.serviceDid },
      { requestId, number: { then: (a: never, b: never) => number().then(a, b) }, sessionKey: () => sessionKey, approver: who, device: persona("stand-in phone key", 40), notAfter: Math.floor(Date.now() / 1000) + 3600 },
    );
    if (!listed) {
      await sleep(3000);
      await shot("3-refused");
      const page = await browser.text();
      result.outcome = `wallet stopped at "${wallet.stage}" (${wallet.reply?.code}); page: ${page.replace(/\s+/g, " ").slice(0, 160)}`;
      // Nobody is signed in: the app still asks.
      await browser.goto(app.id === "oauth2-proxy" ? `${home}/oauth2/userinfo` : app.id === "grafana" ? `${home}/api/user` : `${home}/user/settings`);
      await shot("4-app-after");
      const after = await browser.text();
      result.ok = wallet.stage === "prove" && (app.id === "gitea" ? !/Public Profile|Profile Picture|Full Name/i.test(after) : /unauthorized/i.test(after));
    } else {
      // 3. The provider's confirmation page, then back at the app.
      await browser.waitFor("[...document.querySelectorAll('button')].some((b) => /^Continue to /.test(b.textContent.trim()))", 20_000, "the confirmation page");
      await shot("3-provider-confirm");
      await browser.click(/^Continue to /);
      await browser.waitFor(`location.host === '${appHost(app)}' && document.readyState === 'complete'`, 30_000, "the redirect back to the app");
      await sleep(app.id === "grafana" ? 5000 : 1500);
      await shot("4-app-signed-in");
      // 4. Ask the app who it thinks this is.
      await browser.goto(app.id === "oauth2-proxy" ? `${home}/oauth2/userinfo` : app.id === "grafana" ? `${home}/api/user` : `${home}/user/settings`);
      await shot("5-app-identity");
      const text = (await browser.text()).replace(/\s+/g, " ");
      result.outcome = (app.id === "gitea" ? text.match(/u-[0-9a-f]{32}\S*/g)?.join(" ") ?? text.slice(0, 200) : text.slice(0, 300));
      result.ok = /u-[0-9a-f]{32}/.test(text);
      if (app.id === "grafana") {
        const role = await browser.eval<string>("fetch('/api/user/orgs').then((r) => r.text())");
        result.outcome += ` orgs=${role}`;
      }
    }
  } catch (e) {
    await shot("error").catch(() => {});
    result.outcome = `${(e as Error).message}; page: ${(await browser.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300)}`;
  } finally {
    const p = browser.problems;
    result.problems = [...p.console.map((x) => `console: ${x}`), ...p.exceptions.map((x) => `exception: ${x}`), ...p.failedRequests.map((x) => `failed: ${x}`), ...p.httpErrors.map((x) => `http: ${x}`)]
      .map((x) => x.replace(/([?&](code|state|nonce|code_challenge)=)[^&\s]+/g, "$1…").slice(0, 300));
    await browser.close();
    profile.remove();
  }
  return result;
}

async function check() {
  if (!existsSync(`${DIR}/tls.pem`) || !existsSync(".vta/oidc-lab-env.json")) die("not set up. Run: npm run up && npm run apps:up");
  rmSync(`${DIR}/shots`, { recursive: true, force: true });
  mkdirSync(`${DIR}/shots`, { recursive: true });
  const health: Record<string, string> = { "oauth2-proxy": "/ping", grafana: "/api/health", gitea: "/api/healthz" };
  const only = process.argv.slice(3);
  let failed = 0;
  for (const app of APPS.filter((a) => !only.length || only.includes(a.id))) {
    let ready = false;
    for (let i = 0; i < 90 && !ready; i++) {
      ready = answers(appHost(app), health[app.id]);
      if (!ready) await sleep(2000);
    }
    if (!ready) { console.log(`FAIL ${app.name}: not answering`); failed++; continue; }
    for (const listed of [true, false]) {
      const r = await signIn(app, listed);
      if (!r.ok) failed++;
      console.log(`${r.ok ? "ok  " : "FAIL"} ${r.app}, ${r.who}: ${r.outcome}`);
      for (const p of r.problems) console.log(`       ${p}`);
    }
  }
  console.log(`screenshots: ${DIR}/shots`);
  process.exit(failed ? 1 : 0);
}

const command = process.argv[2];
if (command === "up") await up();
else if (command === "check") await check();
else if (command === "down") {
  must(dc(["down", "-v", "--remove-orphans"]), "docker compose down");
  rmSync(DIR, { recursive: true, force: true });
} else die("usage: npm run apps:up | apps:check [-- oauth2-proxy grafana gitea] | apps:down");
