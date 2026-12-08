/**
 * One visit to a demo school site: `vta-agent-memory hcp connect` run as a child process in its own home folder, read
 * as it goes. That process is the HCP client for the visit; the site only shows what it reports. Made-up data only.
 *
 * What it reads (the CLI's output, lib/hcpCli.mjs):
 * - $HOME/.config/vta-agent-memory/hcp-events.jsonl: `link-shown` (link, matchNumber, threadId), `held`, `granted`,
 *   `asked`, `revoked`;
 * - stderr: the QR drawing (qr.mjs), `Approved. Grant <id> until <time>.`, and `Not approved (<code>)` when it ends
 *   without a grant;
 * - stdout: one JSON line per answer, and `{"stopped": "revoked"}` when the person revokes, after which it exits.
 * Questions go in on stdin, one per line, asked only after the grant, one at a time.
 *
 * Two ways to start a visit:
 * - one scan (`hcp connect --await-vta`): the CLI shows one code on stderr (its `link` line and its
 *   QR). The phone answers which VTA to ask; on yes the CLI asks that VTA and writes `link-shown` with the number
 *   (no link: the phone already has it), on no it exits 3, with no answer by the code's expiry it exits 4;
 * - the paste fallback (`hcp connect --vta-did <typed address>`), as before.
 *
 * Phases: idle → starting → asking (one scan: the code shown, the phone not answered yet) → waiting (number shown) →
 * approved (reading, then answered) → ended (revoked) or failed (no grant: said no, no answer, expired, refused, or
 * the CLI stopped).
 *
 * The form: when the notes read change, the session fills the form once from them (model-fill.mjs: a Claude model when
 * ANTHROPIC_API_KEY is set, else the rules) and keeps the result in `state.extracted` (`{ key, values, sources, by }`),
 * so a page render never calls the model. While that runs, `state.pendingKey` holds the notes' key.
 *
 * @module examples/hcp-schools/hcp-site/session
 */
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { answerTexts, plain, readHcpEvents, readHcpStdout } from "../lib/hcpCli.mjs";
import { DEFAULT_TIMEOUT_MS, extractFields, modelCaller, notesKey } from "./model-fill.mjs";
import { FIELD_INFO, FIELDS, readTexts } from "./page.mjs";
import { parseTerminalQr } from "./qr.mjs";
import { STEP } from "./trace.mjs";

/** The fixed questions the site asks once it has a grant (made-up demo questions). */
export const DEFAULT_QUESTIONS = Object.freeze([
  "Which courses has the student completed, with grades?",
  "Which awards and activities does the student have?",
]);

/** `hcp connect --await-vta`'s exit statuses: the phone said no; no answer came before the code expired. */
export const EXIT_DECLINED = 3;
export const EXIT_NO_ANSWER = 4;

/**
 * Why a visit ended without a grant, from the CLI's own words and, on one scan (`mode`), its exit status: 3 and 4 mean
 * said-no and no-answer only for `--await-vta`.
 */
export function failureFrom(stderrText, exitCode, mode = "paste") {
  if (mode === "one-scan" && exitCode === EXIT_DECLINED)
    return { code: "declined", words: "You said no on your phone. This site was not told your VTA's address." };
  if (mode === "one-scan" && exitCode === EXIT_NO_ANSWER)
    return {
      code: "no-answer",
      words: "Your phone did not answer before the code expired (10 minutes). Start over for a new code.",
    };
  const t = plain(stderrText);
  const m = t.match(/Not approved \(([A-Za-z]+)\)/);
  if (m) return { code: m[1], words: "The phone did not approve this request (it may have expired)." };
  if (/expired/i.test(t)) return { code: "expired", words: "The code expired before it was approved." };
  return {
    code: "stopped",
    words: `The agent's tool stopped (exit ${exitCode ?? "unknown"}) before access was granted.`,
  };
}

/**
 * True when the plugin's `hcp connect` has `--identity-store` (a vta-agent-memory release that keeps the HCP identity's
 * key in a folder). Asked once, at start-up, from its own help text. `spawnSync` is for tests.
 */
export function pluginHasIdentityStore(plugin, spawnSync = nodeSpawnSync) {
  try {
    const r = spawnSync(plugin, ["hcp", "connect", "--help"], { encoding: "utf8", timeout: 10000 });
    return r.status === 0 && /--identity-store\b/.test(`${r.stdout ?? ""}`);
  } catch {
    return false;
  }
}

