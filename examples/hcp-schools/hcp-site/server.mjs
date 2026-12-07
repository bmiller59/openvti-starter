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
 * One visit at a time: one CLI process connects as the site's HCP identity. Each visit gets a fresh home folder under
 * HCP_SITE_HOME, so no state carries over.
 * With ANTHROPIC_API_KEY set, a Claude model (SCHOOL_FILL_MODEL, default claude-haiku-5-5) reads the notes into the
 * form, the rules as the fallback (model-fill.mjs); without it, the rules alone.
 *
 * @module examples/hcp-schools/hcp-site/server
 */
import { createServer as httpServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelCaller } from "./model-fill.mjs";
import { renderPage, SITE_NAME } from "./page.mjs";
import { createSession, DEFAULT_QUESTIONS } from "./session.mjs";

/**
 * True when `s` has the shape of a VTA's address: `did:webvh:<scid>:<host>` with an optional `:<path>`, as Keyring's
 * own address step asks for. Only the shape: whether a VTA answers there is the CLI's to find out.
 */
export const isVtaAddress = (s) =>
  typeof s === "string" && s.length <= 512 && /^did:webvh:[A-Za-z0-9]+(:[A-Za-z0-9._%-]+)+$/.test(s);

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
 * address, the paste fallback; with none, one scan, offered only when `oneScan` is true.
 */
export function createSite({ makeSession, oneScan = false }) {
  let session = null;
  let error = null;
  const snapshot = () => (session ? session.snapshot() : { phase: "idle", answers: [], refused: [], error, oneScan });
  const redirect = (res) => {
    res.writeHead(303, { Location: "/" });
    res.end();
  };
  return async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(renderPage(snapshot()));
    }
    if (req.method === "GET" && url.pathname === "/state.json") {
      const s = snapshot();
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify({ ...s, qr: s.qr ? `${s.qr.length} rows` : null }));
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
        session = makeSession(undefined);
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
      session = makeSession(vta);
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
      const vta = lastVta();
      if (!vta) {
        error = "No earlier visit to ask again. Use Fill with Keyring.";
        return redirect(res);
      }
      session?.stop();
      error = null;
      session = makeSession(vta);
      session.start();
      return redirect(res);
    }
    if (req.method === "POST" && url.pathname === "/reset") {
      session?.stop();
      session = null;
      error = null;
      return redirect(res);
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  };
}

/** The VTA address the newest visit connected to (from its CLI's events), for "ask again". */
function lastVta() {
  const base = process.env.HCP_SITE_HOME;
  if (!base) return null;
  let best = null;
  for (const d of readdirSync(base)) {
    const f = path.join(base, d, ".config", "vta-agent-memory", "hcp-events.jsonl");
    let st;
    try { st = statSync(f); } catch { continue; }
    if (!best || st.mtimeMs > best.t) best = { f, t: st.mtimeMs };
  }
  if (!best) return null;
  for (const line of readFileSync(best.f, "utf8").split("\n").reverse()) {
    try {
      const e = JSON.parse(line);
      if (e.kind === "connected" && e.detail?.vta) return e.detail.vta;
    } catch {}
  }
  return null;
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
  const handler = createSite({
    oneScan: Boolean(mediatorDid),
    makeSession: (vtaDid) =>
      createSession({
        plugin,
        home: mkdtempSync(path.join(homeBase, "visit-")),
        ...(vtaDid ? { vtaDid } : { mediatorDid, label: SITE_NAME }),
      }),
  });
  const model = modelCaller()?.model;
  httpServer(handler).listen(port, host, () => {
    console.log(`hcp-site: http://${host}:${port}/ (demo only, made-up data)`);
    console.log(`hcp-site: form filled by ${model ? `a Claude model (${model}), the rules as fallback` : "the rules (no ANTHROPIC_API_KEY)"}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
