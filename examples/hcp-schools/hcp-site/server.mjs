#!/usr/bin/env node
/**
 * A demo school's web site: made-up data. It asks a person's VTA for an HCP grant by calling the developer kit's
 * TypeScript library (`@vta-developer-kit/hcp`) in this process (native-session.mjs, lib/nativeHost.mjs): no CLI, no
 * child process. It shows what arrived, waits for the visitor to confirm it (the kit's confirm gate), fills its form
 * from it, and shows that access ended after Revoke. A restart takes the kept grant back from the sealed store.
 *
 *   HCP_SITE_IDENTITY=<a folder of its own> [HCP_SITE_PORT=8787] [HCP_SITE_HOST=127.0.0.1] node server.mjs
 *
 * The site knows no VTA of its own: the visitor types their VTA's address (`did:webvh:...`), and the visit asks that VTA
 * and only it. One scan (a code the phone reads) needs an inbox on a mediator that the kit does not provide yet, so it
 * is off (docs/hcp-step-5-assumptions.md, A5-3). It listens on 127.0.0.1 unless HCP_SITE_HOST says otherwise.
 * One visitor at a time: the page, /state.json and the buttons belong to the current visit. Requests must be addressed to
 * localhost, 127.0.0.1 or [::1] (more names in HCP_SITE_ALLOWED_HOSTS, comma-separated, host names without a port), and
 * a POST from another web page is refused.
 *
 * HCP_SITE_IDENTITY (required) keeps the site's key, the key its records are sealed under, and the sealed grants. It
 * holds secret keys: private to the site, never in an image or in version control.
 * SCHOOL_PURPOSE_URI is the purpose code the site asks under (a URI); SCHOOL_PURPOSE_TEXT is the school's own sentence,
 * shown on its page and sent as the purpose's description; SCHOOL_CATEGORIES (comma list, default "general_preferences",
 * the category Keyring files a person's notes under) what it asks to read.
 * HCP_SITE_ALLOW_PRIVATE=1 lets the library reach a VTA or mediator on a private name over https/wss (a local lab);
 * HCP_SITE_ALLOW_INSECURE=1 also allows plain http. Neither is for a real person.
 * With ANTHROPIC_API_KEY set, a Claude model (SCHOOL_FILL_MODEL, default claude-haiku-5-5) reads the notes into the
 * form, the rules as the fallback (model-fill.mjs); without it, the rules alone.
 *
 * SCHOOL_TRACE=1 (optional, off by default) adds the "What is happening" sidebar (trace.mjs), served at /trace.json
 * (at most 100 lines; no values, notes, DIDs or links).
 *
 * @module examples/hcp-schools/hcp-site/server
 */
import { createServer as httpServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelCaller } from "./model-fill.mjs";
import { renderPage, SITE_NAME } from "./page.mjs";
import { createNativeSession, READ_QUESTION } from "./native-session.mjs";
import { createTraceLog, STEP } from "./trace.mjs";

/**
 * True when `s` has the shape of a VTA's address: `did:webvh:<scid>:<host>` with an optional `:<path>`, as Keyring's
 * own address step asks for. Only the shape: whether a VTA answers there is the library's to find out.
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
export function createSite({ makeSession, resumeSession, oneScan = false, allowedHosts = LOCAL_HOSTS, trace = false }) {
  const log = trace ? createTraceLog() : null;
  const newSession = (vta, opts) => makeSession(vta, log ?? undefined, opts);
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
        void session.start();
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
      void session.start();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/read-again") {
      session?.readAgain();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/confirm") {
      await session?.confirm?.();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/decline") {
      await session?.decline?.();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/ask-again") {
      session?.askAfterEnd(READ_QUESTION);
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
      session = newSession(vta, { again: true });
      void session.start();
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
  /** Stop the current visit (its timers and any open scan); the kept grant stays in the sealed store. */
  handler.shutdown = async () => {
    stopping = session;
    session = null;
    await stopping?.stopAndWait?.();
  };
  /** Nothing to kill: there is no child process (kept for the second-signal path). */
  handler.killNow = () => (session ?? stopping)?.kill?.();
  /** After a restart: take back a grant the library kept, if there is one, and go on from it. */
  handler.restore = async () => {
    const resumed = await resumeSession?.(log ?? undefined);
    if (resumed) session = resumed;
    return Boolean(resumed);
  };
  return handler;
}

/** The purpose code the sites name unless SCHOOL_PURPOSE_URI sets another: the VTA and the kit accept a URI only. */
export const DEFAULT_PURPOSE_URI = "https://registry.trustoverip.org/dtg/purpose/task-execution/1";

/**
 * What the sites ask to read unless SCHOOL_CATEGORIES says otherwise. The VTA returns only entries filed under a category
 * the person granted, and Keyring files every note under this one ("profile" is not a registered HCP category).
 */
export const DEFAULT_CATEGORIES = "general_preferences";

/**
 * The request the school makes, from the environment (the same for every visit). The purpose it sends is a URI, with
 * the school's own sentence (SCHOOL_PURPOSE_TEXT) as its description, and the school named as the requesting party.
 * The VTA shows the name as the client's own, unverified statement, and its own description of a URI it has configured.
 */