/**
 * A visit. `plugin` is the CLI's path, `home` a folder of its own (never a real person's). Either `vtaDid`, the VTA
 * the person typed (the paste fallback), or `mediatorDid` and `label` for one scan: the mediator the CLI's one-time
 * address uses, and the site name the phone shows. `cleanHome` removes the home folder (it holds the visit's keys) once
 * the CLI has exited. `identityDir` (optional) is a folder that outlives the visits, private to the site, where the
 * CLI's HCP identity key is kept so a returning site uses the same key: through the CLI's `--identity-store` when
 * `identityStoreFlag` says it has one; else, for a typed address only, by carrying the CLI's own key file in and out
 * of the visit's home. With neither (a one-scan visit on a CLI without the flag) the key is new each visit. Without
 * `identityDir` nothing is kept. `callModel` reads the notes into the form (default: the Claude
 * model when ANTHROPIC_API_KEY is set, else none, and the rules fill it); `spawn`, `readFile`, `pollMs`, `callModel`
 * and `fillTimeoutMs` are for tests. `trace` (optional, trace.mjs's log) gets one line per step this visit sees, for the
 * "What is happening" sidebar: plain words, counts and field names, never a value, a note, a DID or a link.
 */
export function createSession({
  plugin,
  vtaDid,
  mediatorDid,
  label,
  home,
  questions = DEFAULT_QUESTIONS,
  spawn = nodeSpawn,
  readFile = readFileSync,
  pollMs = 500,
  now = () => new Date(),
  cleanHome = false,
  identityDir,
  identityStoreFlag = false,
  callModel = modelCaller(),
  fillTimeoutMs = DEFAULT_TIMEOUT_MS,
  trace,
}) {
  if (!plugin || !home || (!vtaDid && !(mediatorDid && label)))
    throw new Error("createSession needs plugin, home, and vtaDid or mediatorDid and label");
  const configDir = path.join(home, ".config", "vta-agent-memory");
  const eventsFile = path.join(configDir, "hcp-events.jsonl");
  // Without the CLI's own flag, the typed-address visit's key file (the CLI keeps it in its config folder) is carried
  // in and out of the visit's home. The one-scan code's key is never stored by a CLI without the flag.
  const carryKeys = Boolean(identityDir && !identityStoreFlag && vtaDid);
  const keptKeys = identityDir ? path.join(identityDir, "sessions.json") : null;
  const homeKeys = path.join(configDir, "sessions.json");
  const keepKeys = () => {
    if (!carryKeys || !existsSync(homeKeys)) return;
    try {
      copyFileSync(homeKeys, `${keptKeys}.tmp`);
      chmodSync(`${keptKeys}.tmp`, 0o600);
      renameSync(`${keptKeys}.tmp`, keptKeys);
    } catch {
      // A key that could not be kept only means a new one next time.
    }
  };
  const state = {
    mode: vtaDid ? "paste" : "one-scan",
    phase: "idle",
    link: null,
    matchNumber: null,
    qr: null,
    grant: null,
    answers: [],
    reads: 0,
    lastReadAt: null,
    asking: null,
    ended: null,
    failure: null,
    refused: [],
    startedAt: null,
    // The form, filled once per set of notes read (see the module's comment). `ai`: a model reads the notes.
    extracted: null,
    pendingKey: null,
    ai: Boolean(callModel),
  };
  let child = null;
  let stderr = "";
  let stdout = "";
  let timer = null;
  let queue = [];
  const exitWaiters = [];
  const signal = (sig) => {
    if (!child) return;
    try {
      process.kill(-child.pid, sig);
    } catch {
      try {
        child.kill(sig);
      } catch {}
    }
  };
  let vta = vtaDid ?? null; // the VTA this visit asked, kept in memory only (the home folder may be gone by then)
  let heldNoted = false;
  let stopped = false; // once the site stops this visit, the log belongs to the next one
  /** One line for the sidebar's log, when the site keeps one. */
  const note = (line) => {
    if (!stopped) trace?.add(line);
  };

  /** Fill the form from the notes read now, once per distinct set of notes. */
  const extract = () => {
    if (state.answers.length === 0) return;
    const notes = readTexts(state);
    const key = notesKey(notes);
    if (state.extracted?.key === key || state.pendingKey === key) return;
    state.pendingKey = key;
    extractFields(notes, { callModel, timeoutMs: fillTimeoutMs }).then((r) => {
      if (state.pendingKey !== key) return; // newer notes arrived meanwhile: theirs wins
      if (r.error) console.error(`hcp-site: the model could not fill the form (${r.error}); the rules filled it`);
      state.extracted = { key, values: r.values, sources: r.sources, by: r.by };
      state.pendingKey = null;
      const fields = FIELDS.filter((f) => FIELD_INFO[f]);
      const filled = fields.filter((f) => r.values?.[f]).map((f) => FIELD_INFO[f].label);
      note(STEP.formFilled({ filled, total: fields.length, by: r.by }));
    });
  };

  const askNext = () => {
    if (state.phase !== "approved" || state.asking || queue.length === 0 || !child) return;
    state.asking = queue.shift();
    child.stdin.write(`${state.asking}\n`);
    note(STEP.asked({ question: state.asking }));
  };

  const update = () => {
    let events = [];
    try {
      events = readHcpEvents(readFile(eventsFile, "utf8"));
    } catch {
      /* not written yet */
    }
    const connected = events.find((e) => e.kind === "connected" && e.detail?.vta);
    if (connected) vta = connected.detail.vta;
    // One scan: the code is on stderr (its link line and its QR) before any event; the phone has not answered yet.
    if (state.mode === "one-scan" && state.phase === "starting") {
      const code = plain(stderr).match(/^\s*link\s+(\S+)/m);
      if (code) {
        state.link = code[1];
        state.phase = "asking";
        note(STEP.codeShown());
      }
    }
    const shown = events.filter((e) => e.kind === "link-shown").pop();
    if (shown?.detail && (state.phase === "starting" || state.phase === "asking")) {
      // On one scan the event has no link (the phone already has it): the code shown stays.
      state.link = shown.detail.link ?? state.link;
      state.matchNumber = shown.detail.matchNumber ?? null;
      if (state.phase === "asking") note(STEP.phoneSaidYes());
      state.phase = "waiting";
      note(STEP.requestSent({ mode: state.mode, digits: state.matchNumber ? String(state.matchNumber).length : 0 }));
    }
    if (!state.qr) state.qr = parseTerminalQr(stderr);
    if (!heldNoted && state.phase === "waiting" && !state.grant && events.some((e) => e.kind === "held")) {
      heldNoted = true;
      note(STEP.held());
    }
    const granted = events.filter((e) => e.kind === "granted").pop();
    if (granted?.detail && !state.grant) {
      state.grant = { id: granted.detail.grantId ?? null, until: granted.detail.expiresAt ?? null };
      if (state.phase === "waiting" || state.phase === "starting") state.phase = "approved";
      note(STEP.approvedOnPhone());
      note(STEP.granted({ until: state.grant.until, fields: FIELDS.filter((f) => FIELD_INFO[f]).map((f) => FIELD_INFO[f].label) }));
    }
    const out = readHcpStdout(stdout);
    if (out.answers.length > state.answers.length) {
      for (const a of out.answers.slice(state.answers.length)) {
        const entries = a?.result?.entries ?? [];
        state.answers.push({
          question: a.question,
          texts: answerTexts(a),
          useUntil: entries.map((e) => e?.useUntil).filter(Boolean)[0] ?? null,
          isError: Boolean(a?.result?.isError),
        });
        note(STEP.answered({ count: answerTexts(a).length, isError: Boolean(a?.result?.isError) }));
      }
      state.asking = null;
      // A read is the fixed questions asked once; it is done when the last one is answered. The form is filled then.
      if (queue.length === 0) {
        state.reads += 1;
        state.lastReadAt = now().toISOString();
        extract();
      }
    }
    const revoked = events.some((e) => e.kind === "revoked") || out.stopped?.stopped === "revoked";
    if (revoked && state.phase !== "ended") {
      state.phase = "ended";
      state.ended = { reason: "revoked", at: now().toISOString() };
      note(STEP.revokedOnPhone());
      note(STEP.revoked());
      state.asking = null;
      queue = [];
    }
    askNext();
  };

  return {
    /** Start the CLI. Resolves once it is running; the page follows the phases from there. */
    start() {
      if (child) throw new Error("this visit has already started");
      mkdirSync(configDir, { recursive: true });
      if (identityDir) {
        mkdirSync(identityDir, { recursive: true, mode: 0o700 });
        try {
          chmodSync(identityDir, 0o700);
          if (carryKeys && existsSync(keptKeys)) {
            copyFileSync(keptKeys, homeKeys);
            chmodSync(homeKeys, 0o600);
          }
        } catch {
          // Without it the visit goes on with a new key.
        }
      }
      state.phase = "starting";
      state.startedAt = now().toISOString();
      note(STEP.start({ mode: state.mode, label }));
      queue = [...questions];
      const env = {
        ...process.env,
        // The CLI never needs the site's model key.
        ANTHROPIC_API_KEY: undefined,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        VTI_SECURE_STORE: "file",
        VTA_AGENT_MEMORY_CONFIG: path.join(configDir, "config.json"),
      };
      const extra = ["--from-site"];
      if (process.env.SCHOOL_PURPOSE_TEXT) extra.push("--purpose-description", process.env.SCHOOL_PURPOSE_TEXT);
      if (process.env.SCHOOL_EXPIRES) extra.push("--expires-in", process.env.SCHOOL_EXPIRES);
      if (identityDir && identityStoreFlag) extra.push("--identity-store", identityDir);
      const args = vtaDid
        ? ["hcp", "connect", "--vta-did", vtaDid, ...extra]
        : ["hcp", "connect", "--await-vta", "--label", label, "--mediator-did", mediatorDid, ...extra];
      // detached: the CLI leads its own process group, so stop() can end it and anything it started.
      child = spawn(plugin, args, { env, stdio: ["pipe", "pipe", "pipe"], detached: true });
      // Text, not Buffers: a QR block character is 3 bytes in UTF-8 and a read can split one; `+= buffer` would turn
      // each half into U+FFFD and break that line of the drawing.
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("exit", (code) => {
        update();
        clearInterval(timer);
        if (state.phase !== "ended" && !state.grant) {
          state.phase = "failed";
          state.failure = failureFrom(stderr, code, state.mode);
          note(STEP.failed({ words: state.failure.words }));
        } else if (state.phase === "approved" && !state.ended) {
          state.phase = "ended";
          state.ended = { reason: "stopped", at: now().toISOString() };
          note(STEP.stopped());
        }
        child = null;
        keepKeys();
        if (cleanHome) rmSync(home, { recursive: true, force: true });
        for (const w of exitWaiters.splice(0)) w();
      });
      timer = setInterval(update, pollMs);
      timer.unref?.();
    },
    /** Ask the fixed questions again while the grant lasts (after the person adds a memory). False when it cannot. */
    readAgain() {
      if (state.phase !== "approved" || !child || state.asking || queue.length) return false;
      queue = [...questions];
      note(STEP.readAgain());
      askNext();
      return true;
    },
    /**
     * A question after the visit ended. The CLI has stopped and the site holds no grant, so the site does not ask the VTA
     * at all: it records the question as not asked. (Whether the VTA refuses a read with a revoked grant is not tested
     * here.)
     */
    askAfterEnd(question) {
      if (state.phase !== "ended") return false;
      note(STEP.notAsked());
      state.refused.push({
        question,
        at: now().toISOString(),
        why: "The site has no access left after Revoke, so it did not ask your VTA.",
      });
      return true;
    },
    /** What the page shows. A copy; the QR as rows of squares. */
    snapshot() {
      update();
      return JSON.parse(JSON.stringify(state));
    },
    /** SIGKILL the CLI's process group now, without waiting (a second stop signal). */
    kill: () => signal("SIGKILL"),
    /** The VTA this visit asked (the typed one, or the one the phone named), or null. Only this visit's. */
    vta: () => vta,
    /** Stop the CLI and its process group (closing the site, or a new visit). */
    stop() {
      stopped = true;
      clearInterval(timer);
      signal("SIGTERM");
    },
    /** stop(), then wait for the CLI to exit: SIGKILL to the group after `graceMs`, and give up after `graceMs` more. */
    async stopAndWait(graceMs = 3000) {
      if (!child) return;
      const pgid = child.pid;
      const gone = new Promise((r) => exitWaiters.push(r));
      this.stop();
      const wait = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
      await Promise.race([gone, wait(graceMs)]);
      if (child) {
        signal("SIGKILL");
        await Promise.race([gone, wait(graceMs)]);
      }
      try {
        process.kill(-pgid, "SIGKILL"); // anything in the group that outlived the CLI
      } catch {}
    },
  };
}
