// "Telling…": after the person revokes a grant, was the agent told?
//
// The per-grant rule (the Keyring "Telling…" proposal; question 59 and the
// review of trust-tasks #1408 settled on the per-grant audit event):
//
//   1. The answer is the `revocation.notified` audit event for THIS grantId
//      (hcp/audit/read, HCP 8.2): `data.outcome` `delivered` means told at the
//      event's timestamp, `abandoned` means not told. Events for another grant
//      of the same client are ignored.
//   2. "Nothing to tell": no notice is due when the agent never received
//      anything under the grant (HCP 6.2.2; hcp/grants/revoked). The grant is
//      then absent from the summary's `grants` for the client (a client is
//      listed only once it received context), or the audit log has no
//      `context.read` for it with a non-empty `disclosed`.
//   3. Fallback, best effort: when audit/read is refused or malformed, the
//      summary's per-client `notification` (it covers the client's most recent
//      notice only), with `delivered` counted only when `usableUntil` is not
//      before the revoke.
//   4. Bound: a notice is retried for up to 24 hours (hcp/grants/revoked);
//      with no final answer by the revoke + 24 h + a 1 h margin, the state is
//      "not told".
//
// Final states (told, notTold, nothingToTell, ended, disconnected) never go back.

/** One `hcp/_shared/0.1` AuditEvent, the members this rule reads. */
export interface AuditEvent {
  eventId: string;
  eventType: string;
  timestamp: string;
  participants: { initiator: { role: string; id: string } } & Record<string, unknown>;
  grantId: string | null;
  disclosed?: { entryId: string; version: number; useUntil: string }[];
  data?: Record<string, unknown>;
  [member: string]: unknown;
}

/** One client in the `hcp/disclosures/summary` response, the members this rule reads. */
export interface ClientSummary {
  client: { id: string; name: string };
  grants: { grantId: string; status: string }[];
  usableUntil: string | null;
  notification: "delivered" | "abandoned" | "none";
  [member: string]: unknown;
}

/** How long a notice may be retried (hcp/grants/revoked: up to 24 hours after the first attempt). */
export const NOTICE_WINDOW_SECONDS = 24 * 3600;
/** Margin over the window: when the first attempt starts, and the audit row's own delay. */
export const TELLING_MARGIN_SECONDS = 3600;
/** How far before the revoke instant a notified event is still read (the audit row may lag by up to 60 s). */
export const AUDIT_SKEW_SECONDS = 60;

export type TellingState =
  | { state: "telling"; source: "audit" | "summary"; revokedAt: string }
  | { state: "told"; source: "audit" | "summary"; revokedAt: string; at: string }
  | { state: "notTold"; source: "audit" | "summary" | "bound"; revokedAt: string; usableUntil?: string }
  | { state: "nothingToTell"; source: "audit" | "summary"; revokedAt: string }
  | { state: "ended"; source: "audit"; revokedAt: string }
  | { state: "disconnected"; source: "audit"; revokedAt: string };

export const FINAL_STATES: ReadonlySet<TellingState["state"]> = new Set(["told", "notTold", "nothingToTell", "ended", "disconnected"]);

export interface TellingInput {
  grantId: string;
  /** The client's VID. */
  client: string;
  /** When the revoke succeeded, on this client's clock: used until the `grant.revoked` event is seen. */
  localRevokedAt: string;
  /** The grant's `expiresAt`, when known: a revoke answered after it found an expired grant. */
  grantExpiresAt?: string;
  now: number;
  /** The client's events since the grant was approved (all pages), or why they could not be read. */
  audit: { ok: true; events: AuditEvent[] } | { ok: false; reason: string };
  /** The summary for the client, or why it could not be read. Not needed when the audit log already answers. */
  summary?: { ok: true; clients: ClientSummary[] } | { ok: false; reason: string };
}

const at = (s: string) => Date.parse(s);

/** The latest `useUntil` among the copies disclosed under the grant (HCP 6.2.4's "last copy usable"). */
function maxUseUntil(events: AuditEvent[], grantId: string): string | undefined {
  let max: string | undefined;
  for (const e of events) {
    if (e.eventType !== "context.read" || e.grantId !== grantId) continue;
    for (const d of e.disclosed ?? []) if (max === undefined || at(d.useUntil) > at(max)) max = d.useUntil;
  }
  return max;
}

/** Whether the grant is listed for the client in the summary (a client is listed only after it received context). */
function inSummary(clients: ClientSummary[], client: string, grantId: string): ClientSummary | undefined {
  const c = clients.find((x) => x.client.id === client);
  return c !== undefined && c.grants.some((g) => g.grantId === grantId) ? c : undefined;
}

