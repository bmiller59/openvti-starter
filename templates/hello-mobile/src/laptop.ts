// The laptop page: the requester's side of the handoff. `npm run approvals:demo` (repo root) is the requester: it submits the
// gated task, gets refused with auth:consent_required, writes the refusal to .vta/refusal.json and keeps retrying. This page
// only DISPLAYS that refusal: the request addressed to the approver as a QR, and the six-character match code to compare.
// It holds no key and signs nothing. The terminal running approvals:demo prints the same code from the refusal it received.
import { extractRequests, matchCode } from "@starter/vta-client";
import { REFUSAL_PATH } from "./flow.ts";
import { qrPayload, qrSvg, type QrMode } from "./qr.ts";

declare const __MOBILE__: { approverDid: string };

const $ = (id: string) => document.getElementById(id)!;
const mode = (new URLSearchParams(location.search).get("qr") ?? "auto") as QrMode;
let shown = "";

async function refresh() {
  let text: string;
  try {
    const r = await fetch(REFUSAL_PATH, { cache: "no-store" });
    text = await r.text();
    if (!r.ok) throw new Error(text);
  } catch (e) {
    $("state").textContent = (e as Error).message;
    $("qr").hidden = true;
    $("code").textContent = "";
    shown = "";
    return;
  }
  if (text === shown) return;
  shown = text;
  const requests = extractRequests(JSON.parse(text));
  const req: any = requests.find((r: any) => r.recipient === __MOBILE__.approverDid) ?? requests[0];
  if (!req) {
    $("state").textContent = "the refusal carries no consent request documents (the approver would rely on the VTA's messaging push, which this demo cannot receive).";
    return;
  }
  const p = qrPayload(req, mode, location.origin);
  const expired = !(Date.parse(req.payload?.expiresAt) > Date.now());
  $("qr").innerHTML = qrSvg(p.text);
  $("qr").hidden = false;
  $("code").textContent = matchCode(req.payload.payloadDigest);
  $("state").textContent = expired ? "This request has EXPIRED. Run npm run approvals:demo again for a fresh one." : "Scan with the phone, then check it shows this code:";
  $("info").textContent = `${req.payload?.taskType ?? "?"} · for ${req.recipient} · expires ${req.payload?.expiresAt} · QR ${p.kind === "inline" ? `holds the signed request (${p.bytes} bytes)` : `links to ${p.text} (request is ${p.bytes} bytes)`}`;
  if (__MOBILE__.approverDid && req.recipient !== __MOBILE__.approverDid) {
    $("out").hidden = false;
    $("out").textContent = `No request is addressed to APPROVER_DID (${__MOBILE__.approverDid}); showing the one for ${req.recipient}. The phone will refuse it.`;
  } else $("out").hidden = true;
}

refresh();
setInterval(refresh, 3000);
