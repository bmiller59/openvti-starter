// The HCP demo variant: a MODE=tunnel stack whose VTA is built with `hcp`, set up for the Human Context Protocol demo
// (docs/HCP-DEMO.md). One command up, a seeded context, the env file the agent client reads, and the Keyring link steps.
//   npm run hcp:demo -- up [--no-seed]     tunnel stack (no VTC) on the demo's VTA image, [hcp] management_client = the
//                                          kit admin + a Client Operator, then .hcp-demo.env and the seed
//   npm run hcp:demo -- seed [--file f]    tokenless person-declared creates of the demo context (general_preferences)
//   npm run hcp:demo -- env                print .hcp-demo.env
//   npm run hcp:demo -- grant <did>        give a phone's DID an unrestricted admin entry for 1 h (what Keyring's
//                                          enrolment page asks for; scripts/hcp-demo-pnm takes its pnm argv)
//   npm run hcp:demo -- admins             list the VTA's unrestricted admins
//   npm run hcp:demo -- manage <did|phone|kit>   make that DID the [hcp] Management Client and restart the VTA
//                                          (phone = the one admin that is not the kit's: Keyring after it links)
//   npm run hcp:demo -- rehearse [label]   the whole demo with the software stand-in in Keyring's place (needs kit)
//   npm run hcp:demo -- reset              down, then up (a fresh stack: new DIDs, empty hcp_*, seeded; re-link Keyring)
//   npm run hcp:demo -- down               npm run down, and delete .hcp-demo.env
// Settings (shell or .env): VTA_IMAGE (default from pins.hcp-demo.json, vta:hcp-1cb1ab7f), MEDIATOR_IMAGE (default: the
// overlay's mediator, mediator:0.58.0-2142e562), VTC_IMAGE (WITH_VTC=1 only; default the overlay's VTC when it is here),
// HCP_MANAGEMENT_CLIENT (kit | <did>), HCP_CLIENT_OPERATOR_ID / HCP_CLIENT_OPERATOR_NAME (none = unset).
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { VtaClient } from "@starter/vta-client";
import { connectMediatorLink, didWebvhResolver, identityFromSeed, MediatorCarrier, resolveProvider } from "@starter/hcp-agent-client";
import { approveAll, HcpManagementStandin } from "@starter/hcp-mgmt-standin";
import { die, env, loadAdmin } from "./env.js";
import { dc, readTunnel, waitFor200 } from "./lib/compose.js";
import { tunnelUrls } from "./lib/tunnel.js";
import { useImages } from "./lib/images.js";
import {
  DEFAULT_SEED, HCP_DEMO_ENV_FILE, HCP_DEMO_OVERLAY, demoImageProblem, demoImageRefNote, demoUpPlan, demoVtcImage, isPlainDid, manageScript,
  parsePnmGrant, parseSeed, pickPhoneAdmin, pinnedMediatorTag, readDemoEnv, renderDemoEnv, unrestrictedAdmins, type AclEntryLite, type SeedEntry,
} from "./lib/hcp-demo.js";
import { applyPinsOverlay, pins } from "./pins.js";