/** Applies the per-grant rule to what was read. Pure: the caller does the reads. */
export function tellingState(input: TellingInput): TellingState {
  const { grantId, client, now } = input;

  if (input.audit.ok) {
    const events = input.audit.events;
    const revoked = events.find((e) => e.eventType === "grant.revoked" && e.grantId === grantId);
    const revokedAt = revoked?.timestamp ?? input.localRevokedAt;
    if (revoked?.participants.initiator.role === "context-client") return { state: "disconnected", source: "audit", revokedAt };

    // 1. The notice outcome for this grant, and only this grant.
    const notified = events
      .filter((e) => e.eventType === "revocation.notified" && e.grantId === grantId && at(e.timestamp) >= at(revokedAt) - AUDIT_SKEW_SECONDS * 1000)
      .sort((a, b) => at(b.timestamp) - at(a.timestamp))[0];
    const outcome = notified?.data?.outcome;
    if (notified !== undefined && outcome === "delivered") return { state: "told", source: "audit", revokedAt, at: notified.timestamp };
    if (notified !== undefined && outcome === "abandoned") {
      const last = notified.data?.lastUseUntil;
      const usableUntil = typeof last === "string" ? last : maxUseUntil(events, grantId);
      return usableUntil === undefined ? { state: "notTold", source: "audit", revokedAt } : { state: "notTold", source: "audit", revokedAt, usableUntil };
    }

    // An expired grant gets no grant.revoked event and no notice.
    if (revoked === undefined && input.grantExpiresAt !== undefined && at(input.localRevokedAt) >= at(input.grantExpiresAt)) {
      return { state: "ended", source: "audit", revokedAt };
    }

    // 2. Nothing to tell: nothing was disclosed under the grant.
    const disclosed = events.some((e) => e.eventType === "context.read" && e.grantId === grantId && (e.disclosed?.length ?? 0) > 0);
    if (!disclosed) return { state: "nothingToTell", source: "audit", revokedAt };
    if (input.summary?.ok === true && inSummary(input.summary.clients, client, grantId) === undefined) {
      return { state: "nothingToTell", source: "summary", revokedAt };
    }

    // 4. The bound.
    if (now > at(revokedAt) + (NOTICE_WINDOW_SECONDS + TELLING_MARGIN_SECONDS) * 1000) {
      const usableUntil = maxUseUntil(events, grantId);
      return usableUntil === undefined ? { state: "notTold", source: "bound", revokedAt } : { state: "notTold", source: "bound", revokedAt, usableUntil };
    }
    return { state: "telling", source: "audit", revokedAt };
  }

  // 3. Fallback: the summary, best effort.
  const revokedAt = input.localRevokedAt;
  const bound = now > at(revokedAt) + (NOTICE_WINDOW_SECONDS + TELLING_MARGIN_SECONDS) * 1000;
  if (input.summary?.ok !== true) return bound ? { state: "notTold", source: "bound", revokedAt } : { state: "telling", source: "summary", revokedAt };
  const c = inSummary(input.summary.clients, client, grantId);
  if (c === undefined) return { state: "nothingToTell", source: "summary", revokedAt };
  const usable = c.usableUntil;
  if (c.notification === "delivered" && usable !== null && at(usable) >= at(revokedAt)) {
    return { state: "told", source: "summary", revokedAt, at: usable };
  }
  if (c.notification === "abandoned" && usable !== null && at(usable) >= at(revokedAt) - NOTICE_WINDOW_SECONDS * 1000) {
    return { state: "notTold", source: "summary", revokedAt, usableUntil: usable };
  }
  if (bound) return usable === null ? { state: "notTold", source: "bound", revokedAt } : { state: "notTold", source: "bound", revokedAt, usableUntil: usable };
  return { state: "telling", source: "summary", revokedAt };
}

/** One line for the person, per state. */
export function tellingText(name: string, s: TellingState, now: number): string {
  switch (s.state) {
    case "telling":
      return `Revoked. Telling "${name}"…`;
    case "told":
      return `Revoked. "${name}" was told at ${s.at}.`;
    case "notTold":
      return s.usableUntil === undefined
        ? `Revoked. We couldn't tell "${name}".`
        : `Revoked. We couldn't tell "${name}". Anything it read ${at(s.usableUntil) > now ? "stops" : "stopped"} being usable at ${s.usableUntil}.`;
    case "nothingToTell":
      return `Revoked. "${name}" hadn't read anything, so there was nothing to tell.`;
    case "ended":
      return `"${name}" had already expired, so there was nothing to tell.`;
    case "disconnected":
      return `"${name}" had already disconnected, so there was nothing to tell.`;
  }
}
