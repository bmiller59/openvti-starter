import assert from "node:assert/strict";
import { test } from "node:test";
import { HCP_SOURCES, name, phoneAdmins, prepare, retryConnect, RoleHeld, waitForPhone, type Task } from "../lib/hcp-phone.js";

const ADMIN = "did:key:z6Mkadmin", PHONE = "did:peer:2.Vz6Mkphone", OTHER = "did:peer:2.Vz6Mkother";
const err = (code: string) => Object.assign(new Error(code), { code });

/** The VTA's rules for the role as this uses them: one administrator is used unasked, several are not; only the holder changes it. */
function vta(admins: string[], stored?: string) {
  const s = { admins, stored, contexts: new Set<string>(), sources: undefined as unknown, calls: [] as string[] };
  const effective = () => (s.stored && s.admins.includes(s.stored) ? s.stored : s.admins.length === 1 ? s.admins[0] : undefined);
  const as = (me: string): Task => async (type, payload: any) => {
    const t = type.replace("https://trusttasks.org/spec/", "");
    s.calls.push(t);
    if (t === "hcp/management-client/get/0.1") return { source: effective() ? "store" : "none", ...(effective() ? { managementClient: effective() } : {}) };
    if (t === "hcp/management-client/set/0.1") {
      if (!s.admins.includes(payload.did)) throw err("hcp/management-client/set:notEligible");
      if (s.stored && s.stored !== payload.did && !(s.stored === me && payload.replace === true)) throw err("hcp/management-client/set:alreadySet");
      s.stored = payload.did;
      return {};
    }
    if (t === "vta/contexts/create/1.0") { if (s.contexts.has(payload.id)) throw err("conflict"); s.contexts.add(payload.id); return {}; }
    if (t === "hcp/context-sources/set/0.1") { if (effective() !== me) throw err("permissionDenied"); s.sources = payload; return {}; }
    throw new Error(`unexpected ${t}`);
  };
  return { s, as, effective };
}

test("linking a phone: the role is held throughout, the context is set, and the phone ends up with the role", async () => {
  const v = vta([ADMIN]);
  await prepare(v.as(ADMIN), ADMIN);
  v.s.admins.push("did:key:z6Mkcode");
  assert.equal(v.effective(), ADMIN, "a second administrator does not make it ambiguous");
  v.s.admins = [ADMIN, PHONE];
  await name(v.as(ADMIN), PHONE);
  assert.equal(v.effective(), PHONE);
  assert.deepEqual(v.s.sources, HCP_SOURCES);
});

test("a phone linked before this existed (two administrators, nobody named) is repaired; repeating it changes nothing", async () => {
  const v = vta([ADMIN, PHONE]);
  assert.equal(v.effective(), undefined);
  await prepare(v.as(ADMIN), ADMIN);
  await prepare(v.as(ADMIN), ADMIN);
  await name(v.as(ADMIN), PHONE);
  await name(v.as(ADMIN), PHONE);
  assert.equal(v.effective(), PHONE);
});

test("another phone's role is not taken, and nothing is changed", async () => {
  const v = vta([ADMIN, OTHER], OTHER);
  await assert.rejects(prepare(v.as(ADMIN), ADMIN), (e) => e instanceof RoleHeld && e.holder === OTHER);
  assert.deepEqual(v.s.calls, ["hcp/management-client/get/0.1"]);
});

test("a refusal other than an existing context stops it, and an unconfirmed name is an error", async () => {
  await assert.rejects(prepare(async (t) => { if (t.includes("contexts/create")) throw err("permissionDenied"); return {}; }, ADMIN), /permissionDenied/);
  await assert.rejects(name(async () => ({}), PHONE), /still reports nobody/);
});

test("the phone is the did:peer administrator that was not there before; the code it showed is not", async () => {
  const entry = (subject: string, role = "admin") => ({ subject, role, label: "x" });
  const replies = [[entry(ADMIN), entry(OTHER), entry("did:key:z6Mkcode")], [entry(ADMIN), entry(OTHER), entry(PHONE), entry("did:peer:2.member", "member")]];
  let n = 0, t = 0;
  const o = { timeoutMs: 10_000, everyMs: 1000, now: () => t, sleep: async (ms: number) => void (t += ms) };
  assert.equal(await waitForPhone(async () => ({ entries: replies[Math.min(n++, 1)] }), new Set([OTHER]), o), PHONE);
  t = 0;
  assert.equal(await waitForPhone(async () => ({ entries: replies[0] }), new Set([OTHER]), o), undefined);
  assert.equal(t, 10_000, "it gives up at the limit");
  await assert.rejects(waitForPhone(async () => ({ entries: replies[1] }), new Set(), o), /more than one phone/);
  let failed = 0;
  t = 0;
  assert.equal(await waitForPhone(async () => { if (failed++ < 2) throw new Error("fetch failed"); return { entries: replies[1] }; }, new Set([OTHER]), o), PHONE);
  assert.deepEqual(phoneAdmins({ nothing: true }), []);
});

test("connecting is tried again, a bounded number of times, and the last error is the one reported", async () => {
  let n = 0;
  assert.equal(await retryConnect(async () => { if (++n < 3) throw new Error("ENOTFOUND"); return "up"; }, { everyMs: 1 }), "up");
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(retryConnect(async () => { throw new Error(`try ${++n}`); }, { tries: 4, everyMs: 1 }), /try 4/);
});
