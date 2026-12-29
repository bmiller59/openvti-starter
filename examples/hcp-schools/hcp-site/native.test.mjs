// node --test examples/hcp-schools/hcp-site/native.test.mjs
// The demo school site on the developer kit's library (native-session.mjs), against the kit's own fake VTA with a
// simulated phone: connect, confirm, restart (with the sealed store) and revoke, headless. No network, no real VTA,
// mediator or phone. These tests do NOT stand in for the real-phone run (docs/hcp-step-5-run-book.md).
// They need the kit installed (npm install here); without it they skip, so a checkout with no kit still passes.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { createNativeHost } from "../lib/nativeHost.mjs";
import { renderPage } from "./page.mjs";
import { createNativeSession, READ_QUESTION } from "./native-session.mjs";
import { createSite, DEFAULT_PURPOSE_URI, schoolRequest } from "./server.mjs";
import { createTraceLog } from "./trace.mjs";

delete process.env.ANTHROPIC_API_KEY;
const kit = await import("@vta-developer-kit/hcp").catch(() => null);
const fakes = kit ? await import("@vta-developer-kit/hcp/testing") : null;
const { matchNumber } = kit ? await import("@vta-developer-kit/interface") : {};
const skip = kit ? false : "the developer kit is not installed (npm install in examples/hcp-schools)";

const PURPOSE = fakes?.PURPOSE;
const REQUEST = { label: "Round Rock High School", categories: ["travel_preferences"], purposes: [PURPOSE], actions: ["read"] };

/** The kit's virtual clock, but its sleep also yields to the event loop, so a waiting visit does not spin. */
function tickClock() {
  const c = new kit.VirtualClock(fakes.START_MS);
  c.sleep = async (ms) => {
    c.advance(ms / 1000);
    await new Promise((r) => setTimeout(r, 2));
  };
  return c;
}
const dirs = [];
test.after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "hcp-native-"));
  dirs.push(d);
  return d;
};