export function schoolRequest(env = process.env) {
  const purpose = (env.SCHOOL_PURPOSE_URI || "").trim() || DEFAULT_PURPOSE_URI;
  if (!/^[a-z][a-z0-9+.-]*:\S+$/i.test(purpose)) throw new Error("SCHOOL_PURPOSE_URI must be a URI, e.g. " + DEFAULT_PURPOSE_URI);
  const categories = (env.SCHOOL_CATEGORIES || DEFAULT_CATEGORIES).split(",").map((c) => c.trim()).filter(Boolean);
  const text = (env.SCHOOL_PURPOSE_TEXT || "").trim();
  const name = (env.SCHOOL_NAME || "").trim() || SITE_NAME;
  const id = "urn:openvti-starter:school:" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const request = {
    label: name,
    categories,
    purposes: [purpose],
    ...(text ? { purposeDescriptions: { [purpose]: text } } : {}),
    requestingParty: { type: "organization", id, name },
    actions: ["read"],
  };
  return { purpose, request };
}

/**
 * The library's egress policy from the environment. HCP_SITE_ALLOW_PRIVATE=1: private names and addresses, still https
 * and wss (a local lab with its own CA). HCP_SITE_ALLOW_INSECURE=1: also plain http and ws; DIDs are then resolved over
 * http://, so it does not work against a stack that serves https only.
 */
export function netPolicyFromEnv(env = process.env) {
  if (env.HCP_SITE_ALLOW_INSECURE === "1") return { allowInsecure: true, allowPrivate: true };
  return env.HCP_SITE_ALLOW_PRIVATE === "1" ? { allowPrivate: true } : undefined;
}

/** Read the environment, refuse what is missing, build the library's client, and serve. */
async function main() {
  const need = (k) => process.env[k] || (console.error(`hcp-site: set ${k}`), process.exit(2));
  const identityDir = need("HCP_SITE_IDENTITY");
  const port = Number(process.env.HCP_SITE_PORT || 8787);
  // 127.0.0.1 unless set: a container sets 0.0.0.0 so its published port reaches the site.
  const host = process.env.HCP_SITE_HOST || "127.0.0.1";
  const extraHosts = (process.env.HCP_SITE_ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (process.env.HCP_SITE_MEDIATOR_DID)
    console.log("hcp-site: HCP_SITE_MEDIATOR_DID is ignored: one scan needs an inbox the kit does not provide yet; the visitor types their VTA's address");
  const kit = await import("@vta-developer-kit/hcp").catch(() => {
    console.error("hcp-site: @vta-developer-kit/hcp is not installed: run npm install in examples/hcp-schools (README, 'What you need')");
    process.exit(2);
  });
  const { matchNumber } = await import("@vta-developer-kit/interface").catch(() => {
    console.error("hcp-site: @vta-developer-kit/interface is not installed: run npm install in examples/hcp-schools (README, 'What you need')");
    process.exit(2);
  });
  const { createResolver } = await import("@openvtc/vti-didcomm-js");
  const netPolicy = netPolicyFromEnv();
  const { createNativeHost } = await import("../lib/nativeHost.mjs");
  const native = createNativeHost({ kit, dir: identityDir, resolver: createResolver(), netPolicy });
  const { purpose, request } = schoolRequest();
  const makeSession = (vtaDid, trace, opts) =>
    createNativeSession({ client: native.client, request, purpose, vtaDid, rememberVta: native.rememberVta, matchNumber, trace, ...opts });
  const handler = createSite({
    allowedHosts: [...LOCAL_HOSTS, ...extraHosts],
    oneScan: false,
    trace: process.env.SCHOOL_TRACE === "1",
    makeSession,
    resumeSession: async (trace) => {
      const vta = native.lastVta();
      if (!vta) return null;
      const s = makeSession(vta, trace);
      return (await s.resume(vta)) ? s : null;
    },
  });
  if (await handler.restore().catch(() => false)) console.log("hcp-site: took back a kept grant; the visit goes on from it");
  const model = modelCaller()?.model;
  const server = httpServer(handler);
  server.listen(port, host, () => {
    console.log(`hcp-site: http://${host}:${port}/ (demo only, made-up data)`);
    if (process.env.SCHOOL_TRACE === "1") console.log("hcp-site: the \"What is happening\" sidebar is on (SCHOOL_TRACE=1)");
    console.log(`hcp-site: form filled by ${model ? `a Claude model (${model}), the rules as fallback` : "the rules (no ANTHROPIC_API_KEY)"}`);
  });
  // SIGTERM and SIGINT: stop the visit's timers, close the library's wires (the grant stays in the sealed store, for
  // a restart), exit 0. A second signal exits at once.
  let closing = false;
  const close = async (sig) => {
    if (closing) process.exit(130);
    closing = true;
    console.log(`hcp-site: ${sig}, stopping`);
    server.close();
    server.closeAllConnections?.();
    await handler.shutdown().catch(() => {});
    native.client.close();
    process.exit(0);
  };
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => close(sig));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
