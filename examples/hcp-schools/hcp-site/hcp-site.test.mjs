// node --test examples/hcp-schools/hcp-site/hcp-site.test.mjs
// The demo school site's page, form fill, trace log, request handling and routes, without a library or a network.
// The visit itself, on the developer kit's library and its fake VTA, is native.test.mjs.
// The model that fills the form is a fake too; with no key set, the site never loads the SDK or calls out.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkAnswer, DEFAULT_MODEL, extractFields, formFields, modelCaller, SYSTEM_PROMPT } from "./model-fill.mjs";
import { esc, fill, OPERATOR, renderPage, SITE_NAME } from "./page.mjs";
import { parseTerminalQr, qrSvg } from "./qr.mjs";
import { clean, createTraceLog, STEP, TRACE_CAP, traceSidebar } from "./trace.mjs";
import { createSite, isVtaAddress, netPolicyFromEnv, requestAllowed, schoolRequest } from "./server.mjs";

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

/** A visit on the fake CLI, in a temporary home; `env` sets the fake's mode, `opts` more of createSession's. */
/** A one-scan visit on the fake CLI (`--await-vta`); `seen` collects the arguments it was started with. */
/** Wait until `test(snapshot)` holds, or fail after `ms`. */
async function until(session, ok, ms = 15000) {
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
  const call = async (method, url, body = "", headers = {}) => {
    const req = Object.assign(Readable.from(body ? [body] : []), { method, url, headers: { host: "localhost:8788", ...headers } });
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
  assert.match(first.text, /name="vta"/, "with one scan off the first page asks for the VTA's address");
  assert.doesNotMatch(first.text, /name="how" value="one-scan"/);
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

test("page: one scan is the way in; its code, then its number; Keyring named, not My Agent", () => {
  const idle = renderPage({ phase: "idle", answers: [], refused: [], oneScan: true });
  assert.match(idle, /name="how" value="one-scan"/);
  assert.match(idle, /Fill with Keyring/);
  assert.doesNotMatch(idle, /name="vta"/, "no paste box on the page");
  // With one scan off (the kit has no inbox yet) the page asks for the VTA's address instead, and says nothing of a code.
  const pasteOnly = renderPage({ phase: "idle", answers: [], refused: [], oneScan: false });
  assert.match(pasteOnly, /name="vta"/);
  assert.doesNotMatch(pasteOnly, /name="how" value="one-scan"/);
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

/** A request handler's reply for one request, without a socket. */
async function request(site, method, url, { body = "", headers = {} } = {}) {
  const req = Object.assign(Readable.from(body ? [body] : []), { method, url, headers: { host: "localhost:8788", ...headers } });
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
}

test("site: every request must be addressed to localhost, and a POST must not come from another page", async () => {
  const made = [];
  const site = createSite({
    oneScan: true,
    makeSession: (v) => {
      made.push(v);
      return { start() {}, stop() {}, snapshot: () => ({ phase: "asking", mode: "one-scan", answers: [], refused: [] }) };
    },
  });
  const post = (headers) => request(site, "POST", "/start", { body: "how=one-scan", headers });
  assert.equal((await post({ origin: "https://evil.example.invalid" })).status, 403, "another page's origin");
  assert.equal((await post({ origin: "null" })).status, 403);
  assert.equal((await post({ host: "evil.example.invalid:8788" })).status, 403, "a host name that is not ours");
  assert.equal((await post({ host: "" })).status, 403);
  assert.equal(made.length, 0, "refused POSTs start nothing");
  assert.equal((await request(site, "POST", "/reset", { headers: { origin: "http://evil.example.invalid" } })).status, 403);
  assert.equal((await post({ origin: "http://localhost:8788" })).status, 303, "the page's own origin");
  assert.equal(made.length, 1);
  assert.equal((await request(site, "GET", "/", { headers: { host: "other.example.invalid" } })).status, 403, "GET too");
  assert.equal((await request(site, "GET", "/state.json", { headers: { host: "other.example.invalid:8788" } })).status, 403);
  assert.equal((await request(site, "GET", "/")).status, 200);
  assert.ok(requestAllowed({ host: "127.0.0.1:8789", origin: "http://127.0.0.1:8789" }));
  assert.ok(requestAllowed({ host: "[::1]:8788" }));
  assert.ok(!requestAllowed({ host: "lan.example.invalid:8788" }));
  assert.ok(requestAllowed({ host: "lan.example.invalid:8788" }, ["lan.example.invalid"]), "an allowed name is taken");
});

test("site: /state.json is the current visit's phase and counts, nothing else", async () => {
  const site = createSite({
    oneScan: true,
    makeSession: () => ({
      start() {},
      stop() {},
      snapshot: () => ({
        phase: "approved",
        mode: "one-scan",
        link: "https://link.example.invalid/secret",
        grant: { id: "urn:uuid:grant", until: "x" },
        answers: [{ question: "q", texts: ["Prefers a window seat"] }],
        reads: 1,
        qr: [[1], [0]],
        matchNumber: "1234",
        refused: [],
      }),
    }),
  });
  await request(site, "POST", "/start", { body: "how=one-scan" });
  const got = JSON.parse((await request(site, "GET", "/state.json")).text);
  assert.deepEqual(got, { phase: "approved", reads: 1, answers: 1, qr: "2 rows", matchNumber: "1234", filling: false });
  assert.deepEqual(Object.keys(JSON.parse((await request(createSite({ makeSession() {} }), "GET", "/state.json")).text)).sort(), [
    "answers",
    "filling",
    "matchNumber",
    "phase",
    "qr",
    "reads",
  ]);
});

test("site: Ask to read again asks only this visit's VTA, never an earlier visitor's", async () => {
  const made = [];
  const visit = (vtaDid, vta) => {
    const v = { vtaDid, vta: () => vta, started: false, start() { this.started = true; }, stop() {}, snapshot: () => ({ phase: "ended", mode: "one-scan", answers: [], refused: [] }), askAfterEnd: () => false };
    made.push(v);
    return v;
  };
  const vtas = ["did:webvh:QmFirst:a.example.invalid", "did:webvh:QmSecond:b.example.invalid"];
  const site = createSite({ oneScan: true, makeSession: (v) => visit(v, vtas[made.length]) });
  await request(site, "POST", "/start", { body: "how=one-scan" }); // visitor one
  await request(site, "POST", "/reset"); // ... leaves
  assert.match((await request(site, "POST", "/ask-again-phone")).status.toString(), /303/);
  assert.equal(made.length, 1, "no visit now: nothing to ask again, and the earlier visitor's VTA is not used");
  assert.match((await request(site, "GET", "/")).text, /No earlier visit to ask again/);
  await request(site, "POST", "/start", { body: "how=one-scan" }); // visitor two
  await request(site, "POST", "/ask-again-phone");
  assert.equal(made.length, 3);
  assert.equal(made[2].vtaDid, vtas[1], "asks the current visit's VTA");
});

test("page: a number with markup cannot close the inline script", () => {
  const html = renderPage({ phase: "waiting", mode: "one-scan", answers: [], refused: [], matchNumber: "</script><b>1" });
  const script = html.slice(html.indexOf("var now="));
  assert.ok(!script.slice(0, script.indexOf("setInterval")).includes("</script>"));
  assert.match(script, /\\u003c\/script>/);
});

function readFileSyncText(f) {
  return readFileSync(f, "utf8").trim();
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// --- a returning site keeps its key (HCP_SITE_IDENTITY) -----------------------------------------------------------------

/** A visit's CLI is the fake; `before(home)` runs just before it starts (to stand in for what the real CLI writes). */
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

test("fill: the phrasings a rehearsal missed: grade words, a course with its grade, and no name from a role", () => {
  assert.equal(fill(["I'm a sophomore."]).grade, "10");
  assert.equal(fill(["I am a senior at Round Rock."]).grade, "12");
  const tenth = fill(["I am in tenth grade."]);
  assert.equal(tenth.grade, "10");
  assert.equal(tenth.activities, undefined, "a grade is not an activity");
  assert.equal(fill(["Biology: B+", "Algebra 2: A"]).courses, "Biology (B+), Algebra 2 (A)");
  const role = fill(["Student council treasurer"]);
  assert.equal(role.name, undefined, "a role is not a name");
  // CONTROL: the labelled forms still fill as before, and a label line is never read as a course.
  assert.equal(fill(["Student: Sam Lee"]).name, "Sam Lee");
  assert.equal(fill(["Name: Sam Lee", "Grade: 10"]).courses, undefined);
  assert.equal(fill(["Grade: 10"]).grade, "10");
  assert.equal(fill(["I play soccer."]).activities, "Soccer");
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

test("model fill: the model throws, refuses, or does not answer in time: the rules fill the form", async () => {
  const rules = { name: "Sam", grade: "10" };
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

test("model fill: the form says it is filling while the model reads the notes the first time", () => {
  const base = { phase: "approved", ai: true, answers: [{ question: "q", texts: NOTES }], grant: { until: "2027-01-01T00:00:00Z" } };
  const pending = renderPage({ ...base, pendingKey: JSON.stringify(NOTES) });
  assert.match(pending, /Filling in your form…/);
  assert.doesNotMatch(pending, /\brequired\b/);
  const done = renderPage({ ...base, extracted: { key: JSON.stringify(NOTES), values: { name: "Samantha Reyes" }, sources: { name: NOTES[0] }, by: "model" } });
  assert.match(done, /Check your details/);
  assert.match(done, /"p":false/, "the page reloads when the model's answer lands");
});

// The "What is happening" sidebar (trace.mjs): off unless SCHOOL_TRACE=1; a running log of what the site sees.

/** Every value the fake CLI or the fake model writes that the log must never hold. */
const NEVER_IN_LOG = [
  "did:",
  "link.example.invalid",
  "_from=",
  "urn:uuid",
  "0000000000aa", // the grant id
  "1234", // the match number's digits
  "Maya Alvarez",
  "Plays cello in the youth orchestra",
  "z6Mk",
];

test("trace: the log keeps the newest lines up to its cap; only its own fields; DIDs and links blanked", () => {
  let n = 0;
  const log = createTraceLog({ now: () => new Date(Date.UTC(2026, 11, 8, 12, 0, n++)) });
  for (let i = 0; i < TRACE_CAP + 50; i++) log.add({ from: "site", say: `step ${i}` });
  const lines = log.list();
  assert.equal(TRACE_CAP, 100);
  assert.equal(lines.length, TRACE_CAP);
  assert.equal(lines[0].say, "step 50");
  assert.equal(lines[0].seq, 51);
  assert.equal(lines.at(-1).say, `step ${TRACE_CAP + 49}`);
  log.clear();
  assert.deepEqual(log.list(), []);
  assert.deepEqual(
    clean({ from: "phone", to: "mallory", say: "ask did:webvh:QmX:host.example at https://x.example/t#_from=1", value: "Maya", reported: 1 }),
    { from: "phone", to: "site", say: "ask [address] at [link]", reported: true },
  );
  assert.equal(clean({ say: "x".repeat(1000) }).say.length, 300);
  // The words for each step take counts and field names, never a value.
  assert.equal(STEP.answered({ count: 0 }).say, "Your vault had nothing to share for this question.");
  assert.equal(STEP.answered({ count: 2 }).say, "Your vault answered with 2 notes from your profile.");
  assert.equal(STEP.answered({ count: 1, isError: true }).say, "Your vault refused this question.");
});

test("trace: off by default, the site keeps no log, serves no /trace.json and draws no sidebar", async () => {
  const given = [];
  const fakeSession = (vta, trace) => {
    given.push(trace);
    return { start() {}, stop() {}, vta: () => "did:example:test-vta", snapshot: () => ({ phase: "ended", answers: [], refused: [], ended: { reason: "revoked" } }) };
  };
  const off = createSite({ oneScan: true, makeSession: fakeSession });
  await request(off, "POST", "/start", { body: "how=one-scan" });
  const page = (await request(off, "GET", "/")).text;
  assert.doesNotMatch(page, /What is happening|id="trace"|trace\.json|class="tw"|localStorage/);
  assert.equal((await request(off, "GET", "/trace.json")).status, 404);
  assert.deepEqual(given, [undefined], "the visit gets no log");
  const s = { phase: "idle", answers: [], refused: [] };
  assert.equal(renderPage(s), renderPage(s, {}), "no trace option, the same page");
});

test("trace: on, the page has the sidebar and /trace.json the visit's lines; a new visitor starts a new log", async () => {
  const sessions = [];
  const site = createSite({
    oneScan: true,
    trace: true,
    makeSession: (vta, trace) => {
      const v = {
        trace,
        start() {
          trace.add({ from: "site", say: vta ? "typed" : "one scan" });
        },
        stop() {},
        vta: () => "did:example:test-vta",
        snapshot: () => ({ phase: "ended", answers: [], refused: [], ended: { reason: "revoked" } }),
      };
      sessions.push(v);
      return v;
    },
  });
  assert.deepEqual(JSON.parse((await request(site, "GET", "/trace.json")).text), { lines: [] });
  await request(site, "POST", "/start", { body: "how=one-scan" });
  await request(site, "POST", "/ask-again-phone");
  let lines = JSON.parse((await request(site, "GET", "/trace.json")).text).lines;
  assert.deepEqual(lines.map((l) => l.say), ["one scan", STEP.askAgain().say, "typed"], "Ask to read again continues the log");
  assert.ok(sessions[0].trace === sessions[1].trace);
  const page = (await request(site, "GET", "/")).text;
  assert.match(page, /<aside class="trace show-tech" id="trace"/);
  assert.match(page, /What is happening/);
  assert.match(page, /Hide technical names/, "technical names are shown by default");
  assert.match(page, /width:640px/);
  assert.match(page, /\.trace\.closed\{width:56px\}/);
  assert.match(page, /min-height:150px/);
  assert.match(page, /opacity:\.6/);
  assert.match(page, /hcpTraceHideTech/);
  assert.match(page, /Keyring \(your phone\)/);
  assert.match(page, /Your vault \(VTA\)/);
  assert.match(page, /localStorage/);
  assert.doesNotMatch(page, /did:example/, "the VTA's address is never on the page");
  await request(site, "POST", "/reset");
  lines = JSON.parse((await request(site, "GET", "/trace.json")).text).lines;
  assert.deepEqual(lines, [], "Start a new application clears the log");
});

test("trace: every event has the right technical label, and none for events that send no message", () => {
  const sample = {
    start: [{ mode: "one-scan" }, undefined, undefined],
    startDirect: [{ mode: "direct" }, undefined, undefined],
    confirmed: [{}, undefined, undefined],
    declinedNotes: [{}, "Trust Task", "hcp/grants/relinquish/0.1"],
    codeShown: [{}, "Code flow", "/vti/flow/vta-ask/0.1"],
    phoneSaidYes: [{}, "Keyring message", "keyring/hcp/vta-answer/1.0"],
    requestSent: [{}, "Trust Task", "hcp/grants/request/0.1"],
    approvedOnPhone: [{}, "Trust Task", "task-consent/decision/0.2"],
    granted: [{}, "Trust Task", "hcp/grants/request/0.1#response"],
    asked: [{ question: "q" }, "Trust Task", "hcp/entries/query/0.1"],
    answered: [{ count: 1 }, "Trust Task", "hcp/entries/query/0.1#response"],
    revokedOnPhone: [{}, "Trust Task", "hcp/grants/revoke/0.1"],
    revoked: [{}, "Trust Task", "hcp/grants/revoked/0.1"],
    held: [{}, undefined, undefined],
    formFilled: [{ filled: [], total: 3 }, undefined, undefined],
    readAgain: [{}, undefined, undefined],
    stopped: [{}, undefined, undefined],
    failed: [{}, undefined, undefined],
    notAsked: [{}, undefined, undefined],
    askAgain: [{}, undefined, undefined],
  };
  for (const [name, [args, label, tech]] of Object.entries(sample)) {
    const e = clean(STEP[name.replace("Direct", "")](args));
    assert.equal(e.label, label, `${name} label`);
    assert.equal(e.tech, tech, `${name} tech`);
  }
  assert.equal(clean({ from: "site", say: "x", label: "Trust Task" }).label, undefined, "a label never stands alone");
});

test("trace: the panel is presentation size, technical text is visible by default, and the toggle can hide it", () => {
  const { css, html, script } = traceSidebar([]);
  assert.match(css, /\.trace\{[^}]*width:640px/);
  assert.match(css, /\.trace li\{[^}]*border:2px solid[^}]*padding:20px 22px;min-height:150px/);
  assert.match(css, /\.trace \.say\{[^}]*font-size:26px/);
  assert.match(css, /\.trace \.more\{font-size:20px/);
  assert.match(css, /\.trace \.tech\{font:16px/);
  assert.match(css, /\.trace \.th h2\{font:600 22px/);
  assert.match(css, /\.trace li\.future\{opacity:\.6\}/);
  assert.match(css, /\.trace \.dot\{width:14px;height:14px/);
  assert.match(css, /@media \(max-width:760px\)/, "the stacked narrow layout stays");
  assert.match(html, /class="trace show-tech"/);
  assert.match(html, />Hide technical names</);
  assert.match(script, /get\('hcpTraceHideTech'\)!=='1'/, "on unless the viewer turned it off");
  assert.match(script, /el\('b','tl',l\.label\+':'\)/, "the label is drawn as text before the string");
  assert.match(css, /\.trace \.tech b\{[^}]*color:var\(--t-label\)/);
});

test("trace: a line with markup cannot close the sidebar's script; lines are drawn as text", () => {
  const evil = "</script><img src=x onerror=alert(1)>";
  const page = renderPage({ phase: "idle", answers: [], refused: [] }, { trace: [{ seq: 1, at: "2026-12-08T12:00:00.000Z", from: "site", to: "site", say: evil }] });
  assert.ok(!page.includes(evil));
  assert.match(page, /\\u003c\/script>\\u003cimg/);
  assert.doesNotMatch(page, /innerHTML/, "the sidebar never parses a line as HTML");
});

test("egress: private names stay https; only ALLOW_INSECURE turns on plain http", () => {
  assert.equal(netPolicyFromEnv({}), undefined);
  assert.deepEqual(netPolicyFromEnv({ HCP_SITE_ALLOW_PRIVATE: "1" }), { allowPrivate: true });
  assert.deepEqual(netPolicyFromEnv({ HCP_SITE_ALLOW_INSECURE: "1" }), { allowInsecure: true, allowPrivate: true });
});

test("page: the pasted-address flow never says scan, again, or shows a number that is not there", () => {
  const base = { mode: "paste", answers: [], refused: [], oneScan: false };
  const idle = renderPage({ phase: "idle", answers: [], refused: [], oneScan: false });
  assert.doesNotMatch(idle, /[Ss]can /);
  assert.match(idle, /Enter your VTA&#39;s address/);
  const first = renderPage({ ...base, phase: "waiting" });
  assert.match(first, /We asked to read your profile\. Open/);
  assert.doesNotMatch(first, /profile again|If it asks for a number|····|[Ss]can /);
  const again = renderPage({ ...base, phase: "waiting", again: true, matchNumber: "1234" });
  assert.match(again, /We asked to read your profile again/);
  assert.match(again, /If it asks for a number, type:<\/p><p class="number">1234/);
  assert.match(renderPage({ ...base, phase: "starting" }), /Sending your request/);
  assert.match(idle, /<link rel="icon" href="data:,">/);
});

test("page: the school's sentence is shown to the visitor", () => {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", 'const { renderPage } = await import("./page.mjs"); process.stdout.write(renderPage({ phase: "idle", answers: [], refused: [] }));'], {
    cwd: here,
    env: { ...process.env, SCHOOL_PURPOSE_TEXT: "Transfer enrollment: your name" },
    encoding: "utf8",
  });
  assert.match(r.stdout, /Why we ask: Transfer enrollment: your name\./);
});

test("Ask to read again tells the new visit it is a repeat", async () => {
  const opts = [];
  const site = createSite({ makeSession: (v, _t, o) => (opts.push(o), { vta: () => v, start() {}, stop() {}, snapshot: () => ({ phase: "ended", answers: [], refused: [] }) }) });
  await request(site, "POST", "/start", { body: "vta=did:webvh:QmA:a.example.invalid" });
  await request(site, "POST", "/ask-again-phone");
  assert.deepEqual(opts, [undefined, { again: true }]);
});
