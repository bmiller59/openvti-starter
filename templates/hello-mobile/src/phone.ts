// The phone page. All protocol steps are in flow.ts (tested); this file only wires buttons to them.
import "./secure-context.ts";
import { explainFetchFailure, fetchVtaDocument, submitDecision, VtaClient, type Identity, type VerifiedConsentRequest } from "@starter/vta-client";
import { describeRequest } from "../../../scripts/lib/approvals.ts";
import { forgetPastedApprover, loadApprover, savePastedApprover } from "./approver-key.ts";
import { decide, REFUSAL_PATH, verifyScanned } from "./flow.ts";
import { gateKind, presenceGate } from "./gate.ts";
import { noScannerReason, scanQr, scanSource } from "./scanner.ts";

declare const __MOBILE__: {
  vtaProxy: string; vtaUrl: string; target: string; dev: boolean;
  approver: { did: string; privateKeyMultibase: string } | null; approverDid: string;
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const out = $("out");
const proxied = !__MOBILE__.vtaUrl;
const vtaUrl = __MOBILE__.vtaUrl || location.origin + __MOBILE__.vtaProxy;

let me: Identity | undefined;
let current: { v: VerifiedConsentRequest; vtaDid: string } | undefined;

function fail(e: unknown) {
  const msg = (e as Error).message ?? String(e);
  const hint = explainFetchFailure(e, { url: vtaUrl, origin: location.origin, proxied, target: __MOBILE__.target });
  out.textContent = `failed: ${msg}${hint ? `\n\n${hint}` : ""}`;
}

function showIdentity() {
  const a = loadApprover(__MOBILE__.approver);
  me = a?.id;
  $("key-setup").hidden = !!me;
  $("get").hidden = !me;
  const mismatch = me && __MOBILE__.approverDid && me.did !== __MOBILE__.approverDid ? `  (.env APPROVER_DID is ${__MOBILE__.approverDid}: the VTA only asks that one)` : "";
  $("who").textContent = me ? `approver ${me.did} (key from the ${a!.source})${mismatch}` : "no approver key yet";
}

async function verify(text: string) {
  if (!me) return;
  out.textContent = "verifying the request against the VTA's DID log...";
  $("request").hidden = true;
  current = undefined;
  try {
    current = await verifyScanned(text, {
      approver: me,
      origin: location.origin,
      vtaDocument: () => fetchVtaDocument(vtaUrl),
      fetchText: async (url) => {
        const r = await fetch(url, { cache: "no-store" });
        const body = await r.text();
        if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}: ${body}`);
        return body;
      },
    });
    $("details").textContent = describeRequest(current.v).trim();
    ($("code") as HTMLInputElement).value = "";
    $("request").hidden = false;
    out.textContent = "verified: signed by the VTA, addressed to this approver, not expired. Compare the code with the laptop's screen.";
    $("code").focus();
  } catch (e) {
    fail(e);
  }
}

async function send(approve: boolean) {
  if (!me || !current) return;
  const code = ($("code") as HTMLInputElement).value;
  const c = current;
  const id = me;
  out.textContent = approve ? "checking the code, then asking for your biometric..." : "sending a denial...";
  try {
    const r = await decide(c.v, c.vtaDid, approve ? { approve: true, typedCode: code } : { approve: false, reason: "denied on the phone" }, {
      approver: id,
      gate: presenceGate,
      authenticate: async () => (await VtaClient.connect(vtaUrl, id, undefined, c.vtaDid)).authenticate(),
      submit: (d, token) => submitDecision(vtaUrl, d, token),
    });
    $("request").hidden = true;
    current = undefined;
    out.textContent = `decision sent: ${r.decision} -> ${r.status} (${r.detail})${r.gate ? `\nconfirmed with: ${r.gate.method}` : ""}\n\n${approve
      ? `The laptop's \`npm run approvals:demo\` runs the task on its next retry (every 3 s) and prints "approved and executed".`
      : `The laptop's \`npm run approvals:demo\` stops with "denied or lapsed".`}`;
  } catch (e) {
    fail(e);
  }
}

// Live reload only (Capacitor with CAP_SERVER_URL): while Google's scanner activity is in front, the WebView can lose the Vite
// dev server's socket, and Vite's client then reloads the page when the app comes back, wiping the scan's result (seen on an
// emulator). So keep the result briefly in sessionStorage, which survives that reload, and pick it up on load.
const KEPT_SCAN = "hello-mobile.last-scan";
function keepScan(r: { text?: string; error?: string }) {
  if (!__MOBILE__.dev) return;
  try { sessionStorage.setItem(KEPT_SCAN, JSON.stringify({ ...r, at: Date.now() })); } catch { /* storage blocked */ }
}
function takeKeptScan(): { text?: string; error?: string } | undefined {
  try {
    const r = JSON.parse(sessionStorage.getItem(KEPT_SCAN) ?? "null");
    sessionStorage.removeItem(KEPT_SCAN);
    return r && Date.now() - r.at < 30_000 ? r : undefined;
  } catch { return undefined; }
}

let scanning: AbortController | undefined;
$("scan").addEventListener("click", async () => {
  if (scanning) { scanning.abort(); return; }
  scanning = new AbortController();
  $("scan").textContent = "Cancel scan";
  out.textContent = "point the camera at the QR on the laptop...";
  let text: string | undefined;
  try {
    text = await scanQr($("video") as HTMLVideoElement, scanning.signal);
    keepScan({ text });
  } catch (e) {
    keepScan({ error: (e as Error).message ?? String(e) });
    fail(e);
  } finally {
    scanning = undefined;
    $("scan").textContent = "Scan the laptop's QR";
  }
  if (text !== undefined) await verify(text);
});
$("fetch").addEventListener("click", () => verify(REFUSAL_PATH));
$("use-paste").addEventListener("click", () => verify(($("paste") as HTMLTextAreaElement).value));
$("approve").addEventListener("click", () => send(true));
$("deny").addEventListener("click", () => send(false));
$("key-save").addEventListener("click", () => {
  try { savePastedApprover(($("key-paste") as HTMLTextAreaElement).value); showIdentity(); out.textContent = "key saved on this device"; } catch (e) { fail(e); }
});
$("who").addEventListener("dblclick", () => { if (!__MOBILE__.approver) { forgetPastedApprover(); showIdentity(); } });

showIdentity();
const kept = takeKeptScan();
if (kept?.text !== undefined) void verify(kept.text);
else if (kept?.error) out.textContent = `failed: ${kept.error}`;
const src = scanSource();
$("fetch").hidden = !__MOBILE__.dev;
gateKind().then((g) => {
  $("env").textContent = `VTA ${proxied ? `via this dev server (${__MOBILE__.vtaProxy} -> ${__MOBILE__.target})` : vtaUrl} · scanner: ${src}${src === "none" ? ` (${noScannerReason()})` : ""} · gate: ${g}`;
});