/** A world that outlives a "restart": one fake VTA, clock, identity and sealed store, and a fresh client over them. */
function world() {
  const clock = tickClock();
  const vta = new fakes.FakeVta(clock);
  const identity = kit.createIdentity(new Uint8Array(32).fill(0x21));
  const dir = tmp();
  const records = () => kit.RecordStore.file(dir).withSealKey(new kit.SealKey(new Uint8Array(32).fill(7)));
  const remembered = new Map();
  const boot = () => fakes.createKit({ vta, clock, identity, records: records() });
  return { clock, vta, identity, dir, remembered, boot };
}
function visit(w, k, opts = {}) {
  const trace = createTraceLog();
  const s = createNativeSession({
    client: k.client,
    request: REQUEST,
    purpose: PURPOSE,
    vtaDid: w.vta.did,
    rememberVta: (d) => w.remembered.set("vta", d),
    matchNumber,
    callModel: null,
    pollMs: 0,
    trace,
    ...opts,
  });
  s.trace = trace;
  return s;
}
async function until(s, ok, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const snap = s.snapshot();
    if (ok(snap)) return snap;
    if (Date.now() > end) throw new Error(`timed out; last ${JSON.stringify({ ...snap, qr: null })}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const idOf = (k) => k.client.connections()[0].id;
const everything = (s, k, w) => JSON.stringify([s.snapshot(), renderPage(s.snapshot(), { trace: s.trace?.list() }), s.trace?.list(), k.client.connections()]);

test("a typed address: the page shows the number the phone will ask for, on the first ask and on asking again", { skip }, async () => {
  const w = world();
  const seen = [];
  for (const again of [false, true]) {
    const k = w.boot();
    const s = visit(w, k, { again });
    await s.start();
    const snap = s.snapshot();
    // What the phone computes, from the request it was sent: its thread and the client that signed it.
    const expected = matchNumber(k.client.threadOf(idOf(k)), w.identity.did);
    assert.match(expected, /^\d{4}$/);
    assert.equal(snap.phase, "waiting");
    assert.equal(snap.matchNumber, expected);
    assert.ok(renderPage(snap).includes(`<p class="number">${expected}</p>`));
    assert.ok(!JSON.stringify(s.trace.list()).includes(expected), "the sidebar never holds the digits");
    seen.push(k.client.threadOf(idOf(k)));
    s.stop();
  }
  assert.notEqual(seen[0], seen[1], "asking again is a new request, with its own number");
  assert.throws(() => visit(w, w.boot(), { matchNumber: undefined }), /matchNumber/);
});

test("connect, then confirm: what arrived is shown and unused until the visitor confirms", { skip }, async () => {
  const w = world();
  const k = w.boot();
  const s = visit(w, k);
  await s.start();
  assert.equal(s.snapshot().phase, "waiting");
  await k.provider.decide(idOf(k), "approve");
  const arrived = await until(s, (x) => x.phase === "arrived");
  assert.equal(arrived.reads, 1);
  assert.deepEqual(arrived.answers[0].texts, ["Prefers aisle seats and early-morning flights.", "Avoids overnight layovers."]);
  assert.equal(arrived.answers[0].question, READ_QUESTION);
  assert.equal(arrived.confirmed, false);
  // Shown as it is; nothing used: no form values, no model call, no write allowed.
  assert.equal(arrived.extracted, null);
  assert.equal(arrived.pendingKey, null);
  const page = renderPage(arrived);
  assert.match(page, /Prefers aisle seats/);
  assert.match(page, /action="\/confirm"/);
  assert.match(page, /We have not used it/);
  assert.equal(k.client.connections()[0].confirmed, false);
  await assert.rejects(
    k.client.createEntry(idOf(k), { category: "travel_preferences", value: "x", purpose: PURPOSE, idempotencyKey: "k1" }),
    (e) => e.code === "not-connected" && e.reason === "unconfirmed",
  );
  assert.equal(w.vta.writes, 0);
  // The visitor confirms: only now is it used.
  assert.equal(await s.confirm(), true);
  const done = await until(s, (x) => x.phase === "approved" && x.extracted);
  assert.equal(done.confirmed, true);
  assert.equal(done.reads, 2);
  assert.equal(k.client.connections()[0].confirmed, true);
  assert.equal(done.extracted.by, "rules");
  assert.match(renderPage(done), /Check your details/);
  assert.equal(await s.confirm(), false, "a second confirm is a no-op");
  s.stop();
  k.client.close();
});

test("the school's own request, with its sentence set, reaches the VTA (the kit refuses a sentence as a purpose)", { skip }, async () => {
  const w = world();
  const k = w.boot();
  const { purpose, request } = schoolRequest({ SCHOOL_PURPOSE_TEXT: "Transfer enrollment: your name, grade and courses" });
  const s = visit(w, k, { request: { ...request, categories: ["travel_preferences"] }, purpose });
  await s.start();
  assert.equal(s.snapshot().phase, "waiting", JSON.stringify(s.snapshot().failure));
  s.stop();
  k.client.close();
});

test("a wrong 'this is not mine': the visitor declines and the grant is given back, nothing kept", { skip }, async () => {
  const w = world();
  const k = w.boot();
  const s = visit(w, k);
  await s.start();
  await k.provider.decide(idOf(k), "approve");
  await until(s, (x) => x.phase === "arrived");
  assert.equal(await s.decline(), true);
  const x = s.snapshot();
  assert.equal(x.phase, "ended");
  assert.equal(x.ended.reason, "relinquished");
  assert.deepEqual(x.answers, []);
  assert.equal(x.extracted, null);
  assert.match(renderPage(x), /You gave the access back/);
  assert.equal(k.client.connections()[0].state, "ended");
  assert.equal(w.remembered.size, 1, "the VTA was remembered when the grant arrived");
  s.stop();
  k.client.close();
});

test("a no, a wrong number and a request that is never answered each end with no grant and nothing read", { skip }, async () => {
  for (const [decision, code] of [["decline", "declined"], ["deny", "denied"]]) {
    const w = world();
    const k = w.boot();
    const s = visit(w, k);
    await s.start();
    await k.provider.decide(idOf(k), decision);
    const x = await until(s, (v) => v.phase === "failed");
    assert.equal(x.failure.code, code);
    assert.deepEqual(x.answers, []);
    assert.equal(x.grant, null);
    assert.equal(w.remembered.size, 0);
    assert.equal(w.vta.issuedTokens().length, 0);
    s.stop();
    k.client.close();
  }
  // Never answered: the hold runs out.
  const w = world();
  const k = w.boot();
  const s = visit(w, k);
  await s.start();
  await k.provider.advance(10 * 60);
  const x = await until(s, (v) => v.phase === "failed");
  assert.equal(x.failure.code, "expired");
  s.stop();
  k.client.close();
});

test("restart: a new client over the sealed store takes the confirmed grant back, with no second request", { skip }, async () => {
  const w = world();
  const k1 = w.boot();
  const s1 = visit(w, k1);
  await s1.start();
  await k1.provider.decide(idOf(k1), "approve");
  await until(s1, (x) => x.phase === "arrived");
  await s1.confirm();
  await until(s1, (x) => x.phase === "approved" && x.extracted);
  const id = idOf(k1);
  s1.stop();
  k1.client.close(); // the process ends; the grant stays in the store
  assert.equal(w.vta.grants.length, 1);
  assert.equal(w.remembered.get("vta"), w.vta.did);

  const k2 = w.boot();
  assert.deepEqual(k2.client.connections(), [], "nothing is served before the store is read");
  const s2 = visit(w, k2, { vtaDid: w.remembered.get("vta") });
  assert.equal(await s2.resume(w.remembered.get("vta")), true);
  const x = s2.snapshot();
  assert.equal(x.phase, "approved", "the visitor's confirmation is kept");
  assert.equal(x.confirmed, true);
  assert.equal(x.reads, 1);
  assert.equal(x.answers[0].texts.length, 2);
  assert.equal(k2.client.connections()[0].id, id, "the same handle");
  assert.equal(w.vta.grants.length, 1, "no second grant was asked for");
  await until(s2, (v) => v.extracted);
  s2.stop();
  k2.client.close();
});

test("restart: a grant that arrived but was not confirmed comes back unconfirmed, still waiting for the visitor", { skip }, async () => {
  const w = world();
  const k1 = w.boot();
  const s1 = visit(w, k1);
  await s1.start();
  await k1.provider.decide(idOf(k1), "approve");
  await until(s1, (x) => x.phase === "arrived");
  s1.stop();
  k1.client.close();
  const k2 = w.boot();
  const s2 = visit(w, k2);
  assert.equal(await s2.resume(w.vta.did), true);
  const x = s2.snapshot();
  assert.equal(x.phase, "arrived");
  assert.equal(x.confirmed, false);
  assert.equal(x.extracted, null);
  s2.stop();
  k2.client.close();
});

test("restart: with nothing kept there is nothing to take back, and an expired grant is shown as run out", { skip }, async () => {
  const w = world();
  assert.equal(await visit(w, w.boot()).resume(w.vta.did), false);
  const k1 = w.boot();
  const s1 = visit(w, k1);
  await s1.start();
  await k1.provider.decide(idOf(k1), "approve");
  await until(s1, (x) => x.phase === "arrived");
  s1.stop();
  k1.client.close();
  w.clock.advance(5 * 3600);
  const late = visit(w, w.boot());
  assert.equal(await late.resume(w.vta.did), true);
  assert.equal(late.snapshot().phase, "ended", "a temporary grant past its end is not restored: the page says it ran out");
  assert.equal(late.snapshot().ended.reason, "expired");
  assert.equal(late.snapshot().answers.length, 0);
});

test("revoke: the phone revokes and the site shows access ended, asks no more and keeps no grant", { skip }, async () => {
  const w = world();
  const k = w.boot();
  const s = visit(w, k);
  await s.start();
  await k.provider.decide(idOf(k), "approve");
  await until(s, (x) => x.phase === "arrived");
  await s.confirm();
  await until(s, (x) => x.phase === "approved" && x.extracted);
  await k.provider.revoke(idOf(k));
  await s.check();
  const x = await until(s, (v) => v.phase === "ended");
  assert.equal(x.ended.reason, "revoked");
  assert.match(renderPage(x), /You ended .* access/);
  assert.equal(s.readAgain(), false);
  assert.equal(s.askAfterEnd("anything"), true);
  assert.equal(s.snapshot().refused.length, 1);
  const before = w.vta.received.length;
  await assert.rejects(k.client.query(idOf(k), { purpose: PURPOSE }), (e) => ["revoked", "not-connected"].includes(e.code));
  assert.equal(w.vta.received.length, before, "an ended connection sends nothing");
  s.stop();
  k.client.close();
});

test("revoke while the site was down: the restart shows access ended at the first check", { skip }, async () => {
  const w = world();
  const k1 = w.boot();
  const s1 = visit(w, k1);
  await s1.start();
  await k1.provider.decide(idOf(k1), "approve");
  await until(s1, (x) => x.phase === "arrived");
  await s1.confirm();
  await until(s1, (x) => x.phase === "approved" && x.extracted);
  const thread = k1.client.threadOf(idOf(k1));
  s1.stop();
  k1.client.close();
  await w.vta.revoke(thread);
  const k2 = w.boot();
  const s2 = visit(w, k2);
  await s2.resume(w.vta.did);
  const x = s2.snapshot();
  assert.equal(x.phase, "ended");
  assert.equal(x.ended.reason, "revoked");
  assert.deepEqual(x.answers.length, 0, "nothing was read under a revoked grant");
  s2.stop();
  k2.client.close();
});

test("the grant expires: the page says the access ran out", { skip }, async () => {
  const w = world();
  const k = w.boot();
  const s = visit(w, k);
  await s.start();
  await k.provider.decide(idOf(k), "approve");
  await until(s, (x) => x.phase === "arrived");
  await k.provider.advance(5 * 3600);
  await s.check();
  const x = await until(s, (v) => v.phase === "ended");
  assert.equal(x.ended.reason, "expired");
  assert.match(renderPage(x), /has run out/);
  s.stop();
  k.client.close();
});

test("no token reaches the page, the state, the trace or an error; nothing is read before the grant", { skip }, async () => {
  const w = world();
  const k = w.boot();
  const s = visit(w, k);
  await s.start();
  assert.equal(w.vta.received.some((d) => /entries\/query/.test(d.type)), false, "no read before the grant");
  await k.provider.decide(idOf(k), "approve");
  await until(s, (x) => x.phase === "arrived");
  await s.confirm();
  await until(s, (x) => x.phase === "approved" && x.extracted);
  await k.provider.revoke(idOf(k));
  await s.check();
  await until(s, (v) => v.phase === "ended");
  const all = everything(s, k, w);
  const tokens = w.vta.issuedTokens();
  assert.ok(tokens.length > 0);
  for (const t of tokens) assert.ok(!all.includes(t), "a token is in the output");
  assert.ok(!/did:[a-z]+:\S+/.test(JSON.stringify(s.trace.list())), "the trace names no DID");
  const sessions = readFileSync(path.join(w.dir, "sessions.json"), "utf8");
  for (const t of tokens) assert.ok(!sessions.includes(t), "a token is in the store in the clear");
  s.stop();
  k.client.close();
});

test("one scan: the code is shown, the phone answers, then the same arrive-and-confirm; a no ends it", { skip }, async () => {
  for (const decision of ["yes", "no"]) {
    const w = world();
    const k = w.boot();
    const inbox = new fakes.ScriptedInbox();
    let id = "";
    const startScan = async (request) => {
      const scan = await kit.startConnectScan(k.client, {
        request,
        mediator: "did:web:site-mediator.example.com",
        openInbox: () => inbox,
      });
      id = scan.threadId.replace("urn:uuid:", "");
      return scan;
    };
    const s = visit(w, k, { vtaDid: undefined, startScan, qr: () => [[true, false], [false, true]] });
    await s.start();
    const asking = s.snapshot();
    assert.equal(asking.phase, "asking");
    assert.match(asking.link, /^https:\/\//);
    assert.ok(asking.qr);
    inbox.deliver({ type: kit.LEGACY_ANSWER_TYPE, body: { id, vtaDid: w.vta.did, decision } });
    if (decision === "no") {
      const x = await until(s, (v) => v.phase === "failed");
      assert.equal(x.failure.code, "declined");
      assert.equal(w.vta.grants.length, 0);
    } else {
      await until(s, (v) => v.phase === "waiting");
      assert.match(s.snapshot().matchNumber, /^\d{4}$/);
      await k.provider.decide(idOf(k), "approve");
      const x = await until(s, (v) => v.phase === "arrived");
      assert.equal(x.extracted, null);
      await s.confirm();
      await until(s, (v) => v.phase === "approved");
    }
    s.stop();
    k.client.close();
  }
});

test("the model reads the notes once per distinct set, and only after the visitor confirms", { skip }, async () => {
  const w = world();
  const k = w.boot();
  const calls = [];
  const callModel = async ({ notes }) => (calls.push(notes), { name: { value: "Sam", source: notes[0] } });
  const s = visit(w, k, { callModel });
  await s.start();
  await k.provider.decide(idOf(k), "approve");
  await until(s, (x) => x.phase === "arrived");
  for (let i = 0; i < 20; i++) renderPage(s.snapshot());
  assert.equal(calls.length, 0, "nothing goes to a model before the confirm");
  await s.confirm();
  const done = await until(s, (x) => x.extracted);
  assert.equal(done.extracted.by, "model");
  for (let i = 0; i < 20; i++) renderPage(s.snapshot());
  assert.equal(calls.length, 1);
  s.readAgain();
  await until(s, (x) => x.reads === 3 && !x.asking);
  assert.equal(calls.length, 1, "the same notes again: no new call");
  s.stop();
  k.client.close();
});

test("the site: /confirm and /decline reach the visit, and a restart is taken back before the first request", async () => {
  const log = [];
  const session = {
    start: async () => {},
    stop() {},
    snapshot: () => ({ phase: "arrived", mode: "paste", answers: [], refused: [] }),
    confirm: async () => log.push("confirm"),
    decline: async () => log.push("decline"),
  };
  const resumed = { ...session, snapshot: () => ({ phase: "approved", mode: "paste", answers: [], refused: [], confirmed: true }) };
  const site = createSite({ makeSession: () => session, resumeSession: async () => resumed });
  const call = async (method, url) => {
    const req = Object.assign(Readable.from([]), { method, url, headers: { host: "localhost:8788" } });
    const res = { status: 0, text: "", writeHead(s) { this.status = s; }, end(b) { this.text = String(b ?? ""); } };
    await site(req, res);
    return res;
  };
  assert.equal(await site.restore(), true);
  assert.match((await call("GET", "/")).text, /Check your details|Filling in your form/);
  const typed = "did:webvh:QmTyped:vta.example.invalid";
  await call("POST", "/start");
  assert.equal((await call("POST", "/confirm")).status, 303);
  assert.equal((await call("POST", "/decline")).status, 303);
  assert.deepEqual(log, ["confirm", "decline"]);
  assert.ok(typed);
});

test("the school's request says who asks and why", () => {
  const env = { SCHOOL_NAME: "Riverside STEM Academy", SCHOOL_PURPOSE_URI: "urn:example:p", SCHOOL_PURPOSE_TEXT: "Summer program application" };
  const { request } = schoolRequest(env);
  assert.deepEqual(request.purposeDescriptions, { "urn:example:p": "Summer program application" });
  assert.deepEqual(request.requestingParty, {
    type: "organization",
    id: "urn:openvti-starter:school:riverside-stem-academy",
    name: "Riverside STEM Academy",
  });
  assert.equal(request.label, "Riverside STEM Academy");
  assert.equal("purposeDescriptions" in schoolRequest({}).request, false);
});

test("the school's request: its purpose and categories come from the environment, read only", () => {
  const r = schoolRequest({ SCHOOL_PURPOSE_TEXT: "Transfer enrollment: your name, grade and courses", SCHOOL_CATEGORIES: "profile, courses" });
  assert.deepEqual(r.request.purposes, [r.purpose]);
  assert.equal(r.purpose, DEFAULT_PURPOSE_URI, "the code sent is a URI; the sentence is its description");
  assert.equal(schoolRequest({ SCHOOL_PURPOSE_URI: "https://example.org/purpose/1" }).purpose, "https://example.org/purpose/1");
  assert.throws(() => schoolRequest({ SCHOOL_PURPOSE_URI: "to fill a form" }), /must be a URI/);
  assert.deepEqual(r.request.categories, ["profile", "courses"]);
  assert.deepEqual(r.request.actions, ["read"]);
  assert.deepEqual(schoolRequest({}).request.categories, ["general_preferences"], "what Keyring files notes under");
});

test("the host: the client's key, seal key and records are made once, private, and kept across a restart", { skip }, async () => {
  const dir = path.join(tmp(), "id");
  const resolver = { resolve: async () => ({ didDocument: {} }) };
  const a = createNativeHost({ kit, dir, resolver });
  const b = createNativeHost({ kit, dir, resolver });
  assert.equal(a.identity.did, b.identity.did, "a returning site is the same client");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const f of ["identity.seed", "seal.key"]) assert.equal(statSync(path.join(dir, f)).mode & 0o777, 0o600);
  assert.equal(a.lastVta(), null);
  a.rememberVta("did:webvh:QmTyped:vta.example.invalid");
  assert.equal(b.lastVta(), "did:webvh:QmTyped:vta.example.invalid");
  assert.ok(!readFileSync(path.join(dir, "sessions.json"), "utf8").includes("QmTyped"), "the VTA's address is sealed too");
  b.forgetVta();
  assert.equal(a.lastVta(), null);
  a.client.close();
  b.client.close();
});