const ACL_LIST = "https://trusttasks.org/spec/acl/list/0.3";
const ACL_GRANT = "https://trusttasks.org/spec/acl/grant/0.3";
const [sub = "help", ...args] = process.argv.slice(2);
const get = (k: string) => process.env[k] || env(k);
const overlayPins = () => applyPinsOverlay(pins(), JSON.parse(readFileSync(HCP_DEMO_OVERLAY, "utf8")), HCP_DEMO_OVERLAY);
const within = <T>(ms: number, what: string, p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000} s: ${what}`)), ms))]);

function imageLabels(image: string): Record<string, string> | undefined {
  const r = spawnSync("docker", ["image", "inspect", "--format", "{{json .Config.Labels}}", image], { encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0) return undefined;
  try { return JSON.parse(r.stdout.trim()) ?? {}; } catch { return {}; }
}
function demoEnvNow() {
  if (!existsSync(HCP_DEMO_ENV_FILE)) die(`no ${HCP_DEMO_ENV_FILE}: start the demo stack with npm run hcp:demo -- up`);
  try { return readDemoEnv(readFileSync(HCP_DEMO_ENV_FILE, "utf8")); } catch (e) { return die((e as Error).message); }
}
function writeDemoEnv(extra: { managementClient?: string } = {}): void {
  const t = readTunnel();
  const vtaDid = env("VTA_DID");
  if (!t?.mediatorDid || !vtaDid) die("no running MODE=tunnel stack found (.vta/tunnel.json, VTA_DID in .env): npm run hcp:demo -- up");
  const old = existsSync(HCP_DEMO_ENV_FILE) ? readDemoEnv(readFileSync(HCP_DEMO_ENV_FILE, "utf8")) : undefined;
  const mc = extra.managementClient ?? (get("HCP_MANAGEMENT_CLIENT") === "kit" || !get("HCP_MANAGEMENT_CLIENT") ? loadAdmin().did : get("HCP_MANAGEMENT_CLIENT")!);
  const urls = tunnelUrls(t);
  writeFileSync(HCP_DEMO_ENV_FILE, renderDemoEnv({
    HCP_VTA_DID: vtaDid,
    HCP_MEDIATOR_DID: t.mediatorDid,
    HCP_MEDIATOR_URL: urls.mediator,
    HCP_VTA_IMAGE: process.env.VTA_IMAGE ?? old?.HCP_VTA_IMAGE ?? "",
    HCP_MEDIATOR_IMAGE: process.env.MEDIATOR_IMAGE ?? old?.HCP_MEDIATOR_IMAGE ?? "",
    HCP_VTA_URL: urls.vta,
    HCP_MANAGEMENT_CLIENT: mc,
    HCP_CLIENT_OPERATOR_NAME: process.env.HCP_CLIENT_OPERATOR_NAME ?? old?.HCP_CLIENT_OPERATOR_NAME ?? "",
    HCP_CATEGORY: "general_preferences",
    HCP_STARTED_AT: t.startedAt,
  }), { mode: 0o644 });
  console.log(`wrote ${HCP_DEMO_ENV_FILE}`);
}

async function adminClient(): Promise<VtaClient> {
  const url = env("VTA_URL");
  if (!url) die("no VTA_URL in .env: npm run hcp:demo -- up");
  const c = await VtaClient.connect(url, loadAdmin(), undefined, env("VTA_DID"));
  await c.authenticate();
  return c;
}
async function aclEntries(c: VtaClient): Promise<AclEntryLite[]> {
  const out: AclEntryLite[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await c.call<{ entries?: AclEntryLite[]; nextCursor?: string }>(ACL_LIST, cursor ? { cursor } : {});
    out.push(...(r.entries ?? []));
    if (!r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return out;
}

async function seed(entries: readonly SeedEntry[]): Promise<void> {
  const e = demoEnvNow();
  const admin = loadAdmin();
  if (e.HCP_MANAGEMENT_CLIENT && e.HCP_MANAGEMENT_CLIENT !== admin.did) {
    die(`the Management Client is ${e.HCP_MANAGEMENT_CLIENT}, not the kit admin, so the VTA takes person-declared creates only from it. Seed before linking Keyring (npm run hcp:demo -- manage kit, seed, then manage phone), or add the memories in Keyring.`);
  }
  const resolveDid = didWebvhResolver(async (u) => { const r = await fetch(u); return r.ok ? await r.text() : undefined; });
  const provider = (await resolveProvider(e.HCP_VTA_DID, resolveDid)).keys;
  const id = identityFromSeed(admin.seed);
  const conn = await connectMediatorLink({ identity: id, mediatorDid: e.HCP_MEDIATOR_DID, providerDid: e.HCP_VTA_DID });
  try {
    const mc = new MediatorCarrier({ identity: id, mediator: conn.mediator, provider, link: conn.link });
    const person = new HcpManagementStandin({ identity: id, provider, carrier: mc.carrier, policy: approveAll(), resolveDid });
    await within(30_000, "TSP relationship with the VTA", mc.relate());
    for (const s of entries) {
      const r = await within(30_000, "hcp/entries/create", person.createEntry({ text: s.text, categories: s.categories }));
      if (r.kind !== "created") die(`seed: the VTA refused "${s.text}": ${JSON.stringify(r)}`);
      console.log(`seeded: "${s.text}" (${s.categories.join(", ")}), person-declared, subject.id ${r.created?.subjectId ?? "(not answered)"}`);
    }
  } finally {
    conn.close();
  }
}

async function restartVta(): Promise<void> {
  const t = readTunnel();
  if (!t) die("no running MODE=tunnel stack (.vta/tunnel.json)");
  const r = dc("tunnel", false, ["restart", "vta"], { inherit: true });
  if (r.status !== 0) die("docker compose restart vta failed; see docker compose logs vta");
  const url = tunnelUrls(t).vta;
  if (!(await waitFor200(`${url}/health`, 120_000)) || !(await waitFor200(`${url}/.well-known/did.jsonl`, 60_000))) die(`the VTA did not come back at ${url}`);
}
async function manage(target: string): Promise<void> {
  const admin = loadAdmin();
  let did = target;
  if (target === "kit") did = admin.did;
  else if (target === "phone") {
    const c = await adminClient();
    const picked = pickPhoneAdmin(await aclEntries(c), admin.did);
    if ("error" in picked) die(picked.error);
    did = picked.did;
  }
  if (!isPlainDid(did)) die(`not a DID: ${did}`);
  const r = dc("tunnel", false, ["exec", "-T", "vta", "sh", "-c", manageScript(did)]);
  if (r.status !== 0) die(`could not set management_client: ${(r.stderr || r.stdout).trim()}`);
  console.log(`VTA config: ${r.stdout.trim()}\nrestarting the VTA so it reads it (the tunnel and the DIDs stay)...`);
  await restartVta();
  writeDemoEnv({ managementClient: did });
  console.log(`the HCP Management Client is now ${did}${did === admin.did ? " (the kit admin: the stand-in)" : ""}.`);
}

const run = (cmd: string, a: string[], extra: Record<string, string> = {}): number =>
  spawnSync(cmd, a, { stdio: "inherit", env: { ...process.env, ...extra } }).status ?? 1;

async function up(): Promise<void> {
  const plan = demoUpPlan(overlayPins(), get);
  for (const n of plan.notes) console.log(`note: ${n}`);
  const vta = plan.env.VTA_IMAGE;
  const labels = imageLabels(vta);
  const problem = demoImageProblem(vta, labels, overlayPins());
  if (problem) die(problem);
  const refNote = demoImageRefNote(vta, labels, overlayPins());
  if (refNote) console.log(refNote);
  // The mediator is the overlay's (pins.hcp-demo.json), by its ref tag, resolved here so the env file names what up runs.
  // No fallback to mediator:local, which is whatever was built last (often the kit's own pin, not the demo's).
  if (!get("MEDIATOR_IMAGE")) {
    const tag = pinnedMediatorTag(overlayPins());
    if (imageLabels(tag) === undefined) die(`the demo's mediator image ${tag} is not here. Build it: PINS_OVERLAY=${HCP_DEMO_OVERLAY} npm run images:build mediator (docs/HCP-DEMO.md), load it with docker load, or set MEDIATOR_IMAGE.`);
    process.env.MEDIATOR_IMAGE = tag;
  }
  const [med] = useImages(overlayPins(), ["mediator"], { pull: false, quiet: true, get });
  if (!med.ok) die(`no mediator image: ${med.message}`);
  // WITH_VTC=1 (not the demo's default): the overlay's VTC when it is here, else the kit's usual choice.
  if (plan.env.WITH_VTC === "1" && !get("VTC_IMAGE") && imageLabels(demoVtcImage(overlayPins())) !== undefined) process.env.VTC_IMAGE = demoVtcImage(overlayPins());
  const upEnv = { ...plan.env, MEDIATOR_IMAGE: process.env.MEDIATOR_IMAGE!, ...(process.env.VTC_IMAGE ? { VTC_IMAGE: process.env.VTC_IMAGE } : {}) };
  Object.assign(process.env, upEnv);
  console.log(`HCP demo: VTA ${vta}, mediator ${upEnv.MEDIATOR_IMAGE}, management_client ${plan.env.HCP_MANAGEMENT_CLIENT}, operator ${plan.env.HCP_CLIENT_OPERATOR_NAME || "(unset)"}`);
  if (run("npx", ["tsx", "scripts/up.ts", "--tunnel"], upEnv) !== 0) die("npm run up -- --tunnel failed (above). Tear down with npm run hcp:demo -- down.");
  writeDemoEnv();
  if (!args.includes("--no-seed")) await seed(DEFAULT_SEED);
  console.log(`\nThe demo stack is up. ${HCP_DEMO_ENV_FILE}:\n${readFileSync(HCP_DEMO_ENV_FILE, "utf8")}Next: link Keyring, or rehearse with the stand-in (docs/HCP-DEMO.md).`);
}

