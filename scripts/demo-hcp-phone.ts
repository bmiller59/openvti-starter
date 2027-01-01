// Started by `npm run demo:hcp` (not on its own): the stand-in phone for the school sites, against the lab's real VTA.
// STAND-IN, not Keyring: it decides with the VTA's admin did:key, as the kit's lab does.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { consentLines, PHONE_SESSION_MS, renewWallet } from "./lib/demo-hcp.js";

const kit = process.env.KIT_DIR!;
const lab = await import(pathToFileURL(join(kit, "lab/node/lab.mjs")).href);
const TT = (p: string) => `https://trusttasks.org/spec/${p}`;
const PURPOSE = "https://registry.trustoverip.org/dtg/purpose/task-execution/1";
/** Where Keyring files a person's notes, and what the sites ask for: the stand-in must match the real phone. */
const CATEGORY = "general_preferences";
const isConsent = (m: any) => (m?.body?.type ?? m?.type) === TT("task-consent/request/0.1");

const s = lab.stack();
try {
  await fetch(`https://${lab.VTA_HOST}/.well-known/did.jsonl`);
} catch (e) {
  console.error(
    `cannot reach the lab's VTA over TLS: ${(e as { cause?: Error }).cause?.message ?? e}\nThis node binary may be ignoring NODE_EXTRA_CA_CERTS (one with file capabilities does). Run with another node on PATH.`,
  );
  process.exit(1);
}
let wallet = await lab.Wallet.open();
let opened = Date.now();

const decide = async (m: any, decision: "approve" | "deny") => {
  const c = (m.body ?? m).payload;
  const r = await wallet.task(TT("task-consent/decision/0.2"), { challenge: c.challenge, payloadDigest: c.payloadDigest, decision }, "assertionMethod");
  const code = r?.payload?.code;
  console.log(code ? `the VTA refused the decision: ${code} ${r.payload.message ?? ""}` : decision === "approve" ? "approved." : "declined.");
};

// The person's HCP context: where their entries live. Without it the VTA refuses every write (scope-denied).
{
  const made = await wallet.task(TT("vta/contexts/create/1.0"), { id: "general", name: "General" });
  if (made?.payload?.code && !/exists|duplicate|conflict/i.test(JSON.stringify(made.payload))) throw new Error(`could not create the context: ${JSON.stringify(made.payload)}`);
  const set = await wallet.task(TT("hcp/context-sources/set/0.1"), { sources: [{ contextId: "general", prefixes: [], defaultCategory: CATEGORY }] });
  if (set?.payload?.code) throw new Error(`could not set the person's HCP context: ${JSON.stringify(set.payload)}`);
}

// A made-up profile, written once per lab: the sites have something to read.
{
  const seeder = lab.newClient();
  const h = await seeder.requestAccess({ label: "Profile seeder", categories: [CATEGORY], purposes: [PURPOSE], actions: ["read", "write"], target: { vta: s.vtaDid } });
  const m = await wallet.next(isConsent, 30);
  if (!m) throw new Error("the lab VTA sent no consent request for the profile seeder");
  await decide(m, "approve");
  await seeder.waitForGrant(h.id, { timeoutSeconds: 40 });
  seeder.confirm(h.id);
  const held = await seeder.query(h.id, { purpose: PURPOSE });
  if (held.entries.length === 0) {
    for (const value of ["Name: Sam Rivera", "Grade: 10", "Courses: Algebra II (B), English (A)", "Activities: robotics club", "Awards: regional science fair, 2nd place"]) {
      await seeder.createEntry(h.id, { category: CATEGORY, value, purpose: PURPOSE, idempotencyKey: value });
    }
    console.log("seeded a made-up profile (Sam Rivera).");
  }
  await seeder.relinquish(h.id);
  seeder.close();
}

const started = spawnSync("examples/hcp-schools/schools-start.sh", {
  stdio: "inherit",
  env: {
    ...process.env,
    // schools-start.sh runs `node` from PATH: use the one that was just shown to reach the lab.
    PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
    NODE_OPTIONS: `--import ${join(kit, "lab/node/hook.mjs")}`,
    HCP_SITE_ALLOW_PRIVATE: "1",
    SCHOOL_CATEGORIES: CATEGORY,
  },
});
if (started.status !== 0) process.exit(1);

console.log(`
Open http://localhost:8788/ and http://localhost:8789/ and paste this VTA address:

  ${s.vtaDid}

Developer kit examples, from another terminal here: npm run kit:hcp -- typescript   (or python)

This terminal is the phone (a stand-in, not Keyring). y approve, n decline, r revoke the sites' access, q quit.
`);

let pending: any;
let quit = false;
const terminal = createInterface({ input: process.stdin });
const finish = () => (quit = true);
terminal.on("close", finish);
process.on("SIGINT", finish);
process.on("SIGTERM", finish);
let busy = Promise.resolve();
terminal.on("line", (line) => {
  busy = busy.then(async () => {
    const a = line.trim().toLowerCase();
    if (a === "q") return void finish();
    if ((a === "y" || a === "n") && pending) {
      const m = pending;
      pending = undefined;
      return decide(m, a === "y" ? "approve" : "deny");
    }
    if (a === "r") {
      const list = await wallet.task(TT("hcp/grants/list/0.1"), {});
      let n = 0;
      for (const g of list.payload?.grants ?? []) {
        const r = await wallet.task(TT("hcp/grants/revoke/0.1"), { grantId: g.grantId ?? g.id });
        if (!r?.payload?.code) n++;
      }
      return void console.log(`revoked ${n} grant(s).`);
    }
    console.log("y approve, n decline, r revoke, q quit");
  }).catch((e) => console.log(`that failed: ${(e as Error).message}`));
});

while (!quit) {
  if (Date.now() - opened > PHONE_SESSION_MS) {
    // Queued behind any answer being sent. If it fails, the next turn tries again; the VTA's requests wait at the mediator.
    busy = busy.then(async () => {
      wallet = await renewWallet(wallet, () => lab.Wallet.open());
      opened = Date.now();
    }).catch((e) => console.log(`could not reconnect the stand-in phone: ${(e as Error).message}`));
    await busy;
  }
  const m = pending ? undefined : await wallet.next(isConsent, 1);
  if (m) {
    pending = m;
    console.log(`\nPHONE: a consent request\n  ${consentLines((m.body ?? m).payload).join("\n  ")}\napprove? [y/n]`);
  } else await new Promise((r) => setTimeout(r, 300));
}
terminal.close();
wallet.close();
process.exit(0);
