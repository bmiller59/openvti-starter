import assert from "node:assert/strict";
import { test } from "node:test";
import { consentLines, labImages, stackDefault, PHONE_SESSION_MS, renewWallet } from "../lib/demo-hcp.js";

test("the lab runs on the images `images:pull` leaves for the current pins, not the kit's older default", () => {
  const i = labImages({ vta: { version: "0.111.0", ref: "34414d8fabcdef" }, mediator: { version: "0.57.0", ref: "f00e34d50000" } });
  assert.deepEqual(i, { vta: "vta:0.111.0-34414d8f", mediator: "mediator:0.57.0-f00e34d5" });
});

test("the images the lab needs are read from its stack script", () => {
  const sh = 'export REDIS_IMAGE="${REDIS_IMAGE:-redis:7.4.6-alpine}"\nexport FRONT_IMAGE="${FRONT_IMAGE:-caddy@sha256:0c99}"';
  assert.equal(stackDefault(sh, "REDIS_IMAGE"), "redis:7.4.6-alpine");
  assert.equal(stackDefault(sh, "FRONT_IMAGE"), "caddy@sha256:0c99");
  assert.equal(stackDefault(sh, "NOPE"), undefined);
});

test("the stand-in phone prints the VTA's sentence for each effect, else every field but the digests", () => {
  assert.deepEqual(consentLines({ challenge: "c", effects: [{ summary: "read: profile." }, { summary: "For: a task." }] }), ["read: profile.", "For: a task."]);
  assert.deepEqual(consentLines({ challenge: "c", payloadDigest: "d", requester: "did:key:z", categories: ["profile"] }), ["requester: did:key:z", 'categories: ["profile"]']);
});

test("a renewed phone session closes the old one first and keeps what it had not shown", async () => {
  const said: string[] = [];
  const old = { inbox: ["consent"] as unknown[], close: () => void said.push("closed") };
  const fresh = await renewWallet(old, async () => {
    said.push("opened");
    return { inbox: ["later"] as unknown[], close: () => {} };
  });
  assert.deepEqual(said, ["closed", "opened"]);
  assert.deepEqual(fresh.inbox, ["consent", "later"]);
  assert.ok(PHONE_SESSION_MS < 15 * 60_000);
});
