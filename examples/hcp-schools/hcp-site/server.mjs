#!/usr/bin/env node
/**
 * A demo school's web site: made-up data, a front end only. It asks a person's VTA for an HCP grant through
 * `vta-agent-memory hcp connect`, shows the QR code and the 4-digit number, fills its form from what it may read once
 * the person approves in Keyring, and shows that access ended after Revoke.
 *
 *   HCP_SITE_PLUGIN=<vta-agent-memory built with hcp> HCP_SITE_HOME=<an empty folder of its own> \
 *   [HCP_SITE_MEDIATOR_DID=<the mediator for one scan>] [HCP_SITE_PORT=8787] [HCP_SITE_HOST=127.0.0.1] node server.mjs
 *
 * The site knows no VTA of its own. With HCP_SITE_MEDIATOR_DID set, Connect is one scan: the page shows one code, and
 * the person's phone tells the site which VTA to ask (`hcp connect --await-vta`). A POST of `vta=<address>` to /start
 * still starts a visit for a typed address, and that visit uses it, and only it. Nothing keeps an address after the
 * visit. It listens on 127.0.0.1 unless HCP_SITE_HOST says otherwise (a container sets 0.0.0.0).
 * One visitor at a time: one CLI process connects as the site's HCP identity, and the page, /state.json and the
 * "ask again" button all belong to the current visit. Each visit gets a fresh home folder under HCP_SITE_HOME, removed
 * when the visit ends and when the site stops (SIGTERM or SIGINT also stop the CLI; a second signal exits at once); folders left by a crash are removed
 * at the next start. Requests must be addressed to localhost, 127.0.0.1 or [::1] (more names in HCP_SITE_ALLOWED_HOSTS,
 * comma-separated, host names without a port), and a POST from another web page is refused.
 *
 * HCP_SITE_IDENTITY=<a folder of its own, outside HCP_SITE_HOME> (optional) keeps the site's HCP identity key between
 * visits, so the person's phone can recognise a returning site: the CLI's `--identity-store` when it has one, else (typed
 * addresses only) the CLI's own key file carried in and out of each visit's home. The folder holds secret keys: private
 * to the site, never in an image or in version control.
 * With ANTHROPIC_API_KEY set, a Claude model (SCHOOL_FILL_MODEL, default claude-haiku-5-5) reads the notes into the
 * form, the rules as the fallback (model-fill.mjs); without it, the rules alone.
 *
 * SCHOOL_TRACE=1 (optional, off by default) adds the "What is happening" sidebar (trace.mjs): a running log of the
 * visit's steps in plain words, from what this site sees, served at /trace.json (at most 100 lines; no values, notes,
 * DIDs or links). Unset, nothing is recorded, /trace.json is not found, and the page is as without it.
 *
 * @module examples/hcp-schools/hcp-site/server
 */
import { createServer as httpServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelCaller } from "./model-fill.mjs";
import { renderPage, SITE_NAME } from "./page.mjs";
import { createSession, DEFAULT_QUESTIONS, pluginHasIdentityStore } from "./session.mjs";
import { createTraceLog, STEP } from "./trace.mjs";

/**
 * True when `s` has the shape of a VTA's address: `did:webvh:<scid>:<host>` with an optional `:<path>`, as Keyring's
 * own address step asks for. Only the shape: whether a VTA answers there is the CLI's to find out.
 */
export const isVtaAddress = (s) =>
  typeof s === "string" && s.length <= 512 && /^did:webvh:[A-Za-z0-9]+(:[A-Za-z0-9._%-]+)+$/.test(s);

