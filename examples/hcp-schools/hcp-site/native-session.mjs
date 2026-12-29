/**
 * One visit to a demo school site, on the developer kit's TypeScript HCP library (`@vta-developer-kit/hcp`), called in
 * process: no child process, no binary. The site is the HCP client for the visit. Made-up data only.
 *
 * The library is handed in (`client`, and `startScan` for one scan), so this module imports nothing and the tests run
 * it on the kit's fake VTA. The state it keeps is the one page.mjs draws, as before, with one new phase.
 *
 * Phases: idle → starting → asking (one scan: the code shown, the phone not answered yet) → waiting (the request is at
 * the VTA; the person decides on the phone) → **arrived** (granted, and the site has read what arrived but shows it
 * as it is and uses none of it) → approved (the visitor confirmed it; the form is filled from it) → ended (revoked,
 * expired, or the visitor declined) or failed (no grant: said no, did not answer, expired, refused, unreachable).
 *
 * The confirm gate is the kit's: until `client.confirm(id)` a read says `displayOnly` and a write is refused. The site
 * reads once on arrival (to show it) and again after the confirm (to use it); it never fills the form from the first.
 *
 * Restart: `resume(vtaDid)` takes back the grants the kit sealed in its store and goes on from them (confirmed, or
 * still waiting for the confirm). A revocation made while the site was down shows as ended at the first check.
 *
 * @module examples/hcp-schools/hcp-site/native-session
 */
import { DEFAULT_TIMEOUT_MS, extractFields, modelCaller, notesKey } from "./model-fill.mjs";
import { FIELD_INFO, FIELDS, readTexts } from "./page.mjs";
import { STEP } from "./trace.mjs";

/** What the one read is called in the page's receipt. */
export const READ_QUESTION = "What this school may read about the student";

/** Why a visit ended without a grant, in plain words, from the library's error code. */
export function failureFromError(e) {
  const code = e?.code ?? "unreachable";
  const reason = e?.reason;
  if (code === "declined") return { code, words: "You said no on your phone. This site was given no access and read nothing." };
  if (code === "expired")
    return { code, words: "Your phone did not answer before the request expired. Start over for a new one." };
  if (code === "not-connected" && reason === "denied")
    return { code: "denied", words: "The phone did not approve this request (it may have expired)." };
  if (code === "malformed-request")
    return { code, words: "That request could not be sent. Check the address and try again." };
  return { code: code === "unreachable" ? code : "stopped", words: "Your VTA could not be reached, or it refused the request." };
}

/** True for an error that says the grant is over. */
const grantOver = (e) => ["revoked", "invalid-token", "expired"].includes(e?.code) || (e?.code === "not-connected" && e?.reason !== "pending");

/**
 * A visit. `client` is the kit's `HcpKitClient`. `request` is `{ label, categories, purposes, actions }` (no target).
 * `purpose` is the purpose every read names. Either `vtaDid` (the address the person typed), or `startScan(request)`
 * (the kit's `startConnectScan` with the site's mediator and inbox) with `qr(link)` (rows of booleans, or null) for one
 * scan. `again` says this visit asks a VTA that was asked before (the page words it so). `rememberVta(did)` is told
 * which VTA a grant came from, so a restart can find it. `matchNumber(threadId, clientDid)` is the kit's: with `vtaDid`,
 * the site shows that number and the person types it on the phone (one scan has its own, `scan.number`). `callModel`, `fillTimeoutMs`,
 * `now`, `pollMs` (how often the grant is checked at the VTA, 0 never) are for tests. `trace` (optional) gets one line
 * per step, never a value, a note, a DID or a link.
 */
