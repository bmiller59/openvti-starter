// The per-grant "Telling…" rule over audit events and summaries built from the
// specifications' examples. Each fixture is checked against its schema first.

import assert from "node:assert/strict";
import { test } from "node:test";

import * as auditRead from "@openvtc/trust-tasks/hcp/audit/read/0.1/payload";
import * as summaryTask from "@openvtc/trust-tasks/hcp/disclosures/summary/0.1/payload";

import { schemaErrors, tellingState, tellingText, type AuditEvent, type ClientSummary, type TellingInput } from "../src/index.js";
import { CLIENT, GRANT, OTHER_GRANT, REVOKED_AT, clientSummary, contextRead, grantRevoked, notified } from "./fixtures.js";

const valid = (events: AuditEvent[]) => {
  assert.deepEqual(schemaErrors(auditRead.RESPONSE_PAYLOAD_SCHEMA, { events }), []);
  return events;
};
const validSummary = (clients: ClientSummary[]) => {
  assert.deepEqual(schemaErrors(summaryTask.RESPONSE_PAYLOAD_SCHEMA, { clients }), []);
  return clients;
};

const at = (iso: string) => Date.parse(iso);
const HOUR = 3600 * 1000;
const base = (events: AuditEvent[], now = at(REVOKED_AT) + 60_000): TellingInput => ({
  grantId: GRANT,
  client: CLIENT,
  localRevokedAt: REVOKED_AT,
  now,
  audit: { ok: true, events: valid(events) },
});
// The example's context.read names the client by URL; the rule matches on grantId and the caller's client filter.
const READ = contextRead({ timestamp: "2026-11-24T10:00:01Z" });

test("told: the revocation.notified event for this grant, delivered", () => {
  const s = tellingState(base([READ, grantRevoked(GRANT, REVOKED_AT), notified(GRANT, "delivered", "2026-11-24T10:30:05Z")]));
  assert.deepEqual(s, { state: "told", source: "audit", revokedAt: REVOKED_AT, at: "2026-11-24T10:30:05Z" });
  assert.equal(tellingText("Table Finder", s, at(REVOKED_AT)), `Revoked. "Table Finder" was told at 2026-11-24T10:30:05Z.`);
});

test("telling: no notified event yet for this grant; one for another grant of the same client is ignored", () => {
  const s = tellingState(base([READ, grantRevoked(GRANT, REVOKED_AT), notified(OTHER_GRANT, "delivered", "2026-11-24T10:30:05Z")]));
  assert.equal(s.state, "telling");
  assert.equal(tellingText("Table Finder", s, at(REVOKED_AT)), `Revoked. Telling "Table Finder"…`);
});

test("telling: a notified event for this grant from before the revoke (an earlier notice) is ignored", () => {
  const s = tellingState(base([READ, grantRevoked(GRANT, REVOKED_AT), notified(GRANT, "delivered", "2026-11-24T10:00:00Z")]));
  assert.equal(s.state, "telling");
});

test("R is the grant.revoked event's timestamp, not the local clock", () => {
  const s = tellingState({ ...base([READ, grantRevoked(GRANT, "2026-11-24T10:29:58Z")]), localRevokedAt: "2026-11-24T10:30:03Z" });
  assert.equal(s.revokedAt, "2026-11-24T10:29:58Z");
});

test("not told: abandoned, with the last-usable time from the event", () => {
  const s = tellingState(base([READ, grantRevoked(GRANT, REVOKED_AT), notified(GRANT, "abandoned", "2026-11-25T10:30:00Z")]));
  assert.deepEqual(s, { state: "notTold", source: "audit", revokedAt: REVOKED_AT, usableUntil: "2026-11-24T22:00:01Z" });
});

test("nothing to tell: nothing was disclosed under the grant", () => {
  const empty = contextRead({ disclosed: [] });
  assert.equal(tellingState(base([grantRevoked(GRANT, REVOKED_AT)])).state, "nothingToTell");
  assert.equal(tellingState(base([empty, grantRevoked(GRANT, REVOKED_AT)])).state, "nothingToTell");
  // Control: a read that disclosed something means a notice is due.
  assert.equal(tellingState(base([READ, grantRevoked(GRANT, REVOKED_AT)])).state, "telling");
});