/** Host names a POST may be addressed to: this machine's own names, plus HCP_SITE_ALLOWED_HOSTS (comma-separated). */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** True when a request's Host header names an allowed host and its Origin, if it has one, is that same host. */
export function requestAllowed(headers, allowedHosts = LOCAL_HOSTS) {
  const host = String(headers?.host ?? "");
  const name = host.replace(/:\d+$/, "").toLowerCase();
  if (!host || !allowedHosts.includes(name)) return false;
  const origin = headers.origin;
  if (origin === undefined) return true; // not a browser page (curl, tests)
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

/** Written into each visit folder this site makes, so the sweep removes only folders it made. */
export const VISIT_MARKER = ".hcp-site-visit";

/** Remove the leftover visit folders under `base` (`visit-*` holding the marker; each holds a visit's keys), e.g. after a crash. */
export function sweepVisits(base) {
  let n = 0;
  let names = [];
  try {
    names = readdirSync(base);
  } catch {
    return 0;
  }
  for (const d of names) {
    if (!d.startsWith("visit-") || !existsSync(path.join(base, d, VISIT_MARKER))) continue;
    rmSync(path.join(base, d), { recursive: true, force: true });
    n += 1;
  }
  return n;
}

/** The body of a POST, read to its end (at most 4 KB), as text. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let text = "";
    req.on("data", (d) => {
      text += d;
      if (text.length > 4096) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(text));
    req.on("error", reject);
  });
}

/**
 * The site as a request handler, for the server and for tests. `makeSession(vtaDid)` builds one visit: with an
 * address, the paste fallback; with none, one scan, offered only when `oneScan` is true. With `trace` true the site
 * keeps the visit's log (trace.mjs) and hands it to `makeSession` as its second argument; a new visitor (Fill with
 * Keyring, a typed address, Start a new application) starts a new log, and Ask to read again continues it.
 */
export function createSite({ makeSession, oneScan = false, allowedHosts = LOCAL_HOSTS, trace = false }) {
  const log = trace ? createTraceLog() : null;
  const newSession = (vta) => makeSession(vta, log ?? undefined);
  let session = null;
  let error = null;
  let stopping = null; // a visit being stopped by shutdown()
  const snapshot = () => (session ? session.snapshot() : { phase: "idle", answers: [], refused: [], error, oneScan });
  const redirect = (res) => {
    res.writeHead(303, { Location: "/" });
    res.end();
  };
  const handler = async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (!requestAllowed(req.headers, allowedHosts)) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      return res.end("not allowed");
    }
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(log ? renderPage(snapshot(), { trace: log.list() }) : renderPage(snapshot()));
    }
    if (req.method === "GET" && url.pathname === "/state.json") {
      // Only what the page needs to tell that something changed: the current visit's phase and counts.
      const s = snapshot();
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(
        JSON.stringify({
          phase: s.phase,
          reads: s.reads ?? 0,
          answers: (s.answers ?? []).length,
          qr: s.qr ? `${s.qr.length} rows` : null,
          matchNumber: s.matchNumber ?? null,
          // A model is reading the notes into the form: the page reloads when it is done.
          filling: Boolean(s.pendingKey),
        }),
      );
    }
    if (log && req.method === "GET" && url.pathname === "/trace.json") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify({ lines: log.list() }));
    }
    if (req.method === "POST" && url.pathname === "/start") {
      if (session && !["failed", "ended"].includes(session.snapshot().phase)) return redirect(res);
      let form = new URLSearchParams();
      try {
        form = new URLSearchParams(await readBody(req));
      } catch {
        form = new URLSearchParams();
      }
      if (form.get("how") === "one-scan") {
        session?.stop();
        session = null;
        if (!oneScan) {
          error = "One scan is not set up on this site. Paste your VTA's address instead.";
          return redirect(res);
        }
        error = null;
        log?.clear();
        session = newSession(undefined);
        session.start();
        return redirect(res);
      }
      const vta = (form.get("vta") ?? "").trim();
      if (!isVtaAddress(vta)) {
        session?.stop();
        session = null;
        error = "That isn't a VTA's address. It starts with did:webvh: and is one line, with no spaces.";
        return redirect(res);
      }
      error = null;
      session?.stop();
      log?.clear();
      session = newSession(vta);
      session.start();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/read-again") {
      session?.readAgain();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/ask-again") {
      session?.askAfterEnd(DEFAULT_QUESTIONS[0]);
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/ask-again-phone") {
      // Demo: ask the same VTA again, with no scan: the request goes straight to the person's phone.
      const vta = session?.vta?.() ?? null; // this visit's VTA only, never an earlier visitor's
      if (!vta) {
        error = "No earlier visit to ask again. Use Fill with Keyring.";
        return redirect(res);
      }
      session?.stop();
      error = null;
      log?.add(STEP.askAgain());
      session = newSession(vta);
      session.start();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/reset") {
      session?.stop();
      session = null;
      log?.clear();
      error = null;
      return redirect(res);
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  };
  /** Stop the current visit's CLI (and its process group) and wait for it, bounded. */
  handler.shutdown = async () => {
    stopping = session;
    session = null;
    await stopping?.stopAndWait?.();
  };
  /** Kill the current visit's CLI group at once, without waiting. */
  handler.killNow = () => (session ?? stopping)?.kill?.();
  return handler;
}

