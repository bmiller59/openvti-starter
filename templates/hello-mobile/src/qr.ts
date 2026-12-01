// The laptop's QR: the consent request itself when it fits comfortably, else a link to the dev server's copy of it.
// The request is VTA-signed, so carrying it in the QR (instead of the phone trusting the laptop's server) is the point:
// the phone checks the signature either way. Pure, unit-tested (test/qr.test.ts round-trips a realistic request).
import qrcode from "qrcode-generator";
import { REFUSAL_PATH } from "./flow.ts";

/** Above this many bytes the QR is too dense to scan reliably off a laptop screen (version ~30 at level L); link instead.
 *  A guess tuned by eye, not measured on many phones: lower it (`?qr=url` forces the link) if your camera struggles. */
export const INLINE_MAX_BYTES = 1800;

export type QrMode = "auto" | "inline" | "url";

/** What to encode. `inline` is minified JSON of the one request; `url` is the path the phone fetches from its own origin. */
export function qrPayload(request: unknown, mode: QrMode = "auto", origin = ""): { text: string; kind: "inline" | "url"; bytes: number } {
  const json = JSON.stringify(request);
  const bytes = new TextEncoder().encode(json).length;
  if (mode === "inline" || (mode === "auto" && bytes <= INLINE_MAX_BYTES)) return { text: json, kind: "inline", bytes };
  return { text: origin + REFUSAL_PATH, kind: "url", bytes };
}

/** The QR as rows of dark (true) and light modules. Error correction L: the most data per module, fine on a screen. */
export function qrMatrix(text: string): boolean[][] {
  const make = (version: 0 | 24) => { const q = qrcode(version, "L"); q.addData(text, "Byte"); q.make(); return q; };
  let q = make(0);
  // Version 23 (109 modules) as drawn by qrcode-generator does not decode with jsQR (test/qr.test.ts sweeps every size); which of
  // the two libraries is at fault was not determined, so step up to version 24, which both handle.
  if (q.getModuleCount() === 109) q = make(24);
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}

/** A crisp, scalable SVG with a 4-module quiet zone (what scanners expect). */
export function qrSvg(text: string): string {
  const m = qrMatrix(text);
  const n = m.length + 8;
  let d = "";
  m.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c + 4} ${r + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="consent request QR code"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
