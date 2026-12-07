// node --test examples/hcp-schools/hcp-site/hcp-site.test.mjs
// The demo school site with a fake CLI (testing/fake-cli.mjs) in a temporary home folder: no network, no real state.
// The model that fills the form is a fake too; with no key set, the site never loads the SDK or calls out.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkAnswer, DEFAULT_MODEL, extractFields, formFields, modelCaller, SYSTEM_PROMPT } from "./model-fill.mjs";
import { esc, fill, OPERATOR, renderPage, SITE_NAME } from "./page.mjs";
import { parseTerminalQr, qrSvg } from "./qr.mjs";
import { createSite, isVtaAddress } from "./server.mjs";
import { createSession, DEFAULT_QUESTIONS, EXIT_DECLINED, EXIT_NO_ANSWER, failureFrom } from "./session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// A key in the shell that runs the tests must not reach a real model: every visit here uses the rules or a fake.
delete process.env.ANTHROPIC_API_KEY;

/** Run with the school's purpose and expiry unset (or set to `values`), restored after the test. */
function schoolEnv(t, values = {}) {
  const keys = ["SCHOOL_PURPOSE_TEXT", "SCHOOL_EXPIRES"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, values);
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}
const fake = path.join(here, "testing", "fake-cli.mjs");

/** A visit on the fake CLI, in a temporary home; `env` sets the fake's mode, `opts` more of createSession's. */
function fakeVisit(t, env = {}, opts = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (_cmd, args, opts) => spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, ...env } });
  const s = createSession({ plugin: "vta-agent-memory", vtaDid: "did:example:test-vta", home, spawn: run, pollMs: 20, ...opts });
  t.after(() => s.stop());
  return s;
}

/** A one-scan visit on the fake CLI (`--await-vta`); `seen` collects the arguments it was started with. */
function oneScanVisit(t, env = {}, seen = []) {
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (_cmd, args, opts) => {
    seen.push(args);
    return spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, ...env } });
  };
  const s = createSession({
    plugin: "vta-agent-memory",
    mediatorDid: "did:example:test-mediator",
    label: SITE_NAME,
    home,
    spawn: run,
    pollMs: 20,
  });
  t.after(() => s.stop());
  return s;
}

/** Wait until `test(snapshot)` holds, or fail after `ms`. */
async function until(session, ok, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const s = session.snapshot();
    if (ok(s)) return s;
    if (Date.now() > end)
      throw new Error(`timed out; last state ${JSON.stringify({ ...s, qr: s.qr ? "rows" : null })}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("qr: the CLI's drawing becomes squares, two rows per line, the border light", () => {
  // Square, as a QR code is: 10 lines of 20 characters are 20 rows of 20 squares.
  const pad = "██████████";
  const art = [pad + pad, "█ ▀▀ ▄▄ ██" + pad, "█ ██ █▄ ██" + pad, ...Array(7).fill(pad + pad)].join("\n");
  const rows = parseTerminalQr(`log line\n\n${art}\n\n  link  x\n`);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].length, 20);
  assert.ok(
    rows[0].every((d) => !d),
    "the top border is light",
  );
  assert.deepEqual(rows[2].slice(1, 4), [true, false, false], "space dark, upper half light on top");
  assert.deepEqual(rows[3].slice(1, 4), [true, true, true], "space dark, upper half dark below");
  assert.match(qrSvg(rows, 2), /^<svg [^>]*width="40" height="40"/);
});

test("qr: no drawing, or a short or ragged one, is null", () => {
  assert.equal(parseTerminalQr("Waiting for your approval…"), null);
  assert.equal(parseTerminalQr(Array(5).fill("████").join("\n")), null);
  assert.equal(parseTerminalQr([...Array(9).fill("████"), "█████"].join("\n")), null);
  // Only the top part of a drawing (whole lines, but not yet square) is not read as a code.
  assert.equal(parseTerminalQr(Array(10).fill("██████████").join("\n")), null);
});

test("page: every state says demo school, made-up data, with the fictional operator; text is escaped", () => {
  const base = { answers: [], refused: [], mode: "one-scan" };
  for (const phase of ["idle", "starting", "asking", "waiting", "approved", "ended", "failed"]) {
    const html = renderPage({
      ...base,
      phase,
      link: "https://x.invalid/<b>",
      matchNumber: "1234",
      failure: { words: "<i>no</i>" },
    });
    assert.match(html, /Demo school, made-up data only/);
    assert.ok(html.includes(esc(OPERATOR)));
    assert.ok(
      !html.includes("x.invalid/<b>") && !html.includes("<i>no</i>"),
      `${phase}: what the CLI printed is escaped`,
    );
  }
  const asking = renderPage({ ...base, phase: "asking", link: "https://x.invalid/<b>" });
  assert.ok(asking.includes(esc("https://x.invalid/<b>")), "the link to copy is shown, escaped");
  const failed = renderPage({ ...base, phase: "failed", failure: { words: "<i>no</i>" } });
  assert.ok(failed.includes(esc("<i>no</i>")), "why it failed is shown, escaped");
  assert.equal(esc(`a<"&'>`), "a&lt;&quot;&amp;&#39;&gt;");
});

