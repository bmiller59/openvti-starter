// The HCP connect link, checked against Keyring's reader rules
// (Keyring's packages/core/src/modules/connected-agents/hcp/connectLink.ts and
// __tests__/connectLink.test.ts): exactly `_from`,
// `_id` and `_type` in the fragment of https://link.trustoverip.org/t, an Ed25519
// did:key, a lower-case v4 UUID, at most 251 UTF-8 bytes. And the agent identity a
// link can name: an Ed25519 did:key whose X25519 key is the one its document derives.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { base64urlnopad } from "@scure/base";

import {
  HCP_LINK_MAX_BYTES,
  didKeyLogin,
  hcpConnectLink,
  identityFromKeys,
  identityFromSeed,
  isEd25519DidKey,
  pairingFor,
  pairingNumber,
  publicKeysOf,
  readHcpConnectLink,
} from "../src/index.js";

const vectors = JSON.parse(readFileSync(new URL("vectors/match-number.json", import.meta.url), "utf8")) as {
  cases: { threadId: string; clientVid: string; number: string }[];
};
const CLIENT = vectors.cases[0]!.clientVid;
const THREAD = vectors.cases[0]!.threadId;
const UUID = THREAD.slice("urn:uuid:".length);
const BASE = "https://link.trustoverip.org/t#";
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

test("connect link: Keyring's control case, 166 bytes, reads back to its parts", () => {
  const link = hcpConnectLink({ clientVid: CLIENT, threadId: THREAD });
  assert.equal(link, `${BASE}_from=${CLIENT}&_id=${UUID}&_type=/vti/flow/hcp-connect/0.1`);
  assert.equal(bytes(link), 166);
  assert.deepEqual(readHcpConnectLink(link), { clientVid: CLIENT, uuid: UUID, threadId: THREAD });
});

test("connect link: every shared vector round-trips, and its pairing number is Keyring's", () => {
  for (const { threadId, clientVid, number } of vectors.cases) {
    const pairing = pairingFor(clientVid, threadId);
    assert.deepEqual(readHcpConnectLink(pairing.qr), { clientVid, uuid: threadId.slice(9), threadId });
    assert.equal(pairing.number, number);
    assert.equal(pairing.number, pairingNumber(threadId, clientVid));
  }
});

test("connect link: reads both _type forms, the members in any order, and percent-encoded values", () => {
  const parts = { clientVid: CLIENT, uuid: UUID, threadId: THREAD };
  assert.deepEqual(readHcpConnectLink(`${BASE}_from=${CLIENT}&_id=${UUID}&_type=https://link.trustoverip.org/vti/flow/hcp-connect/0.1`), parts);
  assert.deepEqual(readHcpConnectLink(`${BASE}_type=/vti/flow/hcp-connect/0.1&_id=${UUID}&_from=${CLIENT}`), parts);
  assert.deepEqual(readHcpConnectLink(`${BASE}_from=${CLIENT.replace(/:/g, "%3A")}&_id=${UUID}&_type=%2Fvti%2Fflow%2Fhcp-connect%2F0.1`), parts);
});

