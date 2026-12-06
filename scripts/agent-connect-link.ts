// Lab helper for examples/agent-connect: make your Keyring phone an administrator of the lab VTA, and find its DID.
//   npm run agent-connect:link -- <code>   grant the code Keyring's link screen shows ("Send this code to your agent's admin")
//   npm run agent-connect:link -- list     list the ACL entries: after linking, the phone's long-term DID is the newest admin
// Runs as the lab admin key from `npm run up` (.vta/admin.json). Lab only: an administrator of a real VTA is not something to hand out like this.
import "./lib/cli.js";
import { VtaClient } from "@starter/vta-client";
import { LOCAL_VTA_URL, die, env, loadAdmin, mode, reachable } from "./env.js";
import { aclLines, phoneAdminEntry, phoneDid } from "./lib/agent-connect.js";

const arg = process.argv[2];
if (!arg) die("usage: npm run agent-connect:link -- <code from Keyring's link screen> | list");
if (mode() === "farm") die("this helper is for the lab VTA (MODE=local or tunnel).");
const baseUrl = (process.env.VTA_URL ?? env("VTA_URL") ?? LOCAL_VTA_URL).replace(/\/+$/, "");
const admin = await reachable("VTA", baseUrl, () => VtaClient.connect(baseUrl, loadAdmin()));
await reachable("VTA", baseUrl, () => admin.authenticate());

if (arg === "list") {
  // 0.95.0 serves acl/list 0.4; try 0.3 for a VTA that still serves that one.
  const listTask = (v: string) => `https://trusttasks.org/spec/acl/list/${v}`;
  const reply = await admin.call(listTask("0.4"), {}).catch(() => admin.call(listTask("0.3"), {}));
  const lines = aclLines(reply);
  console.log(lines.length ? lines.join("\n") : JSON.stringify(reply, null, 2));
} else {
  const did = phoneDid(arg);
  if (!did) die("that is not a DID Keyring would show (did:key:z6Mk... or did:peer:...). Copy the whole code from the link screen.");
  console.log(`granting administrator on the VTA at ${baseUrl} (${admin.vtaDid}) to ${did}`);
  await admin.call("https://trusttasks.org/spec/acl/grant/0.3", { entry: phoneAdminEntry(did), reason: "agent-connect example: link the phone" });
  console.log(`granted admin to ${did}. In Keyring, finish linking; then run: npm run agent-connect:link -- list`);
}