export function createNativeSession({
  client,
  request,
  purpose,
  vtaDid,
  startScan,
  qr,
  rememberVta,
  matchNumber,
  again = false,
  now = () => new Date(),
  pollMs = 5000,
  callModel = modelCaller(),
  fillTimeoutMs = DEFAULT_TIMEOUT_MS,
  trace,
}) {
  if (!client || !request || !purpose) throw new Error("createNativeSession needs client, request and purpose");
  if (!vtaDid && !startScan) throw new Error("createNativeSession needs vtaDid or startScan");
  if (vtaDid && !matchNumber) throw new Error("createNativeSession needs matchNumber (the kit's) with vtaDid: the phone asks for the number");
  const state = {
    mode: vtaDid ? "paste" : "one-scan",
    again,
    phase: "idle",
    link: null,
    matchNumber: null,
    qr: null,
    grant: null,
    confirmed: false,
    answers: [],
    reads: 0,
    lastReadAt: null,
    asking: null,
    ended: null,
    failure: null,
    refused: [],
    startedAt: null,
    extracted: null,
    pendingKey: null,
    ai: Boolean(callModel),
  };
  let conn = null; // the connection's id, in memory only
  let vta = vtaDid ?? null;
  let scan = null;
  let stopped = false;
  let timer = null;
  let off = null;
  let checking = false;
  const note = (line) => {
    if (!stopped) trace?.add(line);
  };
  const live = () => !stopped && !["ended", "failed"].includes(state.phase);

  const fail = (e) => {
    if (stopped || state.phase === "ended") return;
    state.phase = "failed";
    state.failure = failureFromError(e);
    // The page says it in plain words; the site's log keeps the library's code (never an address or a value).
    console.error(`hcp-site: not connected (${e?.code ?? e?.name ?? "error"}${e?.reason ? `, ${e.reason}` : ""})`);
    note(STEP.failed({ words: state.failure.words }));
    release();
  };
  const release = () => {
    clearInterval(timer);
    off?.();
    off = null;
  };
  const end = (reason) => {
    if (state.phase === "ended") return;
    state.phase = "ended";
    state.ended = { reason, at: now().toISOString() };
    state.asking = null;
    if (reason === "revoked") {
      note(STEP.revokedOnPhone());
      note(STEP.revoked());
    } else if (reason === "relinquished") note(STEP.declinedNotes());
    else note(STEP.stopped());
    release();
  };

  /** Read what the grant allows, as one answer. Throws the library's error. */
  const read = async () => {
    state.asking = READ_QUESTION;
    note(STEP.asked({ question: READ_QUESTION }));
    try {
      const r = await client.query(conn, { purpose });
      const answer = { question: READ_QUESTION, texts: r.entries.map((e) => e.value), useUntil: null, isError: false };
      state.answers = [answer];
      state.reads += 1;
      state.lastReadAt = now().toISOString();
      note(STEP.answered({ count: answer.texts.length, isError: false }));
      return r;
    } finally {
      state.asking = null;
    }
  };

  const extract = () => {
    if (state.answers.length === 0 || !state.confirmed) return;
    const notes = readTexts(state);
    const key = notesKey(notes);
    if (state.extracted?.key === key || state.pendingKey === key) return;
    state.pendingKey = key;
    extractFields(notes, { callModel, timeoutMs: fillTimeoutMs }).then((r) => {
      if (state.pendingKey !== key) return;
      if (r.error) console.error(`hcp-site: the model could not fill the form (${r.error}); the rules filled it`);
      state.extracted = { key, values: r.values, sources: r.sources, by: r.by };
      state.pendingKey = null;
      const fields = FIELDS.filter((f) => FIELD_INFO[f]);
      const filled = fields.filter((f) => r.values?.[f]).map((f) => FIELD_INFO[f].label);
      note(STEP.formFilled({ filled, total: fields.length, by: r.by }));
    });
  };

  /** The grant is held: show what arrived, or, for a grant the visitor already confirmed, go on. */
  const arrive = async (info) => {
    conn = info.id;
    vta = info.vta ?? vta;
    if (vta) rememberVta?.(vta);
    state.grant = { id: null, until: info.expiresAt ? new Date(info.expiresAt * 1000).toISOString() : null };
    state.confirmed = Boolean(info.confirmed);
    off = client.onEvent((ev) => {
      if (ev.connection !== conn) return;
      if (ev.type === "revoked") end("revoked");
      else if (ev.type === "expired") end("expired");
    });
    if (state.confirmed) state.phase = "approved";
    else {
      state.phase = "arrived";
      note(STEP.approvedOnPhone());
      note(STEP.granted({ until: state.grant.until, fields: FIELDS.filter((f) => FIELD_INFO[f]).map((f) => FIELD_INFO[f].label) }));
    }
    try {
      await read();
    } catch (e) {
      if (grantOver(e)) return end("revoked");
      return fail(e);
    }
    if (state.confirmed) extract();
    if (pollMs > 0) {
      timer = setInterval(check, pollMs);
      timer.unref?.();
    }
  };

  /** Ask the VTA whether the grant still stands: a revocation made on the phone reaches the site this way, or by a notice. */
  async function check() {
    if (checking || !live() || !conn) return;
    checking = true;
    try {
      client.checkClocks();
      const mine = client.connections().find((c) => c.id === conn);
      if (mine?.state === "ended") return end(mine.endedReason === "revoked" ? "revoked" : mine.endedReason ?? "stopped");
      await client.readGrant(conn);
    } catch (e) {
      if (grantOver(e)) end(e.code === "expired" ? "expired" : "revoked");
    } finally {
      checking = false;
    }
  }

  /** Wait on a pending connection until it is granted or over. */
  const settle = async (info) => {
    let cur = info;
    while (live()) {
      if (cur.state === "granted") return arrive(cur);
      if (cur.state === "ended") {
        const code = { declined: "declined", expired: "expired" }[cur.endedReason];
        return fail(code ? { code } : { code: "not-connected", reason: "denied" });
      }
      if (cur.state === "pending" && state.phase !== "waiting") {
        state.phase = "waiting";
        note(STEP.requestSent({ mode: state.mode, digits: state.matchNumber ? String(state.matchNumber).length : 0 }));
      }
      cur = await client.waitForGrant(cur.id, { timeoutSeconds: 30 });
      conn = cur.id;
    }
  };

  return {
    /** Start the visit. Resolves once the request is out (or, on one scan, the code is shown); the page follows from there. */
    async start() {
      if (state.phase !== "idle") throw new Error("this visit has already started");
      state.phase = "starting";
      state.startedAt = now().toISOString();
      note(STEP.start({ mode: state.mode }));
      try {
        if (vtaDid) {
          const info = await client.requestAccess({ ...request, target: { vta: vtaDid } });
          conn = info.id;
          // The phone works out the same number from the request it was sent, and approves only when the person types it.
          state.matchNumber = matchNumber(client.threadOf(info.id), client.identity.did);
          void settle(info).catch(fail);
        } else {
          scan = await startScan(request);
          state.link = scan.link;
          state.qr = qr ? qr(scan.link) : null;
          state.phase = "asking";
          note(STEP.codeShown());
          void scan
            .answered()
            .then((info) => {
              state.matchNumber = scan.number;
              note(STEP.phoneSaidYes());
              return settle(info);
            })
            .catch(fail);
        }
      } catch (e) {
        fail(e);
      }
    },
    /** Take back the grants a restart left in the store, and go on from the first one that still stands. False when none. */
    async resume(vtaAddress) {
      if (state.phase !== "idle") throw new Error("this visit has already started");
      const kept = await client.restoreGrants(vtaAddress);
      const info = kept.find((c) => c.state === "granted");
      const gone = kept.find((c) => c.state === "ended" && ["revoked", "expired"].includes(c.endedReason));
      if (!info && !gone) return false;
      state.phase = "starting";
      state.startedAt = now().toISOString();
      vta = vtaAddress;
      // The person revoked (or the grant ran out) while the site was down: say so, and read nothing.
      if (!info) return end(gone.endedReason), true;
      await arrive(info);
      return state.phase !== "failed";
    },
    /** The visitor confirms what arrived: from here the site may use it. */
    async confirm() {
      if (state.phase !== "arrived" || !conn) return false;
      client.confirm(conn);
      state.confirmed = true;
      state.phase = "approved";
      note(STEP.confirmed());
      try {
        await read();
      } catch (e) {
        if (grantOver(e)) end("revoked");
        else fail(e);
        return true;
      }
      extract();
      return true;
    },
    /** The visitor says this is not theirs, or not what they meant to share: the site gives the grant back and keeps nothing. */
    async decline() {
      if (state.phase !== "arrived" || !conn) return false;
      state.answers = [];
      try {
        await client.relinquish(conn);
      } catch {
        // The grant ends at the VTA on its own clock if it could not be told; the site stops using it either way.
      }
      end("relinquished");
      return true;
    },
    /** Read again while the grant lasts and the visitor has confirmed. False when it cannot. */
    readAgain() {
      if (state.phase !== "approved" || state.asking || !conn) return false;
      note(STEP.readAgain());
      void read()
        .then(extract)
        .catch((e) => (grantOver(e) ? end("revoked") : fail(e)));
      return true;
    },
    /** A question after the visit ended: the site holds no grant, so it does not ask the VTA at all. */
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
    /** What the page shows: a copy. */
    snapshot() {
      return JSON.parse(JSON.stringify(state));
    },
    /** Nothing to kill: there is no child process. */
    kill() {},
    /** The VTA this visit asked, or null. Only this visit's. */
    vta: () => vta,
    /** Stop the visit: the grant stays in the kit's store (it is the person's to revoke), the timers and the scan stop. */
    stop() {
      stopped = true;
      release();
      scan?.cancel();
    },
    async stopAndWait() {
      this.stop();
    },
    /** Test hook: one check of the grant now. */
    check,
  };
}