const ok = `_from=${CLIENT}&_id=${UUID}&_type=/vti/flow/hcp-connect/0.1`;
const refused: [string, string][] = [
  ["another host", `https://link.example.org/t#${ok}`],
  ["another scheme", `http://link.trustoverip.org/t#${ok}`],
  ["another path", `https://link.trustoverip.org/c#${ok}`],
  ["a query instead of a fragment", `https://link.trustoverip.org/t?${ok}`],
  ["a missing _from", `${BASE}_id=${UUID}&_type=/vti/flow/hcp-connect/0.1`],
  ["a missing _id", `${BASE}_from=${CLIENT}&_type=/vti/flow/hcp-connect/0.1`],
  ["a missing _type", `${BASE}_from=${CLIENT}&_id=${UUID}`],
  ["_id twice", `${BASE}${ok}&_id=${UUID}`],
  ["an extra member (the old VTA DID)", `${BASE}${ok}&_vta=did:web:example.org`],
  ["an empty member", `${BASE}${ok}&`],
  ["another flow", `${BASE}_from=${CLIENT}&_id=${UUID}&_type=/vti/flow/agent-connect/0.1`],
  ["a did:key that is not Ed25519", `${BASE}_from=did:key:zDnaerDaTF5BXEavCrfRZEk316dpbLsfPDZ3WJ5hRTPFU2169&_id=${UUID}&_type=/vti/flow/hcp-connect/0.1`],
  ["a did:peer:2", `${BASE}_from=did:peer:2.Ez6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc&_id=${UUID}&_type=/vti/flow/hcp-connect/0.1`],
  ["an upper-case UUID", `${BASE}_from=${CLIENT}&_id=${UUID.toUpperCase()}&_type=/vti/flow/hcp-connect/0.1`],
  ["a urn:uuid _id", `${BASE}_from=${CLIENT}&_id=urn:uuid:${UUID}&_type=/vti/flow/hcp-connect/0.1`],
  ["a malformed percent-escape", `${BASE}${ok}`.replace("_id=", "_id=%E0%A4%A")],
  ["the old JSON QR", JSON.stringify({ vid: CLIENT, threadId: THREAD, vtaDid: "did:webvh:Qm:example.org" })],
];
for (const [name, link] of refused) {
  test(`connect link: refuses ${name}`, () => assert.equal(readHcpConnectLink(link), undefined));
}

test("connect link: 250 bytes are read, 252 are refused (the 251-byte limit)", () => {
  const padded = (n: number) => {
    const type = "https://link.trustoverip.org/vti/flow/hcp-connect/0.1";
    const escaped = [...type].map((c, i) => (i < n ? `%${c.charCodeAt(0).toString(16).toUpperCase()}` : c)).join("");
    return `${BASE}_from=${CLIENT}&_id=${UUID}&_type=${escaped}`;
  };
  assert.equal(bytes(padded(28)), 250);
  assert.deepEqual(readHcpConnectLink(padded(28)), { clientVid: CLIENT, uuid: UUID, threadId: THREAD });
  assert.equal(bytes(padded(29)), HCP_LINK_MAX_BYTES + 1);
  assert.equal(readHcpConnectLink(padded(29)), undefined);
});

test("connect link: never written for a VID or threadId the reader would refuse", () => {
  assert.throws(() => hcpConnectLink({ clientVid: "did:peer:2.Ez6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc", threadId: THREAD }), /not an Ed25519 did:key/);
  assert.throws(() => hcpConnectLink({ clientVid: CLIENT, threadId: UUID }), /urn:uuid/);
  assert.throws(() => hcpConnectLink({ clientVid: CLIENT, threadId: `urn:uuid:${UUID.toUpperCase()}` }), /urn:uuid/);
  assert.throws(() => pairingFor("did:web:example.org", THREAD), /not an Ed25519 did:key/);
  assert.equal(isEd25519DidKey(CLIENT), true);
  assert.equal(isEd25519DidKey("did:peer:2.Ez6LS"), false);
});

test("identityFromSeed: an Ed25519 did:key whose TSP key is the X25519 key its did:key document (and the mediator login) derives", () => {
  const seed = new Uint8Array(32).fill(0x61); // DEMO ONLY
  const identity = identityFromSeed(seed);
  assert.ok(isEd25519DidKey(identity.vid), identity.vid);
  assert.equal(identity.vid, identityFromKeys(seed, new Uint8Array(32)).vid);
  assert.deepEqual(identity.decryptionKey, base64urlnopad.decode(didKeyLogin(identity).jwk.d!));
  assert.equal(publicKeysOf(identity).encryptionKey.length, 32);
  assert.throws(() => identityFromSeed(new Uint8Array(31)), /32 bytes/);
  // A pairing for this identity is a link Keyring reads.
  const pairing = pairingFor(identity.vid, THREAD);
  assert.equal(readHcpConnectLink(pairing.link)?.clientVid, identity.vid);
});
