// Lab helper for the phone examples (oidc-phone, hcp-phone, examples/agent-connect): make your Keyring phone an administrator
// of the lab VTA and, once it has linked, the person's HCP Management Client.
//   npm run agent-connect:link -- <code>            grant the owner code Keyring shows, wait for the phone to finish linking, name it
//   npm run agent-connect:link -- name [did:peer]   only the naming, for a phone that is already linked
//   npm run agent-connect:link -- list              list the ACL entries, newest first
// Runs as the lab admin key from `npm run up` (.vta/admin.json). Lab only: an administrator of a real VTA is not something to hand out like this.
import "./lib/cli.js";
import { VtaClient } from "@starter/vta-client";
import { connectTsp, tspTask } from "@starter/tsp-client";
import { LOCAL_VTA_URL, die, env, loadAdmin, mode, reachable } from "./env.js";
import { aclLines, phoneAdminEntry, phoneDid } from "./lib/agent-connect.js";
import { managementClient, name, phoneAdmins, prepare, retryConnect, RoleHeld, waitForPhone, type Task } from "./lib/hcp-phone.js";
import { readTunnel } from "./lib/compose.js";

/** Keyring asks again every few seconds and finishes on its own; this is how long to wait for the person to be at that screen. */
const LINK_WAIT_MS = 180_000;
const RETRY = "npm run agent-connect:link -- name";

const arg = process.argv[2];
if (!arg) die("usage: npm run agent-connect:link -- <the owner code Keyring shows> | name [did:peer:...] | list");
if (mode() === "farm") die("this helper is for the lab VTA (MODE=local or tunnel).");
const did = arg === "list" || arg === "name" ? undefined : phoneDid(arg);
if (arg !== "list" && arg !== "name" && !did) die("that is not a DID Keyring would show (did:key:z6Mk... or did:peer:...). Copy the whole code from the link screen.");
const baseUrl = (env("VTA_URL") ?? LOCAL_VTA_URL).replace(/\/+$/, "");
const key = loadAdmin();
const admin = await reachable("VTA", baseUrl, () => VtaClient.connect(baseUrl, key));
await reachable("VTA", baseUrl, () => admin.authenticate());
const vtaDid = admin.vtaDid;

// 0.95.0 serves acl/list 0.4; try 0.3 for a VTA that still serves that one.
const listTask = (v: string) => `https://trusttasks.org/spec/acl/list/${v}`;
const list = () => admin.call(listTask("0.4"), {}).catch(() => admin.call(listTask("0.3"), {}));

class NoMediator extends Error {}

/** Run `f` with the lab admin's own TSP connection: the VTA takes the HCP role and context tasks over a mediator only. */
async function overTsp<T>(f: (task: Task) => Promise<T>): Promise<T> {
  const mediatorDid = readTunnel()?.mediatorDid;
  if (!mediatorDid) throw new NoMediator("this stack has no mediator (start it with a tunnel: start:oidc-phone, start:hcp-phone or `npm run up -- --tunnel`)");
  // Only connecting is tried again (a quick tunnel's name can fail to resolve for a moment); a task is sent once.
  const c = await retryConnect(() => connectTsp({ vtaDid, mediatorDid, seed: key.seed }));
  try {
    await c.session.relate(4000).catch(() => {}); // no accept seen: the first task says whether the VTA answers
    return await f((type, payload) => tspTask(c, vtaDid, type, payload));
  } finally {
    c.close();
  }
}

const words = (e: unknown) => {
  const cause = (e as { cause?: Error }).cause?.message;
  return `${(e as Error).message}${cause ? `: ${cause}` : ""}`;
};
const heldHelp = (e: RoleHeld) => `${e.message}. HCP requests go to that phone. To move to this one, start a fresh lab (npm run down, then the start command again).`;

async function nameIt(phone: string): Promise<void> {
  await overTsp(async (task) => {
    if ((await managementClient(task)) !== phone) await prepare(task, key.did);
    await name(task, phone);
  });
  console.log(`this phone now answers HCP requests (the VTA's HCP Management Client): ${phone}`);
}

if (arg === "list") {
  const reply = await list();
  const lines = aclLines(reply);
  console.log(lines.length ? lines.join("\n") : JSON.stringify(reply, null, 2));
} else if (arg === "name") {
  const phones = phoneAdmins(await list()).map((a) => a.subject);
  const asked = process.argv[3];
  if (asked && !phones.includes(asked)) die(`${asked} is not a linked phone (an administrator did:peer) on this VTA. See: npm run agent-connect:link -- list`);
  if (!asked && phones.length !== 1) die(phones.length ? `${phones.length} phones are linked; say which: ${RETRY} <did:peer:...>\n  ${phones.join("\n  ")}` : "no phone has finished linking yet. In Keyring, finish linking, then run this again.");
  const phone = asked ?? phones[0]!;
  try {
    await nameIt(phone);
  } catch (e) {
    die(e instanceof RoleHeld ? heldHelp(e) : `could not name the phone: ${words(e)}`);
  }
} else {
  // Before the grant, so there is never a moment with two administrators and nobody named. Linking goes on without it (signing in
  // needs no HCP): with no mediator, or another phone holding the role, there is nothing to name; after another failure it is tried again below.
  let nameable = true;
  try {
    await overTsp((task) => prepare(task, key.did));
  } catch (e) {
    nameable = !(e instanceof RoleHeld || e instanceof NoMediator);
    console.warn(nameable ? `note: could not prepare the VTA for HCP yet (${words(e)}); trying again once the phone has linked.`
      : `note: the phone will be linked, but not named for HCP requests: ${e instanceof RoleHeld ? heldHelp(e) : words(e)}`);
  }
  const before = new Set(phoneAdmins(await list()).map((a) => a.subject));
  console.log(`granting administrator on the VTA at ${baseUrl} (${vtaDid}) to ${did}`);
  await admin.call("https://trusttasks.org/spec/acl/grant/0.3", { entry: phoneAdminEntry(did!), reason: "phone example: link the phone" });
  console.log(`granted admin to ${did}. Keep Keyring open: it continues by itself within a few seconds.`);
  if (nameable) {
    const phone = did!.startsWith("did:peer:") ? did! : await waitForPhone(list, before, { timeoutMs: LINK_WAIT_MS });
    if (!phone) die(`the phone has not finished linking after ${LINK_WAIT_MS / 60_000} minutes. The grant stands: finish in Keyring, then run: ${RETRY}`);
    await nameIt(phone).catch((e) => die(`the phone is linked, but could not be named for HCP requests: ${e instanceof RoleHeld ? heldHelp(e) : words(e)}\nTry again with: ${RETRY}`));
  }
}
