// The "Sign in with your VTA" demo in a real browser on this machine, with no phone. Needs `npm run up && npm run oidc:up`.
//   npm run demo:browser                 open a throwaway browser on the demo school page
//   npm run demo:browser -- --as=bob     approve as a person who is NOT on the allow list (to see the refusal)
//   npm run demo:browser -- --no-open    do not start a browser: print the command to run one yourself
//   npm run demo:browser -- --app-port=8011   put your own app (listening on 127.0.0.1:8011) behind https://app-1.<issuer>
//                                        instead of the demo school page (`npm run kit:oidc` does this for the kit's examples)
// STAND-IN, not Keyring: this terminal plays the phone's wallet with a scripted did:key person. When the page shows a
// two- or four-digit number, type it here to approve; press Enter to ignore the request.
// LOCAL ONLY: a TLS front on 127.0.0.1 with a self-signed certificate made for this run, which only the throwaway browser
// profile trusts (by its public-key pin). No sudo, no hosts file, no system trust store. Ctrl-C stops everything.
// BROWSER_BIN=<a Chromium-family browser> picks the browser; OIDC_BROWSER_PORT (19443) the front's port.
import "./lib/cli.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { Server } from "node:http";
import { createServer as httpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { die } from "./env.js";
import { appPortArg, browserArgs, codeShown, findBrowser, signInRequest, spkiPin, type SignInRequest } from "./lib/demo-browser.js";

const ENV_FILE = ".vta/oidc-lab-env.json";
if (!existsSync(ENV_FILE)) die("the OIDC provider is not set up. Run: npm run up && npm run oidc:up   (docs/two-use-cases.md)");
const cfg = JSON.parse(readFileSync(ENV_FILE, "utf8"));
const issuer = `https://${cfg.issuerHost}`;
const client = cfg.clients["app-1"];
const appHost = new URL(client.redirectUri).host;
const frontPort = Number(process.env.OIDC_BROWSER_PORT ?? 19443);
if (spawnSync("curl", ["-fsS", "-m", "5", "-o", "/dev/null", `http://127.0.0.1:${cfg.port}/health`]).status !== 0)
  die("the provider does not answer. Run: npm run oidc:up");

const lab = (f: string) => import(pathToFileURL(resolve("examples/oidc-sign-in/lab/vti-lab/lab/node", f)).href);
const { persona, walletRun } = await lab("oob.mjs");
const { request } = await lab("http.mjs");
const { createSite, OidcRp } = await import(pathToFileURL(resolve("examples/oidc-sign-in/site.mjs")).href);

const who = process.argv.includes("--as=bob") ? persona("bob (not on the list)", 22) : persona("alice (on the list)", 21);
const device = persona("stand-in phone key", 40);

// The school page, speaking to the provider over loopback (this process does not need to trust the front's certificate).
const target = { port: cfg.port, host: cfg.issuerHost, issuer };
const transport = async (url: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
  const u = new URL(url);
  const r = await request(target, o.method ?? "GET", u.pathname + u.search, { headers: o.headers ?? {}, body: o.body });
  return { status: r.status, headers: r.headers, text: r.text };
};
// --app-port: the app is already running (the developer kit's examples); otherwise the demo school page is started here.
const ownApp = appPortArg(process.argv);
let school: Server | undefined;
if (ownApp === undefined) {
  const site = createSite({ rp: new OidcRp({ issuer, clientId: "app-1", clientSecret: client.secret, redirectUri: client.redirectUri, transport }), secureCookies: true });
  school = await site.listen(0);
}
const schoolPort = ownApp ?? (school!.address() as AddressInfo).port;

// The certificate for this run only.
const dir = mkdtempSync(join(tmpdir(), "starter-demo-browser-"));
const made = spawnSync(
  "openssl",
  ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"),
    "-subj", `/CN=${cfg.issuerHost}`, "-addext", `subjectAltName=DNS:${cfg.issuerHost},DNS:${appHost}`],
  { encoding: "utf8" },
);
if (made.status !== 0) die(`openssl could not make the demo certificate:\n${made.stderr ?? made.error}`);
const cert = readFileSync(join(dir, "cert.pem"), "utf8");

const terminal = createInterface({ input: process.stdin, output: process.stdout });
let asking: AbortController | undefined;
/** One question at a time: a newer sign-in request replaces an unanswered one (the page was reloaded). */
function ask(question: string): Promise<string> {
  asking?.abort();
  asking = new AbortController();
  const { signal } = asking;
  return new Promise((ok) => {
    signal.addEventListener("abort", () => ok(""));
    terminal.question(question, { signal }, ok);
  });
}

