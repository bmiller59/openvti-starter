import assert from "node:assert/strict";
import { test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { canonicalBytes, fromMultibase } from "@openvtc/trust-tasks-proof";
import { sha256 } from "@noble/hashes/sha2.js";
import { CONSENT_DECISION, matchCode, seedToMultibase } from "@starter/vta-client";
import { decide, fetchUrlFor, parseScanned, REFUSAL_PATH, requestFor, verifyScanned, type DecideDeps, type GateResult } from "../src/flow.ts";
import { identityFromPaste } from "../src/approver-key.ts";
import { approver, DIGEST, request, VTA, vtaDoc } from "./fixtures.ts";

const ORIGIN = "http://localhost:5173";
const deps = (fetched: string[] = []) => ({
  approver, origin: ORIGIN, vtaDocument: async () => vtaDoc,
  fetchText: async (u: string) => { fetched.push(u); return JSON.stringify({ details: { consentRequests: [request()] } }); },
});

test("parseScanned: a request, a refusal, an array, a link; anything else is refused with a reason", () => {
  const r = request();
  assert.equal((parseScanned(JSON.stringify(r)) as any).requests.length, 1);
  assert.equal((parseScanned(JSON.stringify({ details: { consentRequests: [r, r] } })) as any).requests.length, 2);
  assert.equal((parseScanned(JSON.stringify([r])) as any).requests.length, 1);
  assert.deepEqual(parseScanned(` ${REFUSAL_PATH} `), { kind: "url", url: REFUSAL_PATH });
  assert.deepEqual(parseScanned("http://localhost:5173/__refusal"), { kind: "url", url: "http://localhost:5173/__refusal" });
  assert.throws(() => parseScanned(""), /nothing scanned/);
  assert.throws(() => parseScanned('{"type":"x"'), /does not parse/);
  assert.throws(() => parseScanned('{"type":"x"}'), /no task-consent request/);
  assert.throws(() => parseScanned("WIFI:S:cafe;;"), /neither/);
});

test("fetchUrlFor: the laptop's /__refusal is fetched from the phone's own origin (adb reverse, 10.0.2.2); other links as given", () => {
  assert.equal(fetchUrlFor("http://localhost:5173/__refusal", "http://10.0.2.2:5173"), "http://10.0.2.2:5173/__refusal");
  assert.equal(fetchUrlFor("/__refusal", ORIGIN), `${ORIGIN}/__refusal`);
  assert.equal(fetchUrlFor("https://vta.example/x.json", ORIGIN), "https://vta.example/x.json");
});

test("requestFor picks this approver's request and names the others when there is none", () => {
  const mine = request();
  assert.equal(requestFor([request({ recipient: "did:key:z6MkOther" }), mine], approver.did), mine);
  assert.throws(() => requestFor([request({ recipient: "did:key:z6MkOther" })], approver.did), /it was for: did:key:z6MkOther/);
});

test("verifyScanned: inline QR and link both verify; tampering, another approver and expiry are refused", async () => {
  const fetched: string[] = [];
  const a = await verifyScanned(JSON.stringify(request()), deps(fetched));
  assert.equal(a.vtaDid, VTA);
  assert.equal(a.v.matchCode, matchCode(DIGEST));
  const b = await verifyScanned("http://localhost:5173/__refusal", { ...deps(fetched), origin: "http://10.0.2.2:5173" });
  assert.equal(b.v.matchCode, a.v.matchCode);
  assert.deepEqual(fetched, ["http://10.0.2.2:5173/__refusal"]);
  const t = request();
  t.payload.taskType = "https://trusttasks.org/spec/vta/contexts/delete/1.0";
  await assert.rejects(verifyScanned(JSON.stringify(t), deps()), /signature does not verify/);
  await assert.rejects(verifyScanned(JSON.stringify(request({ recipient: "did:key:z6MkOther" })), deps()), /no request addressed to this phone/);
  await assert.rejects(verifyScanned(JSON.stringify(request({ expiresAt: "2020-01-01T00:00:00Z" })), deps()), /expired/);
});

function decideDeps(gate: GateResult) {
  const calls: string[] = [];
  const sent: any[] = [];
  const d: DecideDeps = {
    approver,
    gate: async (reason) => { calls.push(`gate:${reason}`); return gate; },
    authenticate: async () => { calls.push("auth"); return "tok"; },
    submit: async (decision, token) => { calls.push(`submit:${token}`); sent.push(decision); return { status: 200, body: { payload: { status: "approved", approvals: 1, needed: 1 } }, reply: { kind: "response" } }; },
  };
  return { d, calls, sent };
}

test("decide: a wrong code signs nothing and never raises the biometric prompt", async () => {
  const { v, vtaDid } = await verifyScanned(JSON.stringify(request()), deps());
  const { d, calls } = decideDeps({ ok: true, method: "biometric" });
  await assert.rejects(decide(v, vtaDid, { approve: true, typedCode: "000000" }, d), /does not match/);
  assert.deepEqual(calls, []);
});

test("decide: a refused prompt signs nothing", async () => {
  const { v, vtaDid } = await verifyScanned(JSON.stringify(request()), deps());
  const { d, calls } = decideDeps({ ok: false, method: "biometric", detail: "userCancel" });
  await assert.rejects(decide(v, vtaDid, { approve: true, typedCode: v.matchCode }, d), /biometric was not confirmed \(userCancel\)/);
  assert.deepEqual(calls, [`gate:Approve request ${v.matchCode}`]);
});

test("decide: an approval is gated, then signed by the approver (assertionMethod) over the request's challenge and digest", async () => {
  const { v, vtaDid } = await verifyScanned(JSON.stringify(request()), deps());
  const { d, calls, sent } = decideDeps({ ok: true, method: "biometric" });
  const r = await decide(v, vtaDid, { approve: true, typedCode: ` ${v.matchCode.toUpperCase()} ` }, d);
  assert.deepEqual(calls, [`gate:Approve request ${v.matchCode}`, "auth", "submit:tok"]);
  assert.deepEqual({ decision: r.decision, status: r.status, detail: r.detail, method: r.gate?.method }, { decision: "approve", status: "approved", detail: "1/1 approvals", method: "biometric" });
  const dec = sent[0];
  assert.equal(dec.type, CONSENT_DECISION);
  assert.equal(dec.issuer, approver.did);
  assert.equal(dec.recipient, VTA);
  assert.deepEqual(dec.payload, { challenge: v.payload.challenge, payloadDigest: DIGEST, decision: "approve" });
  assert.equal(dec.proof.proofPurpose, "assertionMethod");
  const { proof, ...body } = dec;
  const { proofValue, ...config } = proof;
  const pub = ed25519.getPublicKey(approver.seed);
  assert.ok(ed25519.verify(fromMultibase(proofValue), new Uint8Array([...sha256(canonicalBytes(config)), ...sha256(canonicalBytes(body))]), pub));
});

test("decide: a denial needs no prompt; a VTA refusal of the decision is reported, not hidden", async () => {
  const { v, vtaDid } = await verifyScanned(JSON.stringify(request()), deps());
  const { d, calls, sent } = decideDeps({ ok: false, method: "biometric" });
  const r = await decide(v, vtaDid, { approve: false, reason: "not me" }, d);
  assert.equal(r.decision, "deny");
  assert.deepEqual(calls, ["auth", "submit:tok"]);
  assert.deepEqual(sent[0].payload, { challenge: v.payload.challenge, payloadDigest: DIGEST, decision: "deny", reason: "not me" });
  const refused: DecideDeps = { ...d, submit: async () => ({ status: 403, body: { payload: { code: "forbidden" } }, reply: { kind: "error" } }) };
  await assert.rejects(decide(v, vtaDid, { approve: false }, refused), /did not accept the decision \(error, HTTP 403\): \{"code":"forbidden"\}/);
});

test("approver key paste: the whole approver.json or just its key; junk is refused", () => {
  const mb = seedToMultibase(approver.seed);
  assert.equal(identityFromPaste(JSON.stringify({ did: approver.did, privateKeyMultibase: mb })).did, approver.did);
  assert.equal(identityFromPaste(` ${mb}\n`).did, approver.did);
  assert.throws(() => identityFromPaste(JSON.stringify({ did: approver.did })), /paste the contents/);
  assert.throws(() => identityFromPaste("hello"), /paste the contents/);
});