function newVisitHome(base) {
  const home = mkdtempSync(path.join(base, "visit-"));
  writeFileSync(path.join(home, VISIT_MARKER), "");
  return home;
}

/** Read the environment, refuse what is missing, and serve on 127.0.0.1. */
function main() {
  const need = (k) => process.env[k] || (console.error(`hcp-site: set ${k}`), process.exit(2));
  const plugin = need("HCP_SITE_PLUGIN");
  const homeBase = need("HCP_SITE_HOME");
  const port = Number(process.env.HCP_SITE_PORT || 8787);
  // 127.0.0.1 unless set: a container sets 0.0.0.0 so its published port reaches the site.
  const host = process.env.HCP_SITE_HOST || "127.0.0.1";
  const mediatorDid = process.env.HCP_SITE_MEDIATOR_DID || undefined;
  const extraHosts = (process.env.HCP_SITE_ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  const identityDir = process.env.HCP_SITE_IDENTITY || undefined;
  if (identityDir && path.resolve(identityDir).startsWith(path.resolve(homeBase) + path.sep)) {
    console.error("hcp-site: HCP_SITE_IDENTITY must be outside HCP_SITE_HOME (the visit folders are removed)");
    process.exit(2);
  }
  const identityStoreFlag = identityDir ? pluginHasIdentityStore(plugin) : false;
  if (identityDir) {
    console.log(
      identityStoreFlag
        ? "hcp-site: the site's HCP identity is kept between visits (the CLI's --identity-store)"
        : "hcp-site: this CLI has no --identity-store: a typed address keeps its key between visits; a one-scan visit uses a new key each time",
    );
  }
  sweepVisits(homeBase); // leftovers of a visit that a crash or a kill -9 left behind
  const handler = createSite({
    allowedHosts: [...LOCAL_HOSTS, ...extraHosts],
    oneScan: Boolean(mediatorDid),
    trace: process.env.SCHOOL_TRACE === "1",
    makeSession: (vtaDid, trace) =>
      createSession({
        plugin,
        home: newVisitHome(homeBase),
        cleanHome: true,
        identityDir,
        identityStoreFlag,
        trace,
        ...(vtaDid ? { vtaDid } : { mediatorDid, label: SITE_NAME }),
      }),
  });
  const model = modelCaller()?.model;
  const server = httpServer(handler);
  server.listen(port, host, () => {
    console.log(`hcp-site: http://${host}:${port}/ (demo only, made-up data)`);
    if (process.env.SCHOOL_TRACE === "1") console.log("hcp-site: the \"What is happening\" sidebar is on (SCHOOL_TRACE=1)");
    console.log(`hcp-site: form filled by ${model ? `a Claude model (${model}), the rules as fallback` : "the rules (no ANTHROPIC_API_KEY)"}`);
  });
  // SIGTERM (docker stop) and SIGINT (Ctrl-C): stop the CLI and its children, remove the visit folders, exit 0.
  let closing = false;
  const close = async (sig) => {
    if (closing) {
      // A second signal: no more waiting. Best-effort kill of the CLI's group, remove the folders, leave.
      handler.killNow();
      sweepVisits(homeBase);
      process.exit(130);
    }
    closing = true;
    console.log(`hcp-site: ${sig}, stopping`);
    server.close();
    server.closeAllConnections?.();
    await handler.shutdown().catch(() => {});
    sweepVisits(homeBase);
    process.exit(0);
  };
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => close(sig));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