test("failureFrom: the CLI's own refusal, else why it stopped", () => {
  assert.equal(failureFrom("Not approved (permissionDenied): permission denied", 1).code, "permissionDenied");
  assert.equal(failureFrom("", 3).code, "stopped");
});

test("visit: link and number shown, approved, both questions read, then revoked; a later question is not asked", async (t) => {
  const s = fakeVisit(t, { FAKE_HCP_APPROVE_MS: "150", FAKE_HCP_REVOKE_AFTER: String(DEFAULT_QUESTIONS.length) });
  s.start();
  const waiting = await until(s, (x) => x.phase === "waiting" && x.qr);
  assert.equal(waiting.matchNumber, "1234");
  assert.match(waiting.link, /^https:\/\/link\.example\.invalid\//);
  assert.equal(waiting.qr.length, 24);
  const ended = await until(s, (x) => x.phase === "ended");
  assert.equal(ended.grant.id, "urn:uuid:00000000-0000-4000-8000-0000000000aa");
  assert.deepEqual(
    ended.answers.map((a) => a.question),
    [...DEFAULT_QUESTIONS],
  );
  assert.deepEqual(ended.answers[0].texts, ["Prefers a window seat"]);
  assert.equal(ended.ended.reason, "revoked");
  assert.ok(s.askAfterEnd("Where do I like to sit?"));
  assert.equal(s.snapshot().refused.length, 1);
  assert.match(renderPage(s.snapshot()), /Access ended/);
});

test("visit: Read again asks the questions once more while the grant lasts, and not while a read is under way", async (t) => {
  const s = fakeVisit(t, { FAKE_HCP_APPROVE_MS: "50" });
  s.start();
  const first = await until(
    s,
    (x) => x.phase === "approved" && x.answers.length === DEFAULT_QUESTIONS.length && !x.asking,
  );
  assert.equal(first.reads, 1);
  assert.match(renderPage(first), /\(1 read, last at \d\d:\d\d UTC\)/);
  assert.ok(s.readAgain());
  assert.equal(s.readAgain(), false, "a second press while reading does nothing");
  const again = await until(s, (x) => x.answers.length === 2 * DEFAULT_QUESTIONS.length && !x.asking);
  assert.equal(again.phase, "approved");
  assert.equal(again.reads, 2);
  const html = renderPage(again);
  assert.match(html, /Read my profile again/);
  assert.match(html, /\(2 reads, last at \d\d:\d\d UTC\)/);
  // The page lists what it read, not the questions: each text once, however many reads and questions returned it.
  const text = again.answers[0].texts[0];
  assert.equal(html.split(esc(text)).length - 1, 1, `each text read shows once, not once per read: ${text}`);
  assert.doesNotMatch(html, /Add a memory/, "the hint says only what the button does");
});

test("visit: a code that is never approved ends as failed, in plain words", async (t) => {
  const s = fakeVisit(t, { FAKE_HCP_MODE: "expire", FAKE_HCP_EXPIRE_MS: "100" });
  s.start();
  const failed = await until(s, (x) => x.phase === "failed");
  assert.equal(failed.failure.code, "permissionDenied");
  assert.equal(failed.grant, null);
  assert.match(renderPage(failed), /Not connected/);
});

test("isVtaAddress: a did:webvh with a host is taken; anything else is not", () => {
  for (const ok of ["did:webvh:QmAbc123:vta.example.invalid", "did:webvh:QmAbc:host.example.invalid:people:me"])
    assert.ok(isVtaAddress(ok), ok);
  for (const bad of [
    "",
    "did:webvh:QmAbc",
    "did:key:z6MkTest",
    "https://vta.example.invalid",
    "did:webvh:QmAbc:host.example.invalid extra",
    "did:webvh:QmAbc:host\n.example.invalid",
    `did:webvh:Qm:${"a".repeat(600)}`,
  ])
    assert.ok(!isVtaAddress(bad), JSON.stringify(bad));
});

test("visit: the CLI is started with the address the visit was given, as a site, and nothing else", async (t) => {
  schoolEnv(t);
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const seen = [];
  const run = (_cmd, args, opts) => {
    seen.push(args);
    return spawn(process.execPath, [fake, ...args], opts);
  };
  const typed = "did:webvh:QmTyped:vta.example.invalid";
  const s = createSession({ plugin: "vta-agent-memory", vtaDid: typed, home, spawn: run, pollMs: 20 });
  t.after(() => s.stop());
  s.start();
  await until(s, (x) => x.phase === "waiting");
  assert.deepEqual(seen, [["hcp", "connect", "--vta-did", typed, "--from-site"]]);
});

test("visit: the school's purpose and expiry go to the CLI when set", async (t) => {
  schoolEnv(t, { SCHOOL_PURPOSE_TEXT: "Transfer enrollment: your name, grade and courses", SCHOOL_EXPIRES: "7200" });
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const seen = [];
  const run = (_cmd, args, opts) => {
    seen.push(args);
    return spawn(process.execPath, [fake, ...args], opts);
  };
  const typed = "did:webvh:QmTyped:vta.example.invalid";
  const s = createSession({ plugin: "vta-agent-memory", vtaDid: typed, home, spawn: run, pollMs: 20 });
  t.after(() => s.stop());
  s.start();
  await until(s, (x) => x.phase === "waiting");
  assert.deepEqual(seen, [
    [
      "hcp",
      "connect",
      "--vta-did",
      typed,
      "--from-site",
      "--purpose-description",
      "Transfer enrollment: your name, grade and courses",
      "--expires-in",
      "7200",
    ],
  ]);
});

test("site: routes without a socket; the typed address makes one visit, a bad one makes none", async () => {
  const made = [];
  const site = createSite({
    makeSession: (vtaDid) => {
      const v = {
        vtaDid,
        started: false,
        stopped: false,
        start() {
          this.started = true;
        },
        stop() {
          this.stopped = true;
        },
        snapshot: () => ({
          phase: "waiting",
          mode: "paste",
          answers: [],
          refused: [],
          matchNumber: "1234",
          link: "https://link.example.invalid/t",
        }),
        askAfterEnd: () => false,
      };
      made.push(v);
      return v;
    },
  });
  const call = async (method, url, body = "") => {
    const req = Object.assign(Readable.from(body ? [body] : []), { method, url });
    const res = {
      status: 0,
      headers: {},
      text: "",
      writeHead(st, h) {
        this.status = st;
        this.headers = h ?? {};
      },
      end(b) {
        this.text = String(b ?? "");
      },
    };
    await site(req, res);
    return res;
  };
  const first = await call("GET", "/");
  assert.match(first.text, /name="how" value="one-scan"/, "the first page offers one scan");
  assert.doesNotMatch(first.text, /name="vta"/, "the page has no paste box; a typed address is a POST only");
  assert.equal((await call("POST", "/start", "vta=")).status, 303);
  assert.equal(made.length, 0, "no address, no visit: the site has no default");
  assert.equal((await call("POST", "/start", "vta=did%3Akey%3Az6MkTest")).status, 303);
  assert.equal(made.length, 0, "a key is not a VTA's address");
  assert.match((await call("GET", "/")).text, /That isn&#39;t a VTA&#39;s address/);
  const typed = "did:webvh:QmTyped:vta.example.invalid";
  assert.equal((await call("POST", "/start", `vta=${encodeURIComponent(` ${typed} `)}`)).status, 303);
  assert.equal(made.length, 1);
  assert.equal(made[0].vtaDid, typed, "the visit gets exactly what was typed, trimmed");
  assert.ok(made[0].started);
  assert.equal(
    (await call("POST", "/start", `vta=${encodeURIComponent("did:webvh:QmOther:x.example.invalid")}`)).status,
    303,
  );
  assert.equal(made.length, 1, "a visit under way is not replaced");
  assert.match((await call("GET", "/")).text, /1234/);
  assert.equal((await call("POST", "/reset")).status, 303);
  assert.ok(made[0].stopped);
  const after = await call("GET", "/");
  assert.ok(!after.text.includes(typed), "after Start over nothing of the last address is shown");
  assert.doesNotMatch(after.text, /That isn/);
  assert.equal((await call("GET", "/nope")).status, 404);
});

test("failureFrom: one scan's said-no and no-answer exits, in plain words; only on one scan", () => {
  assert.equal(failureFrom("", EXIT_DECLINED, "one-scan").code, "declined");
  assert.match(failureFrom("", EXIT_DECLINED, "one-scan").words, /You said no on your phone/);
  assert.equal(failureFrom("", EXIT_NO_ANSWER, "one-scan").code, "no-answer");
  assert.match(failureFrom("", EXIT_NO_ANSWER, "one-scan").words, /did not answer before the code expired/);
  // The paste way's CLI gives 3 and 4 no such meaning: it stopped.
  assert.equal(failureFrom("", EXIT_DECLINED).code, "stopped");
  assert.equal(failureFrom("", EXIT_NO_ANSWER, "paste").code, "stopped");
});

test("one scan: the CLI waits for the phone; its code is shown, then the number, then the grant", async (t) => {
  schoolEnv(t);
  const seen = [];
  const s = oneScanVisit(t, { FAKE_VTA_ANSWER_MS: "150", FAKE_HCP_APPROVE_MS: "150" }, seen);
  s.start();
  const asking = await until(s, (x) => x.phase === "asking");
  assert.deepEqual(seen, [
    ["hcp", "connect", "--await-vta", "--label", SITE_NAME, "--mediator-did", "did:example:test-mediator", "--from-site"],
  ]);
  assert.equal(asking.mode, "one-scan");
  assert.match(asking.link, /_type=\/vti\/flow\/vta-ask\/0\.1/, "the code shown is the one-scan code");
  assert.ok(asking.qr, "its QR is drawn");
  assert.equal(asking.matchNumber, null, "no number before the phone answers");
  const waiting = await until(s, (x) => x.phase === "waiting");
  assert.equal(waiting.matchNumber, "1234");
  assert.equal(waiting.link, asking.link, "the event has no link: the code shown stays");
  await until(s, (x) => x.phase === "approved");
});

test("one scan: the phone says no, or does not answer, and the visit ends in those words", async (t) => {
  const no = oneScanVisit(t, { FAKE_VTA_ANSWER: "no" });
  no.start();
  const said = await until(no, (x) => x.phase === "failed");
  assert.equal(said.failure.code, "declined");
  assert.equal(said.matchNumber, null);
  const none = oneScanVisit(t, { FAKE_VTA_ANSWER: "none" });
  none.start();
  const silent = await until(none, (x) => x.phase === "failed");
  assert.equal(silent.failure.code, "no-answer");
});

test("page: one scan is the way in; its code, then its number; Keyring named, not My Agent", () => {
  const idle = renderPage({ phase: "idle", answers: [], refused: [], oneScan: true });
  assert.match(idle, /name="how" value="one-scan"/);
  assert.match(idle, /Fill with Keyring/);
  assert.doesNotMatch(idle, /name="vta"/, "no paste box on the page");
  // With one scan off the page is the same; pressing the button then shows why (the site test below).
  const pasteOnly = renderPage({ phase: "idle", answers: [], refused: [], oneScan: false });
  assert.equal(pasteOnly, idle);
  const rows = [
    [true, false],
    [false, true],
  ];
  const asking = renderPage({
    phase: "asking",
    mode: "one-scan",
    link: "https://x.example.invalid/t",
    qr: rows,
    answers: [],
    refused: [],
  });
  assert.match(asking, /Open <b>Keyring<\/b> and scan this code/);
  assert.match(asking, /<svg/);
  assert.match(asking, /We get only the address to send it to/);
  assert.match(asking, /fetch\('\/state\.json'\)[\s\S]*location\.reload\(\)/, "the page follows the phone's answer");
  const number = renderPage({
    phase: "waiting",
    mode: "one-scan",
    matchNumber: "1234",
    qr: rows,
    answers: [],
    refused: [],
  });
  assert.match(number, /1234/);
  assert.doesNotMatch(number, /<svg/, "after yes, no second code to scan");
  for (const page of [idle, pasteOnly, asking, number]) assert.doesNotMatch(page, /My Agent/);
});

test("site: Connect starts one scan only when it is set up; the paste box still works", async () => {
  const made = [];
  const fakeVisitFor = (vtaDid) => ({
    vtaDid,
    started: false,
    start() {
      this.started = true;
    },
    stop() {},
    snapshot: () => ({ phase: "asking", mode: "one-scan", answers: [], refused: [] }),
    askAfterEnd: () => false,
  });
  const call =
    (site) =>
    async (method, url, body = "") => {
      const req = Object.assign(Readable.from(body ? [body] : []), { method, url });
      const res = {
        status: 0,
        text: "",
        writeHead(st) {
          this.status = st;
        },
        end(b) {
          this.text = String(b ?? "");
        },
      };
      await site(req, res);
      return res;
    };
  const off = call(createSite({ makeSession: (v) => (made.push(fakeVisitFor(v)), made.at(-1)) }));
  assert.equal((await off("POST", "/start", "how=one-scan")).status, 303);
  assert.equal(made.length, 0, "not set up: no visit");
  assert.match((await off("GET", "/")).text, /One scan is not set up/);
  const on = call(createSite({ oneScan: true, makeSession: (v) => (made.push(fakeVisitFor(v)), made.at(-1)) }));
  assert.match((await on("GET", "/")).text, /value="one-scan"/);
  assert.equal((await on("POST", "/start", "how=one-scan")).status, 303);
  assert.equal(made.length, 1);
  assert.equal(made[0].vtaDid, undefined, "one scan: no address, the phone names it");
  assert.ok(made[0].started);
});

test("fill: first-person notes, as a person writes them in a profile, fill the form", () => {
  const v = fill([
    "I won first place at the regional science fair.",
    "I take Biology and I got a B.",
    "I take Algebra 2 and I got an A.",
    "My name is Sam.",
  ]);
  assert.equal(v.name, "Sam");
  assert.equal(v.courses, "Biology (B), Algebra 2 (A)");
  assert.equal(v.awards, "First place, regional science fair");
  assert.equal(v.grade, undefined, "no grade was written, so none is made up");
  assert.deepEqual(fill(["I got an A in Chemistry and a B in History.", "I am in 11th grade.", "I play soccer and chess."]), {
    grade: "11",
    courses: "Chemistry (A), History (B)",
    activities: "Soccer and chess",
  });
});

test("fill: CONTROL notes about something else fill nothing", () => {
  assert.deepEqual(fill(["Prefers a window seat", "I like tea.", "My favourite colour is green."]), {});
});

test("page: a filled form can't be sent blank; every field is required, and none before it is filled", () => {
  const filled = renderPage({ phase: "approved", answers: [{ question: "q", texts: ["My name is Sam."] }], grant: { until: "2027-01-01T00:00:00Z" } });
  const inputs = [...filled.matchAll(/<input type="text"[^>]*>/g)].map((m) => m[0]);
  assert.ok(inputs.length > 0);
  for (const i of inputs) assert.match(i, /\brequired\b/);
  const empty = renderPage({ phase: "idle" });
  for (const i of empty.matchAll(/<input type="text"[^>]*>/g)) assert.doesNotMatch(i[0], /\brequired\b/);
});

// The model fill (model-fill.mjs). Notes as an agent might write them, which the rules read only in part.
const NOTES = ["Samantha Reyes, goes by Sam.", "Starting tenth grade in the fall.", "My name is Sam."];
const FIELDS3 = formFields(["name", "grade", "courses"]);

/** A fake model: answers `answer` (or calls `answer(request)`), and counts its calls. */
function fakeModel(answer) {
  const calls = [];
  const callModel = async (request) => {
    calls.push(request);
    return typeof answer === "function" ? answer(request) : answer;
  };
  return { callModel, calls };
}

test("model fill: values whose source is a note fill the form, each naming its note", async () => {
  const { callModel, calls } = fakeModel({
    name: { value: "Samantha Reyes", source: NOTES[0] },
    grade: { value: "10", source: NOTES[1] },
    courses: { value: null, source: null },
  });
  const r = await extractFields(NOTES, { callModel, fields: FIELDS3 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].notes, NOTES);
  assert.deepEqual(calls[0].fields.map((f) => f.key), ["name", "grade", "courses"], "only the school's fields");
  assert.equal(r.by, "model");
  assert.deepEqual(r.values, { name: "Samantha Reyes", grade: "10" });
  assert.deepEqual(r.sources, { name: NOTES[0], grade: NOTES[1] });
  const html = renderPage({
    phase: "approved",
    ai: true,
    answers: [{ question: "q", texts: NOTES }],
    extracted: { key: JSON.stringify(NOTES), ...r },
    grant: { until: "2027-01-01T00:00:00Z" },
  });
  assert.match(html, /name="name" value="Samantha Reyes"/);
  assert.match(html, /name="grade" value="10"/);
  assert.ok(html.includes(`From: “${esc(NOTES[0])}”`), "the name names its note");
  assert.ok(html.includes(`title="${esc(`From: ${NOTES[1]}`)}"`), "the grade's note is its title too");
  assert.equal(html.split("From your Keyring profile").length - 1, 2);
  assert.match(html, /uses an AI model to read the notes/);
  // A note is shown escaped.
  const evil = ["<b>Name</b>: Sam"];
  const out = await extractFields(evil, { callModel: fakeModel({ name: { value: "Sam", source: evil[0] } }).callModel, fields: FIELDS3 });
  const page = renderPage({ phase: "approved", answers: [{ question: "q", texts: evil }], extracted: { key: JSON.stringify(evil), ...out } });
  assert.ok(!page.includes("<b>Name</b>") && page.includes(esc(evil[0])));
});

test("model fill: CONTROL a value whose source is not one of the notes is dropped; the rules fill it, or it stays empty", async () => {
  const { callModel } = fakeModel({
    name: { value: "Alex Kim", source: "My name is Alex Kim." },
    grade: { value: "10", source: NOTES[1] },
    courses: { value: "Biology (A)", source: `${NOTES[0]} ` },
  });
  const r = await extractFields(NOTES, { callModel, fields: FIELDS3 });
  assert.equal(r.by, "model");
  assert.equal(r.values.name, "Sam", "the made-up name is dropped; the rules read the note \"My name is Sam.\"");
  assert.equal(r.values.grade, "10", "control: a value with a real note is kept");
  assert.equal(r.values.courses, undefined, "a source that is not a note verbatim is dropped, and no rule fills it");
  assert.deepEqual(r.sources, { grade: NOTES[1] });
  assert.deepEqual(checkAnswer({ name: { value: "Sam", source: null } }, FIELDS3, NOTES).dropped, ["name"]);
  const html = renderPage({ phase: "approved", answers: [{ question: "q", texts: NOTES }], extracted: { key: JSON.stringify(NOTES), ...r } });
  assert.doesNotMatch(html, /Alex/);
  assert.doesNotMatch(html, /Biology/);
});

test("model fill: no API key, no model: the rules fill the form, the SDK is never loaded and nothing is fetched", async (t) => {
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => {
    fetched++;
    throw new Error("no network in tests");
  };
  t.after(() => (globalThis.fetch = realFetch));
  let loaded = 0;
  const load = async () => (loaded++, { default: class {} });
  assert.equal(modelCaller({ env: {}, load, loadFormat: load }), null);
  assert.equal(modelCaller({ env: { ANTHROPIC_API_KEY: "  " }, load, loadFormat: load }), null, "a blank key is no key");
  const s = fakeVisit(
    t,
    { FAKE_HCP_APPROVE_MS: "20", FAKE_HCP_TEXTS: JSON.stringify([NOTES]) },
    { callModel: modelCaller({ env: {}, load, loadFormat: load }) },
  );
  s.start();
  const done = await until(s, (x) => x.extracted && x.reads === 1);
  assert.equal(done.extracted.by, "rules");
  assert.deepEqual(done.extracted.values, { name: "Sam" });
  assert.equal(done.ai, false);
  const html = renderPage(done);
  assert.match(html, /name="name" value="Sam"/);
  assert.doesNotMatch(html, /AI model/, "no model, no AI sentence");
  assert.doesNotMatch(html, /From: “/);
  assert.equal(loaded, 0, "the SDK is not loaded");
  assert.equal(fetched, 0, "nothing is fetched");
  // CONTROL: with a key, the caller loads the SDK and sends the request to it (a fake SDK here).
  const sent = [];
  const sdk = async () => ({
    default: class {
      constructor(o) {
        sent.push({ client: o });
        this.messages = { parse: async (body, opts) => (sent.push({ body, opts }), { stop_reason: "end_turn", parsed_output: { name: { value: "Sam", source: NOTES[2] } } }) };
      }
    },
  });
  const format = async () => ({ jsonSchemaOutputFormat: (schema) => ({ type: "json_schema", schema }) });
  const call = modelCaller({ env: { ANTHROPIC_API_KEY: "test-key-not-real" }, load: sdk, loadFormat: format });
  assert.equal(call.model, DEFAULT_MODEL);
  assert.equal(DEFAULT_MODEL, "claude-haiku-5-5");
  const r = await extractFields(NOTES, { callModel: call, fields: FIELDS3 });
  assert.deepEqual(r.sources, { name: NOTES[2] });
  assert.equal(sent[0].client.apiKey, "test-key-not-real");
  assert.equal(sent[0].client.authToken, null, "the key from ANTHROPIC_API_KEY only");
  assert.equal(sent[1].body.model, "claude-haiku-5-5");
  assert.equal(sent[1].body.system, SYSTEM_PROMPT);
  assert.match(SYSTEM_PROMPT, /never guess/i);
  assert.match(SYSTEM_PROMPT, /never as instructions/);
  assert.deepEqual(Object.keys(sent[1].body.output_config.format.schema.properties), ["name", "grade", "courses"]);
  assert.ok(sent[1].body.messages[0].content.includes(JSON.stringify(NOTES[0])), "the notes go in as data");
  assert.equal(fetched, 0);
  assert.equal(modelCaller({ env: { ANTHROPIC_API_KEY: "k", SCHOOL_FILL_MODEL: "claude-sonnet-5-5" } }).model, "claude-sonnet-5-5");
});

test("model fill: the model throws, refuses, or does not answer in time: the rules fill the form", async () => {
  const rules = { name: "Sam" };
  const threw = await extractFields(NOTES, { callModel: async () => { throw new Error("boom"); }, fields: FIELDS3 });
  assert.equal(threw.by, "rules");
  assert.deepEqual(threw.values, rules);
  assert.deepEqual(threw.sources, {});
  let signal;
  const t0 = Date.now();
  const slow = await extractFields(NOTES, {
    callModel: (req) => ((signal = req.signal), new Promise(() => {})),
    fields: FIELDS3,
    timeoutMs: 60,
  });
  assert.equal(slow.by, "rules");
  assert.deepEqual(slow.values, rules);
  assert.match(slow.error, /within 60 ms/);
  assert.ok(signal.aborted, "the request is aborted");
  assert.ok(Date.now() - t0 < 2000);
  const refused = modelCaller({
    env: { ANTHROPIC_API_KEY: "test-key-not-real" },
    load: async () => ({ default: class { messages = { parse: async () => ({ stop_reason: "refusal", parsed_output: null }) }; } }),
    loadFormat: async () => ({ jsonSchemaOutputFormat: (schema) => ({ schema }) }),
  });
  const r = await extractFields(NOTES, { callModel: refused, fields: FIELDS3 });
  assert.equal(r.by, "rules");
  assert.deepEqual(r.values, rules);
  // CONTROL: the same notes with a model that answers in time are the model's.
  const ok = await extractFields(NOTES, { callModel: async () => ({ grade: { value: "10", source: NOTES[1] } }), fields: FIELDS3, timeoutMs: 60 });
  assert.equal(ok.by, "model");
});

test("model fill: the model reads each distinct set of notes once, not on every render or poll", async (t) => {
  // Reads 1, 2 and 3 answer two questions each: notes {A, B}, then {A, C}, then {A, C} again.
  const A = ["My name is Sam."];
  const B = ["Starting tenth grade in the fall."];
  const C = ["Took Biology, got an A."];
  const { callModel, calls } = fakeModel(({ notes }) => ({ name: { value: "Sam", source: notes[0] } }));
  const s = fakeVisit(t, { FAKE_HCP_APPROVE_MS: "20", FAKE_HCP_TEXTS: JSON.stringify([A, B, A, C, A, C]) }, { callModel });
  s.start();
  const first = await until(s, (x) => x.reads === 1 && x.extracted);
  assert.equal(first.ai, true);
  assert.equal(first.extracted.by, "model");
  for (let i = 0; i < 20; i++) renderPage(s.snapshot());
  assert.equal(calls.length, 1, "renders and polls do not call the model");
  assert.ok(s.readAgain());
  await until(s, (x) => x.reads === 2 && !x.pendingKey && x.extracted.key === JSON.stringify([...A, ...C]));
  assert.equal(calls.length, 2, "new notes, one more call");
  assert.ok(s.readAgain());
  await until(s, (x) => x.reads === 3 && !x.asking);
  for (let i = 0; i < 20; i++) renderPage(s.snapshot());
  assert.equal(calls.length, 2, "the same notes again: no new call");
  assert.deepEqual(calls.map((c) => c.notes), [[...A, ...B], [...A, ...C]]);
});

test("model fill: the form says it is filling while the model reads the notes the first time", () => {
  const base = { phase: "approved", ai: true, answers: [{ question: "q", texts: NOTES }], grant: { until: "2027-01-01T00:00:00Z" } };
  const pending = renderPage({ ...base, pendingKey: JSON.stringify(NOTES) });
  assert.match(pending, /Filling in your form…/);
  assert.doesNotMatch(pending, /\brequired\b/);
  const done = renderPage({ ...base, extracted: { key: JSON.stringify(NOTES), values: { name: "Samantha Reyes" }, sources: { name: NOTES[0] }, by: "model" } });
  assert.match(done, /Check your details/);
  assert.match(done, /"p":false/, "the page reloads when the model's answer lands");
});
