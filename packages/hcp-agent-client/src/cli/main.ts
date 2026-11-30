// The HCP demo agent, live: the agent's half of the V0 demo script (hcp-demo-plan "The script", steps 2, 5, 7, 9)
// against a running VTA built with `hcp`, through its mediator, with the person on Keyring (or the stand-in).
//
//   npm run hcp:agent -- --help            (from the starter root; reads .hcp-demo.env there)
//
// Questions come one per line on stdin; the receive loop runs alongside the whole time, so the VTA's
// task-consent/granted doorbell and the revocation notice are handled the moment they arrive.

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { HcpAgentClient } from "../client.js";
import { identityFromSeed } from "../identity.js";
import { connectMediatorLink } from "../link.js";
import { MediatorCarrier } from "../mediator.js";
import { resolveProvider, type DidDocument, type ResolveDid } from "../provider.js";
import { didWebvhResolver } from "../webvh.js";
import { ConfigError, USAGE, resolveConfig, type DemoConfig } from "./config.js";
import { renderQr } from "./qr.js";
import { loadOrCreateSeed } from "./seed.js";
import { DemoSession } from "./session.js";

const out = (line: string): void => void process.stdout.write(`${line}\n`);

function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${ms / 1000} s: ${what}`)), ms))),
  ]);
}

const fetchText = async (url: string): Promise<string | undefined> => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  return r.ok ? await r.text() : undefined;
};

/** The endpoints a DID document's services name, as strings. */
function serviceEndpoints(doc: DidDocument): string[] {
  const found: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") found.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k === "uri" || k === "serviceEndpoint") walk(x);
  };
  for (const s of ((doc as { service?: unknown[] }).service ?? []) as unknown[]) walk((s as { serviceEndpoint?: unknown }).serviceEndpoint);
  return found;
}

async function checkMediatorUrl(config: DemoConfig, resolveDid: ResolveDid): Promise<void> {
  if (config.mediatorUrl === undefined) return;
  if (!config.mediatorDid.startsWith("did:webvh:")) return out(`  mediator URL ${config.mediatorUrl} (not checked: ${config.mediatorDid.split(":")[1]} DID)`);
  try {
    const endpoints = serviceEndpoints(await within(20_000, "resolve the mediator DID", resolveDid(config.mediatorDid)));
    const host = new URL(config.mediatorUrl).host;
    const match = endpoints.some((e) => e.includes(host));
    out(match ? `  mediator URL ${config.mediatorUrl} matches its DID document` : `  WARNING: HCP_MEDIATOR_URL ${config.mediatorUrl} is not in the mediator's DID document (${endpoints.join(", ") || "no services"}); its DID decides the route`);
  } catch (e) {
    out(`  WARNING: could not check HCP_MEDIATOR_URL: ${(e as Error).message}`);
  }
}

/** Questions from stdin until "quit", end of input, or the revocation notice, whichever comes first. */
async function questions(session: DemoSession): Promise<void> {
  const tty = process.stdin.isTTY === true;
  const rl = createInterface({ input: process.stdin, output: tty ? process.stdout : undefined, terminal: tty });
  const lines = rl[Symbol.asyncIterator]();
  const revoked = session.revoked.then(() => "revoked" as const);
  try {
    for (;;) {
      if (tty) rl.setPrompt("ask> "), rl.prompt();
      const next = await Promise.race([lines.next(), revoked]);
      if (next === "revoked" || next.done) return;
      const q = String(next.value).trim();
      if (q === "") continue;
      if (q === "quit" || q === "exit") return;
      await session.answer(q);
      if (session.state === "stopped") return;
    }
  } finally {
    rl.close();
  }
}

async function main(): Promise<number> {
  const root = process.env.INIT_CWD ?? process.cwd();
  let config: DemoConfig | undefined;
  try {
    config = resolveConfig({ argv: process.argv.slice(2), env: process.env, root, readFile: (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } } });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    process.stderr.write(`hcp-agent: ${e.message.split("\n").join("\nhcp-agent: ")}\n\n${USAGE}\n`);
    return 2;
  }
  if (config === undefined) return out(USAGE), 0;

  const { seed, created } = loadOrCreateSeed(config.seedFile);
  const identity = identityFromSeed(seed);
  out("HCP demo agent (deterministic: answers quote the person's own entries, no model)");
  out(`  agent    ${identity.vid}  (${created ? "new seed" : "seed"} ${config.seedFile})`);
  out(`  VTA      ${config.vtaDid}  [${config.sources.HCP_VTA_DID}]`);
  out(`  mediator ${config.mediatorDid}  [${config.sources.HCP_MEDIATOR_DID}]`);
  out(`  asks for ${config.category}, purpose ${config.purpose}`);

  const session = new DemoSession({
    out,
    qr: (text) => renderQr(text, { style: config.qr, invert: config.invertQr }),
    purpose: config.purpose,
    purposeDescription: config.purposeDescription,
    category: config.category,
    maxHoldSeconds: config.maxHoldSeconds,
  });
  const resolveDid = didWebvhResolver(fetchText);
  const provider = (await within(30_000, "resolve the VTA DID", resolveProvider(config.vtaDid, resolveDid))).keys;
  await checkMediatorUrl(config, resolveDid);
  const conn = await within(30_000, "log in to the mediator", connectMediatorLink({ identity, mediatorDid: config.mediatorDid, providerDid: config.vtaDid }));
  const ac = new AbortController();
  let loop: Promise<unknown> = Promise.resolve();
  try {
    const mc = new MediatorCarrier({ identity, mediator: conn.mediator, provider, link: conn.link, onDrop: (r) => out(`  (dropped an inbound frame: ${r})`) });
    const client = new HcpAgentClient({
      identity,
      provider,
      carrier: mc.carrier,
      resolveDid,
      maxHoldSeconds: config.maxHoldSeconds,
      onRevoked: (n) => session.noticeReceived(n),
      onConsentGranted: (n) => session.consentGranted(n),
    });
    session.attach(client);
    await within(30_000, "TSP relationship with the VTA", mc.relate());
    out("  connected: TSP relationship with the VTA, receive loop running");
    loop = mc.run({ onInbound: (m) => client.receive(m), signal: ac.signal }).catch((e) => out(`  receive loop stopped: ${(e as Error).message}`));

    const outcome = await session.pair();
    if (outcome.kind !== "granted") return 1;
    out("Ask a question (one per line; \"quit\" to stop).");
    for (const q of config.ask) {
      await session.answer(q);
      if (session.state !== "granted") break;
    }
    if (session.state === "granted") await questions(session);
    if (session.state === "revoked") await session.afterRevocation();
    return 0;
  } finally {
    ac.abort();
    await within(10_000, "stop the receive loop", loop).catch(() => undefined);
    conn.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`hcp-agent: ${(e as Error)?.message ?? e}\n`);
    process.exit(1);
  },
);
