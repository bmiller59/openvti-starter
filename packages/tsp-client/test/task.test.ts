import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSigningIdentity } from "@openvtc/pnm-core";
import { DataIntegrityProofVerifier } from "@openvtc/trust-tasks-proof";
import { taskPayload, tspTask, TspTaskError } from "../src/index.js";

const TYPE = "https://trusttasks.org/spec/hcp/management-client/get/0.1";
const VTA = "did:example:vta";

test("tspTask signs the document for authentication, addresses the VTA and returns the response payload", async () => {
  const signing = generateSigningIdentity();
  let sent: any;
  const session = { request: async (doc: any, _ms: number, correlates: (d: any) => boolean) => {
    sent = structuredClone(doc);
    const reply = { type: `${TYPE}#response`, threadId: doc.id, issuer: VTA, recipient: signing.did, payload: { source: "none" } };
    assert.equal(correlates(reply), true);
    assert.equal(correlates({ ...reply, threadId: "another" }), false);
    return reply;
  } };
  assert.deepEqual(await tspTask({ did: signing.did, signing, session: session as any }, VTA, TYPE, {}), { source: "none" });
  assert.equal(sent.issuer, signing.did);
  assert.equal(sent.recipient, VTA);
  assert.equal(sent.proof.proofPurpose, "authentication");
  assert.equal(await new DataIntegrityProofVerifier().verify(sent), true);
});

test("taskPayload: an error keeps its code; a stranger's reply, one for someone else and another type are refused", () => {
  const req = { id: "t1", type: TYPE };
  assert.throws(
    () => taskPayload(req, { type: "https://trusttasks.org/spec/trust-task-error/0.5", threadId: "t1", payload: { code: "x:alreadySet", message: "no" } }, "did:example:me", VTA),
    (e) => e instanceof TspTaskError && e.code === "x:alreadySet" && /hcp\/management-client\/get\/0\.1: x:alreadySet \(no\)/.test(e.message),
  );
  const ok = { type: `${TYPE}#response`, threadId: "t1", payload: {} };
  assert.throws(() => taskPayload(req, { ...ok, issuer: "did:example:other" }, "did:example:me", VTA), /issuer/);
  assert.throws(() => taskPayload(req, { ...ok, recipient: "did:example:other" }, "did:example:me", VTA), /addressed/);
  assert.throws(() => taskPayload(req, { ...ok, type: TYPE }, "did:example:me", VTA), /not its response/);
});
