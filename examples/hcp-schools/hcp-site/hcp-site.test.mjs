// node --test examples/hcp-schools/hcp-site/hcp-site.test.mjs
// The demo school site with a fake CLI (testing/fake-cli.mjs) in a temporary home folder: no network, no real state.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { esc, OPERATOR, renderPage, SITE_NAME } from "./page.mjs";
import { parseTerminalQr, qrSvg } from "./qr.mjs";
import { createSite, isVtaAddress, requestAllowed, sweepVisits, VISIT_MARKER } from "./server.mjs";
import {
  createSession,
  DEFAULT_QUESTIONS,
  EXIT_DECLINED,
  EXIT_NO_ANSWER,
  failureFrom,
  pluginHasIdentityStore,
} from "./session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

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

/** A visit on the fake CLI, in a temporary home; `env` sets the fake's mode. */
function fakeVisit(t, env = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
  const run = (_cmd, args, opts) => spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, ...env } });
  const s = createSession({ plugin: "vta-agent-memory", vtaDid: "did:example:test-vta", home, spawn: run, pollMs: 20 });
  t.after(() => s.stop());
  // after() hooks run in order: stop the CLI first, then remove its home (retrying if it wrote late).
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return s;
}

/** A one-scan visit on the fake CLI (`--await-vta`); `seen` collects the arguments it was started with. */
function oneScanVisit(t, env = {}, seen = []) {
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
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
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return s;
}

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
    async (method, url, body = "", headers = {}) => {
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
  assert.deepEqual(got, { phase: "approved", reads: 1, answers: 1, qr: "2 rows", matchNumber: "1234" });
  assert.deepEqual(Object.keys(JSON.parse((await request(createSite({ makeSession() {} }), "GET", "/state.json")).text)).sort(), [
    "answers",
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

test("visit: the home folder goes when the CLI ends, the VTA is remembered; stop ends the whole process group", async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // No auto-revoke: the fake would revoke ~100 ms after approving, and the 25 ms poll below could then miss the
  // "approved" phase entirely on a loaded machine. The CLI stays up until stopAndWait ends it.
  const run = (_c, args, opts) =>
    spawn(process.execPath, [fake, ...args], {
      ...opts,
      env: { ...opts.env, FAKE_HCP_GRANDCHILD: path.join(os.tmpdir(), `gc-${process.pid}.pid`) },
    });
  const gcFile = path.join(os.tmpdir(), `gc-${process.pid}.pid`);
  t.after(() => rmSync(gcFile, { force: true }));
  const s = createSession({ plugin: "x", vtaDid: "did:example:test-vta", home, spawn: run, pollMs: 20, cleanHome: true });
  s.start();
  await until(s, (x) => x.phase === "approved");
  assert.ok(existsSync(path.join(home, ".config")), "the keys' folder exists during the visit");
  await s.stopAndWait(2000);
  assert.ok(!existsSync(home), "removed once the CLI exited");
  assert.equal(s.vta(), "did:example:test-vta");
  const gc = Number(readFileSyncText(gcFile).split("\n")[0]);
  // The group got SIGKILL; the orphaned grandchild stays visible to kill(pid, 0) until init reaps it, which can lag.
  for (let i = 0; i < 200 && alive(gc); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(!alive(gc), "the grandchild went with the group");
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

test("sweepVisits: removes leftover marked visit folders and nothing else", () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "hcp-site-sweep-"));
  try {
    mkdirSync(path.join(base, "visit-abc", ".config"), { recursive: true });
    writeFileSync(path.join(base, "visit-abc", ".config", "key"), "x");
    writeFileSync(path.join(base, "visit-abc", VISIT_MARKER), "");
    mkdirSync(path.join(base, "visit-not-ours")); // no marker: not made by this site
    mkdirSync(path.join(base, "keep-me"));
    assert.equal(sweepVisits(base), 1);
    assert.ok(!existsSync(path.join(base, "visit-abc")));
    assert.ok(existsSync(path.join(base, "keep-me")));
    assert.ok(existsSync(path.join(base, "visit-not-ours")), "a visit-* folder without the marker is left alone");
    assert.equal(sweepVisits(path.join(base, "missing")), 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// --- a returning site keeps its key (HCP_SITE_IDENTITY) -----------------------------------------------------------------

/** A visit's CLI is the fake; `before(home)` runs just before it starts (to stand in for what the real CLI writes). */
function identityVisit(t, { identityDir, identityStoreFlag, vtaDid, seen = [], before }) {
  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const run = (_cmd, args, opts) => {
    seen.push(args);
    before?.(home);
    return spawn(process.execPath, [fake, ...args], opts);
  };
  const s = createSession({
    plugin: "vta-agent-memory",
    ...(vtaDid ? { vtaDid } : { mediatorDid: "did:example:mediator", label: SITE_NAME }),
    home,
    spawn: run,
    pollMs: 20,
    cleanHome: true,
    identityDir,
    identityStoreFlag,
  });
  t.after(() => s.stop());
  return { s, home };
}

test("identity: with the CLI's --identity-store, the folder is passed on, for a typed address and for one scan", async (t) => {
  schoolEnv(t);
  const identityDir = path.join(mkdtempSync(path.join(os.tmpdir(), "hcp-site-id-")), "ids");
  t.after(() => rmSync(path.dirname(identityDir), { recursive: true, force: true }));
  for (const vtaDid of ["did:webvh:QmTyped:vta.example.invalid", undefined]) {
    const seen = [];
    const { s } = identityVisit(t, { identityDir, identityStoreFlag: true, vtaDid, seen });
    s.start();
    await until(s, (x) => x.phase === "waiting");
    assert.equal(seen.length, 1);
    const i = seen[0].indexOf("--identity-store");
    assert.ok(i > 0, JSON.stringify(seen[0]));
    assert.equal(seen[0][i + 1], identityDir);
  }
  assert.equal(statSync(identityDir).mode & 0o777, 0o700, "the folder is private to the site");
});

test("identity: without the flag, a typed address's key file is carried out of the visit and back in", async (t) => {
  schoolEnv(t);
  const identityDir = path.join(mkdtempSync(path.join(os.tmpdir(), "hcp-site-id-")), "ids");
  t.after(() => rmSync(path.dirname(identityDir), { recursive: true, force: true }));
  const typed = "did:webvh:QmTyped:vta.example.invalid";
  // Visit 1: the CLI mints a key (stood in for by a file), which the site keeps once the visit ends.
  const first = [];
  const v1 = identityVisit(t, {
    identityDir,
    identityStoreFlag: false,
    vtaDid: typed,
    seen: first,
    before: (home) => writeFileSync(path.join(home, ".config", "vta-agent-memory", "sessions.json"), '{"key":"one"}'),
  });
  v1.s.start();
  await until(v1.s, (x) => x.phase === "waiting");
  assert.ok(!first[0].includes("--identity-store"), "the flag is not passed to a CLI without it");
  await v1.s.stopAndWait();
  const kept = path.join(identityDir, "sessions.json");
  assert.equal(readFileSync(kept, "utf8"), '{"key":"one"}');
  assert.equal(statSync(kept).mode & 0o777, 0o600);
  assert.ok(!existsSync(v1.home), "the visit's own home is still removed");
  // Visit 2 starts with the same file in its home.
  let seenInHome = null;
  const v2 = identityVisit(t, {
    identityDir,
    identityStoreFlag: false,
    vtaDid: typed,
    before: (home) => {
      seenInHome = readFileSync(path.join(home, ".config", "vta-agent-memory", "sessions.json"), "utf8");
    },
  });
  v2.s.start();
  await until(v2.s, (x) => x.phase === "waiting");
  assert.equal(seenInHome, '{"key":"one"}');
});

test("identity: a one-scan visit on a CLI without the flag keeps nothing, and nothing is set without a folder", async (t) => {
  schoolEnv(t);
  const identityDir = path.join(mkdtempSync(path.join(os.tmpdir(), "hcp-site-id-")), "ids");
  t.after(() => rmSync(path.dirname(identityDir), { recursive: true, force: true }));
  const seen = [];
  const { s } = identityVisit(t, {
    identityDir,
    identityStoreFlag: false,
    seen,
    before: (home) => writeFileSync(path.join(home, ".config", "vta-agent-memory", "sessions.json"), '{"key":"x"}'),
  });
  s.start();
  await until(s, (x) => x.phase === "waiting");
  await s.stopAndWait();
  assert.ok(!existsSync(path.join(identityDir, "sessions.json")));
  // No folder: exactly the arguments as before.
  const plain = [];
  const p = identityVisit(t, { vtaDid: "did:webvh:QmTyped:vta.example.invalid", seen: plain });
  p.s.start();
  await until(p.s, (x) => x.phase === "waiting");
  assert.ok(!plain[0].includes("--identity-store"));
});

test("identity: the plugin's help says whether it has --identity-store", () => {
  const help = (stdout, status = 0) => () => ({ status, stdout });
  assert.equal(pluginHasIdentityStore("p", help("Options:\n      --identity-store <DIR>  Keep it\n")), true);
  assert.equal(pluginHasIdentityStore("p", help("Options:\n      --label <NAME>\n")), false);
  assert.equal(pluginHasIdentityStore("p", help("--identity-store", 2)), false);
  assert.equal(pluginHasIdentityStore("p", () => { throw new Error("no such file"); }), false);
});
