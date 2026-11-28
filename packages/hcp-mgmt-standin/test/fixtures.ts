// Fixtures built from the specifications' own examples (test/fixtures/spec-examples.json,
// extracted unmodified at the commit it records). Each builder starts from an
// example and changes only the members a case needs; the tests check every
// fixture against its schema before using it.

import { readFileSync } from "node:fs";

import type { AuditEvent, ClientSummary } from "../src/index.js";

interface Example {
  type: string;
  payload: any;
}
export const SPEC_EXAMPLES = JSON.parse(readFileSync(new URL("./fixtures/spec-examples.json", import.meta.url), "utf8")) as {
  commit: string;
  specs: Record<string, { blob: string; examples: Example[] }>;
};

export function example(spec: string, typeSuffix: string, index = 0): any {
  const found = SPEC_EXAMPLES.specs[spec]!.examples.filter((e) => e.type.endsWith(typeSuffix));
  if (found[index] === undefined) throw new Error(`no example ${spec} ${typeSuffix} #${index}`);
  return structuredClone(found[index].payload);
}

export const CLIENT = "https://booking-agent.example/client";
export const GRANT = "urn:uuid:5e7a9c1b-3d4f-4a6b-8c0e-2f4a6c8e0b28";
export const OTHER_GRANT = "urn:uuid:8a0c2e4f-6b7d-4f9a-b1c3-5d7f9b1d3e64";
export const APPROVED_AT = "2026-11-24T09:00:00Z";
export const REVOKED_AT = "2026-11-24T10:30:00Z";

/** The audit/read example's context.read event (a read under GRANT that disclosed one entry). */
export function contextRead(overrides: Partial<AuditEvent> = {}): AuditEvent {
  const e = example("hcp/audit/read/0.1", "#response", 0).events[0] as AuditEvent;
  return { ...e, ...overrides };
}

/** A grant.revoked event for `grantId`, built on the example event. */
export function grantRevoked(grantId: string, timestamp: string, role = "management-client"): AuditEvent {
  const e = contextRead();
  delete e.disclosed;
  delete e.categories;
  return {
    ...e,
    eventId: "urn:uuid:2b3c4d5e-6f70-4812-9a3b-4c5d6e7f8091",
    eventType: "grant.revoked",
    timestamp,
    participants: { initiator: { role, id: role === "context-client" ? CLIENT : "did:key:z6MkFakeAdmin" }, provider: e.participants.provider },
    purpose: null,
    purposeDescription: null,
    grantId,
    data: {},
  } as AuditEvent;
}

/** A revocation.notified event for `grantId` (HCP 8.2: `data.outcome`, `attempts`, `lastUseUntil`). */
export function notified(grantId: string, outcome: "delivered" | "abandoned", timestamp: string): AuditEvent {
  const e = grantRevoked(grantId, timestamp);
  return {
    ...e,
    eventId: outcome === "delivered" ? "urn:uuid:3c4d5e6f-7081-4923-ab4c-5d6e7f809102" : "urn:uuid:4d5e6f70-8192-4a34-bc5d-6e7f80910213",
    eventType: "revocation.notified",
    participants: { initiator: { role: "hcp-provider", id: "https://context.provider.example" }, provider: e.participants.provider },
    data: { outcome, attempts: outcome === "delivered" ? 1 : 12, lastUseUntil: "2026-11-24T22:00:01Z" },
  } as AuditEvent;
}

/** The summary example's first client (Table Finder, GRANT), changed as given. */
export function clientSummary(overrides: Partial<ClientSummary> = {}): ClientSummary {
  const c = example("hcp/disclosures/summary/0.1", "#response").clients[0] as ClientSummary;
  return { ...c, ...overrides };
}