function down(): void {
  const rc = run("npx", ["tsx", "scripts/up.ts", "down"], { MODE: "tunnel" });
  rmSync(HCP_DEMO_ENV_FILE, { force: true });
  console.log(`deleted ${HCP_DEMO_ENV_FILE}.`);
  if (rc !== 0) process.exit(rc);
}

switch (sub) {
  case "up": await up(); break;
  case "down": down(); break;
  case "reset": down(); console.log("reset: a fresh stack has new DIDs, empty hcp_* and a new subject id for the person; link Keyring again."); await up(); break;
  case "seed": {
    const i = args.indexOf("--file");
    let entries: readonly SeedEntry[] = DEFAULT_SEED;
    if (i >= 0) { try { entries = parseSeed(JSON.parse(readFileSync(args[i + 1] ?? "", "utf8"))); } catch (e) { die(`seed file: ${(e as Error).message}`); } }
    await seed(entries);
    break;
  }
  case "env": process.stdout.write(readFileSync(HCP_DEMO_ENV_FILE, "utf8")); break;
  case "admins": {
    const c = await adminClient();
    for (const e of unrestrictedAdmins(await aclEntries(c))) console.log(`${e.subject}  ${e.label ?? ""}${e.expiresAt ? `  expires ${e.expiresAt}` : ""}${e.subject === loadAdmin().did ? "  (the kit admin)" : ""}`);
    break;
  }
  case "grant": {
    const g = args.length === 1 ? parsePnmGrant(["acl", "create", "--did", args[0]]) : parsePnmGrant(args);
    if ("error" in g) die(g.error);
    const c = await adminClient();
    await c.call(ACL_GRANT, {
      entry: {
        subject: g.did, role: "admin", act: { scope: "all" }, keys: { scope: "all" }, capabilities: { scope: "ceiling" },
        purposes: { scope: "any" }, label: g.label, expiresAt: new Date(Date.now() + g.expiresInMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
      },
      reason: "HCP demo: link Keyring",
    });
    console.log(`granted admin to ${g.did} for ${g.expiresInMs / 60_000} min (label ${g.label}). After Keyring settles on its long-term key: npm run hcp:demo -- manage phone`);
    break;
  }
  case "manage": if (!args[0]) die("manage needs <did>, phone or kit"); await manage(args[0]); break;
  case "rehearse": {
    const e = demoEnvNow();
    if (e.HCP_MANAGEMENT_CLIENT && e.HCP_MANAGEMENT_CLIENT !== loadAdmin().did) die("the stand-in rehearses as the kit admin: npm run hcp:demo -- manage kit first");
    process.exit(run("npx", ["tsx", "scripts/hcp-demo-rehearse.ts", args[0] ?? "rehearsal"]));
  }
  default: die(`unknown command ${sub}. See npm run hcp:demo -- --help`);
}
process.exit(0);