async function standInWallet(r: SignInRequest) {
  console.log(`\nSTAND-IN WALLET: the browser asks to sign in. You are ${who.label}.`);
  // Read lazily: the page shows its number only after the wallet has claimed the request.
  const number = {
    then: (ok: (n: string) => void, no: (e: Error) => void) =>
      ask("Type the number the page shows to approve (Enter to ignore): ").then((a) => {
        const n = a.replace(/\s/g, "");
        if (/^\d+$/.test(n)) ok(n);
        else no(new Error("ignored"));
      }),
  };
  try {
    const out = await walletRun(
      { target, issuer, serviceDid: cfg.serviceDid },
      { requestId: r.requestId, number, sessionKey: () => r.sessionKey, approver: who, device, notAfter: Math.floor(Date.now() / 1000) + 3600 },
    );
    console.log(out.stage === "approved" ? "Approved. Look at the browser and press Continue." : `The provider refused at "${out.stage}" (${out.reply?.code ?? out.reply?.status}). Look at the browser.`);
  } catch (e) {
    console.log(`Not approved: ${(e as Error).message}`);
  }
}

const waiting = new Map<string, SignInRequest>();
const front = httpsServer({ key: readFileSync(join(dir, "key.pem")), cert }, (req, res) => {
  const port = req.headers.host === cfg.issuerHost ? cfg.port : req.headers.host === appHost ? schoolPort : 0;
  if (!port) return void res.writeHead(421).end("unknown host");
  const sent: Buffer[] = [];
  const up = httpRequest({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    const answered: Buffer[] = [];
    r.on("data", (d: Buffer) => answered.push(d));
    r.on("end", () => {
      if (port !== cfg.port) return;
      const found = req.method === "POST" ? signInRequest(Buffer.concat(sent).toString(), Buffer.concat(answered).toString()) : undefined;
      if (found) waiting.set(found.requestId, found);
      const shown = waiting.get(codeShown(req.method, req.url, r.statusCode) ?? "");
      if (shown) {
        waiting.delete(shown.requestId);
        void standInWallet(shown);
      }
    });
    r.pipe(res);
  });
  up.on("error", (e) => void res.writeHead(502).end(e.message));
  req.on("data", (d: Buffer) => sent.push(d));
  req.pipe(up);
});

let browser: ChildProcess | undefined;
let stopping = false;
function stop(code = 0): void {
  if (stopping) return;
  stopping = true;
  front.close();
  school?.close();
  // Chrome's helper processes can write to the profile for a moment after the browser has exited: try again a few times.
  const done = (left = 20) => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      if (left > 0) return void setTimeout(done, 250, left - 1);
      console.error(`could not remove the throwaway profile: delete ${dir} by hand`);
    }
    process.exit(code);
  };
  // The browser is still writing its profile until it has exited.
  if (!browser || browser.exitCode !== null || browser.signalCode !== null) return void done();
  browser.once("exit", () => setTimeout(done, 500));
  setTimeout(done, 5000);
  browser.kill();
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
terminal.on("SIGINT", () => stop());

front.on("error", (e) => {
  console.error(`could not listen on 127.0.0.1:${frontPort}: ${e.message}. Set OIDC_BROWSER_PORT to a free port.`);
  stop(1);
});
front.listen(frontPort, "127.0.0.1", () => {
  const args = browserArgs({ profile: join(dir, "profile"), issuerHost: cfg.issuerHost, appHost, frontPort, pin: spkiPin(cert), url: `https://${appHost}/` });
  const bin = findBrowser();
  console.log(`${ownApp === undefined ? "demo school page" : "your app"}: https://${appHost}/  (only in the browser started with the arguments below; Ctrl-C to stop)`);
  if (process.argv.includes("--no-open") || !bin) {
    if (!bin) console.log("No Chromium-family browser found (set BROWSER_BIN). Run one yourself:");
    console.log(`${JSON.stringify(bin ?? "chromium")} ${args.map((a) => `'${a}'`).join(" ")}`);
    return;
  }
  browser = spawn(bin, args, { stdio: "ignore" });
  browser.on("error", (e) => console.error(`could not start ${bin}: ${e.message}`));
  // Its own output is discarded, so say when it dies: a browser that cannot use its sandbox exits at once.
  browser.on("exit", (code, signal) => {
    if (code || (signal && signal !== "SIGTERM")) console.error(`the browser stopped (${signal ?? `exit ${code}`}). Set BROWSER_BIN to another Chromium-family browser, or use --no-open and start one yourself.`);
  });
});