test("nothing to tell: the grant is absent from the summary's grants for the client", () => {
  const input = base([READ, grantRevoked(GRANT, REVOKED_AT)]);
  const other = validSummary([clientSummary({ grants: [{ grantId: OTHER_GRANT, status: "revoked" }] })]);
  assert.deepEqual(tellingState({ ...input, summary: { ok: true, clients: other } }), { state: "nothingToTell", source: "summary", revokedAt: REVOKED_AT });
  assert.equal(tellingState({ ...input, summary: { ok: true, clients: validSummary([]) } }).state, "nothingToTell");
  const listed = validSummary([clientSummary({ grants: [{ grantId: GRANT, status: "revoked" }] })]);
  assert.equal(tellingState({ ...input, summary: { ok: true, clients: listed } }).state, "telling");
});

test("disconnected: the agent had relinquished the grant", () => {
  assert.equal(tellingState(base([READ, grantRevoked(GRANT, REVOKED_AT, "context-client")])).state, "disconnected");
});

test("ended: no grant.revoked event, and the revoke came after the grant's expiry", () => {
  assert.equal(tellingState({ ...base([READ]), grantExpiresAt: "2026-11-24T10:00:00Z" }).state, "ended");
  assert.equal(tellingState({ ...base([READ]), grantExpiresAt: "2026-11-24T14:00:00Z" }).state, "telling");
});

test("the bound: no final event by the revoke + 24 h + 1 h, so not told, with the last copy's useUntil", () => {
  const events = [READ, grantRevoked(GRANT, REVOKED_AT)];
  assert.equal(tellingState(base(events, at(REVOKED_AT) + 25 * HOUR)).state, "telling");
  assert.deepEqual(tellingState(base(events, at(REVOKED_AT) + 25 * HOUR + 1000)), { state: "notTold", source: "bound", revokedAt: REVOKED_AT, usableUntil: "2026-11-24T22:00:01Z" });
});

test("fallback when audit/read is refused: the summary, best effort", () => {
  const input = (clients: ClientSummary[] | undefined, now = at(REVOKED_AT) + 60_000): TellingInput => ({
    grantId: GRANT,
    client: CLIENT,
    localRevokedAt: REVOKED_AT,
    now,
    audit: { ok: false, reason: "unsupportedType" },
    ...(clients === undefined ? {} : { summary: { ok: true as const, clients: validSummary(clients) } }),
  });
  const revokedG = [{ grantId: GRANT, status: "revoked" }];
  // Delivered, at or after the revoke: told, at the summary's usableUntil (the time of delivery).
  assert.deepEqual(tellingState(input([clientSummary({ grants: revokedG, notification: "delivered", usableUntil: "2026-11-24T10:30:07Z" })])), {
    state: "told",
    source: "summary",
    revokedAt: REVOKED_AT,
    at: "2026-11-24T10:30:07Z",
  });
  // Delivered before the revoke: an earlier notice, so still telling.
  assert.equal(tellingState(input([clientSummary({ grants: revokedG, notification: "delivered", usableUntil: "2026-11-24T10:00:00Z" })])).state, "telling");
  assert.equal(tellingState(input([clientSummary({ grants: revokedG, notification: "none" })])).state, "telling");
  assert.equal(tellingState(input([clientSummary({ grants: revokedG, notification: "abandoned", usableUntil: "2026-11-24T22:00:01Z" })])).state, "notTold");
  // Not listed: nothing to tell.
  assert.equal(tellingState(input([clientSummary({ grants: [{ grantId: OTHER_GRANT, status: "active" }] })])).state, "nothingToTell");
  // The bound applies here too, and with no summary at all.
  assert.equal(tellingState(input([clientSummary({ grants: revokedG, notification: "none" })], at(REVOKED_AT) + 25 * HOUR + 1000)).state, "notTold");
  assert.equal(tellingState(input(undefined)).state, "telling");
  assert.equal(tellingState(input(undefined, at(REVOKED_AT) + 25 * HOUR + 1000)).state, "notTold");
});
