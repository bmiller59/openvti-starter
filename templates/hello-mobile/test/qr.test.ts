import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import jsQR from "jsqr";
import { INLINE_MAX_BYTES, qrMatrix, qrPayload, qrSvg } from "../src/qr.ts";
import { parseScanned } from "../src/flow.ts";
import { request } from "./fixtures.ts";

/** Paint the module matrix as RGBA pixels (4-module quiet zone, `px` pixels per module) and decode it with the phone's decoder. */
function decode(text: string, px = 4): string | undefined {
  const m = qrMatrix(text);
  const n = (m.length + 8) * px;
  const data = new Uint8ClampedArray(n * n * 4).fill(255);
  m.forEach((row, r) => row.forEach((dark, c) => {
    if (!dark) return;
    for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
      const i = (((r + 4) * px + y) * n + (c + 4) * px + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 0;
    }
  }));
  return jsQR(data, n, n)?.data;
}

test("a realistic signed request fits inline, and what the laptop draws decodes back to a request the phone accepts", () => {
  const req = request();
  const p = qrPayload(req);
  assert.equal(p.kind, "inline");
  assert.ok(p.bytes > 600 && p.bytes <= INLINE_MAX_BYTES, `request is ${p.bytes} bytes`);
  const back = decode(p.text);
  assert.equal(back, p.text);
  const s = parseScanned(back!);
  assert.equal(s.kind, "requests");
  assert.deepEqual((s as any).requests[0], req);
});

test("every QR size the laptop can draw (up to the inline limit and past it) decodes with the phone's decoder", () => {
  const text = JSON.stringify(request()).repeat(4);
  for (let len = 20; len <= 2400; len += 20) assert.equal(decode(text.slice(0, len)), text.slice(0, len), `${len} bytes, ${qrMatrix(text.slice(0, len)).length} modules`);
});

test("too big (or ?qr=url) becomes a short link to the dev server's copy; ?qr=inline forces the whole request", () => {
  const big = { ...request(), padding: "x".repeat(INLINE_MAX_BYTES) };
  assert.deepEqual(qrPayload(big, "auto", "http://localhost:5173").text, "http://localhost:5173/__refusal");
  assert.equal(qrPayload(request(), "url", "http://localhost:5173").kind, "url");
  assert.equal(qrPayload(big, "inline").kind, "inline");
  assert.equal(decode(qrPayload(big, "auto", "http://localhost:5173").text), "http://localhost:5173/__refusal");
});

test("qrSvg is a self-contained square SVG with a white background", () => {
  const svg = qrSvg("hello");
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) \1"/);
  assert.match(svg, /<rect width="\d+" height="\d+" fill="#fff"\/>/);
});

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("pages: every element id the scripts use exists in their HTML", () => {
  for (const [html, ts] of [["index.html", "src/phone.ts"], ["laptop.html", "src/laptop.ts"]]) {
    const ids = [...read(ts).matchAll(/\$(?:<[^>]*>)?\("([a-z-]+)"\)/g)].map((m) => m[1]);
    assert.ok(ids.length > 3, ts);
    for (const id of new Set(ids)) assert.match(read(html), new RegExp(`id="${id}"`), `${ts}: #${id}`);
  }
});

test("the dev key is embedded only by the dev server, never by vite build", () => {
  assert.match(read("vite.config.ts"), /approver: command === "serve" \? approver : null/);
});
