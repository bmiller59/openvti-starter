// The parts of `npm run demo:browser` that need no provider, so they can be tested: the certificate pin and the throwaway
// browser's arguments, and what the local TLS front reads off the sign-in traffic for the stand-in wallet.
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** Base64 SHA-256 of the certificate's public key, for Chromium's --ignore-certificate-errors-spki-list. */
export function spkiPin(certPem: string): string {
  return createHash("sha256").update(new X509Certificate(certPem).publicKey.export({ type: "spki", format: "der" })).digest("base64");
}

/**
 * Arguments for a browser that sees the demo's two made-up names at the local front and trusts that one certificate.
 * The profile is throwaway (`profile`): nothing changes in the person's own browser, hosts file or trust store.
 */
export function browserArgs(o: { profile: string; issuerHost: string; appHost: string; frontPort: number; pin: string; url: string }): string[] {
  return [
    `--user-data-dir=${o.profile}`,
    `--host-resolver-rules=MAP ${o.issuerHost} 127.0.0.1:${o.frontPort}, MAP ${o.appHost} 127.0.0.1:${o.frontPort}`,
    `--ignore-certificate-errors-spki-list=${o.pin}`,
    "--no-proxy-server",
    "--no-first-run",
    "--no-default-browser-check",
    o.url,
  ];
}

/** A Chromium-family browser (the flags above are Chromium's), or undefined. BROWSER_BIN wins. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, home = homedir(), exists: (f: string) => boolean = existsSync): string | undefined {
  if (env.BROWSER_BIN) return env.BROWSER_BIN;
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) if (exists(join(dir, name))) return join(dir, name);
  }
  const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (exists(mac)) return mac;
  const cache = join(home, ".cache", "ms-playwright");
  if (!exists(cache)) return undefined;
  let builds: string[] = [];
  try {
    builds = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  } catch {
    return undefined;
  }
  return builds.map((d) => join(cache, d, "chrome-linux64", "chrome")).find(exists);
}

/** A sign-in request seen at the front: what a phone would read from the code, and the browser's key it approves. */
export type SignInRequest = { requestId: string; sessionKey: string };

/** The request the provider's page just opened, from the body it posted and the body the provider answered, else undefined. */
export function signInRequest(posted: string, answered: string): SignInRequest | undefined {
  try {
    const sent = JSON.parse(posted), got = JSON.parse(answered);
    if (!/\/spec\/auth\/oob\/request\//.test(String(sent.type))) return undefined;
    const requestId = got?.payload?.requestId;
    return typeof requestId === "string" && typeof sent.issuer === "string" ? { requestId, sessionKey: sent.issuer } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The request whose code image the page has just been sent, else undefined. The stand-in waits for this: the provider
 * serves the image only until a wallet claims the request, so claiming sooner leaves a broken image on the page.
 */
export function codeShown(method: string | undefined, url: string | undefined, status: number | undefined): string | undefined {
  return method === "GET" && status === 200 ? /^\/signin\/qr\/([A-Za-z0-9_-]+)$/.exec(url ?? "")?.[1] : undefined;
}

/** `--app-port=<n>`: the local port of an app to show instead of the demo school page. Throws on anything else after the `=`. */
export function appPortArg(argv: string[]): number | undefined {
  const a = argv.find((x) => x.startsWith("--app-port="));
  if (!a) return undefined;
  const port = Number(a.slice("--app-port=".length));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${a}: not a port number`);
  return port;
}
