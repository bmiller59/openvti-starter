# @starter/hcp-mgmt-standin

A stand-in for the person's side of HCP, the [Human Context Protocol](https://github.com/loyalagents/hcp-spec/blob/b790561/spec/2.0-draft-3/specification.md)
(2.0-draft-3): the **Management Client** role that the Keyring wallet plays on the person's phone. It exists so the
HCP demo, and a CI path for it, can run before Keyring is ready, and without a phone. It is not a wallet: it holds one
enrolled DID's keys in memory and decides by policy or at a terminal prompt.

It:

1. receives the VTA's `task-consent/request` for an agent's held `hcp/grants/request`, checks it, matches it to the QR
   the person scanned (on the thread), and prints the effects as a plain-text checklist;
2. approves or declines by policy or prompt, and sends a signed `task-consent/decision`;
3. seeds the person's context with `hcp/entries/create`;
4. revokes a grant with `hcp/grants/revoke`, then reports "Telling…" until the agent was told, or there was nothing to
   tell, from the grant's own audit event.

Every request it sends is tokenless (question 56): the request proof, made for `authentication` by the DID the person
enrolled as their Management Client (the VTA's admin DID), is the authentication. The decision's proof is made for
`assertionMethod`. It is **tested against a fake VTA and has not run against a live one**: the VTA side is still being
built (see [What is still to do](#what-is-still-to-do)). Node 22+.

## Example

```ts
import { HcpManagementStandin, approveAll, tellingText } from "@starter/hcp-mgmt-standin";

const standin = new HcpManagementStandin({ identity, provider, carrier, policy: approveAll() }); // identity: the enrolled admin DID
standin.scanned(qrText, number);               // the agent's QR (the HCP connect link), and the number the person typed
const prompted = await standin.receive(wire);    // the VTA's consent request, sealed; send back the sealed `prompted`
await standin.decide(threadId);                  // the policy decides; the decision goes to the VTA

await standin.createEntry({ text: "Prefers vegetarian meals on flights.", categories: ["travel_preferences"] });

const revoked = await standin.revoke(grantId);
const told = await standin.watchTelling(
  { grantId, client: vid, revokedAt: revoked.revokedAt },
  { onState: (s) => console.log(tellingText("Wayfare booking agent", s, Date.now())) },
);
```

A runnable version with both sides, offline, is [`examples/end-to-end.ts`](examples/end-to-end.ts): the person seeds a
memory, the agent client asks and is held, the person scans, reads the checklist and approves, the agent queries, the
person revokes and watches "Telling…" until the notice is delivered and it reads "told", and the agent's next query
has no grant. `test/example.test.ts` runs it.

```sh
npm run example -w @starter/hcp-mgmt-standin
npm run example -w @starter/hcp-mgmt-standin -- --prompt    # decide at the terminal
```

## API

| | |
|---|---|
| `new HcpManagementStandin(options)` | `identity` (the enrolled admin DID: an `AgentIdentity` from the agent client's `identityFromKeys`), `provider` (the VTA's VID and TSP keys), `carrier`, `policy`; optional `clock`, `newId`, `resolveDid` (so a did:webvh VTA's proofs verify), `proofVerifier`, `observer`, `subjectId` (the person's `subject.id` a create answered in an earlier run). |
| `scanned(qrText, number?)` or `scanned({ vid, threadId, number? })` | What the person scanned. The QR text is read as Keyring reads it, as the HCP connect link `https://link.trustoverip.org/t#_from=<Ed25519 did:key>&_id=<uuid>&_type=/vti/flow/hcp-connect/0.1` (`readHcpConnectLink`; `threadId` = `urn:uuid:<_id>`); anything else, such as the old JSON QR, throws. A typed `number` that is not the pairing number of that thread and VID throws. Returns the scan. |
| `receive(wire)` | One sealed `task-consent/request` from the VTA. Runs the SPEC §7.2 pipeline, then: an `authentication` proof by the VTA, not expired, `taskType` `hcp/grants/request`, `parentThreadId` a scanned thread, its `hcpClient` (and `requester`) the scanned VID. Returns the sealed `prompted`, or `refused` with a reason. |
| `pending()`, `decide(threadId)` | The requests waiting for the person; `decide` gives one to the policy and sends `task-consent/decision` 0.2 (`assertionMethod`, echoing `challenge` and `payloadDigest`). Returns `approved`, `declined` or `refused` (the VTA's code). |
| `revoke(grantId)` | `hcp/grants/revoke`. `revokedAt` is the response's `issuedAt`. |
| `audit(filter)`, `summary(filter)` | `hcp/audit/read` (every page, following `nextCursor`) and `hcp/disclosures/summary`. |
| `telling({ grantId, client, revokedAt, approvedAt?, grantExpiresAt? })`, `watchTelling(input, { intervalSeconds, maxPolls, onState })` | One read of "Telling…", and a bounded poll until a final state. See below. |
| `createEntry({ text, categories, language? })` | `hcp/entries/create`: `person-declared`, under no grant. Answers `created` with the whole `Entry` and `created` (its `id`, `subjectId`, `version`). The `subject.id` sent is `standin.subjectId`, the one the VTA last answered, or a `urn:uuid:` placeholder before any. |
| `readChecklist(effects)`, `renderChecklist(checklist)`, `parseEffect(effect)` | The consent effects, read and printed. |
| `approveAll()`, `declineAll(reason?)`, `promptPolicy(io)`, `terminalIo()` | Policies. |
| `tellingState(input)`, `tellingText(name, state, now)` | The "Telling…" rule as a pure function, and one line of text per state. |

### Consent: the effects checklist

The VTA writes one effect per item the person must be told (HCP 6.1.6). The kinds and their `detail` are the V0
contract in the VTA's design (VTI `docs/05-design-notes/hcp.md` §5.1): `hcpClient` (`clientId`, `name`, `operator`),
`hcpCategory` (one per category: `category`, `description`, `actions`), `hcpPurpose` (one per purpose: `purpose`,
`description`; where an access detail names no purpose, one with `choose: true` that names the purpose approving
allows), `hcpUseUntil` (`maxUseSeconds`), `hcpGrantTerm`
(`persistence`, `expiresAt`) and `hcpDirectives` (`followsDirectives`).

- They are read in any order and printed in the contract's order, one `[ ]` line each.
- A kind the stand-in does not know, or a known kind whose `detail` has the wrong shape, falls back to its `summary`,
  printed last. The approval binds to the payload digest, so a fallback loses only structure.
- The consent request carries no grantId, and none is read: the VTA assigns it only when it issues the grant. The
  request is matched on the thread: its `parentThreadId` must be the `threadId` the person scanned.
- A purpose with `choose: true` names the purpose approving allows: the VTA grants its first configured purpose where
  the agent named none (VTI A3). It is printed as that, never as a fact the agent stated; there is nothing to pick,
  and the decision carries no purpose. One without a `purpose` falls back to its summary.

### Revocation: "Telling…"

After a revoke, the stand-in reports one of `telling`, `told` (at a time), `notTold` (with when anything the agent
read stops being usable), `nothingToTell`, `ended` or `disconnected`. The last five are final. The rule is per grant:

1. **The grant's own event.** `hcp/audit/read` for the client from the grant's approval: the `revocation.notified`
   event whose `grantId` is this grant gives `told` (`data.outcome: delivered`) or `notTold` (`abandoned`, with
   `data.lastUseUntil` where the VTA gives one, else the latest `useUntil` disclosed under the grant; VTI's event
   carries only `data.outcome` and `data.noticeId`). An event for another grant of the same client, or from before the revoke, is ignored.
   The revoke instant is the `grant.revoked` event's timestamp once seen.
2. **Nothing to tell.** No notice is due when nothing was disclosed under the grant (HCP 6.2.2): no `context.read`
   event for it with a non-empty `disclosed`, or the grant absent from the client's `grants` in
   `hcp/disclosures/summary` (a client is listed only once it received context).
3. **Fallback, best effort.** When `hcp/audit/read` is refused or malformed, the summary's per-client
   `notification`, which covers only the client's most recent notice: `delivered` counts only when its `usableUntil`
   (the delivery time) is not before the revoke.
4. **The bound.** A notice is retried for up to 24 hours. With no final answer by the revoke + 24 h + a 1 h margin,
   the state is `notTold`, with the latest `useUntil` disclosed under the grant.

`ended` (no `grant.revoked` event, and the revoke came after the grant's expiry) and `disconnected` (the agent had
relinquished the grant) are read from the audit log too.

## Shared pieces: the agent client's public exports

The stand-in imports from `@starter/hcp-agent-client`'s public exports only: `AgentIdentity` and `identityFromKeys`
(the admin DID's keys), `PeerKeys`, `Carrier`, `Clock`/`systemClock`/`randomId`, `pairingNumber` (the number check)
and `ResolvingProofVerifier` (did:webvh proofs from a VTA). It never reaches into the agent client's source files, and
the agent client does not import from this package, so the agent client stays as it was; this package is the leaf.

- *Why import:* the verifier and the did:webvh resolution are the security-sensitive parts, and two copies would drift;
  the pairing number must be the same function the agent uses; the stand-in's carrier is the agent client's `Carrier`
  type, so a `MediatorCarrier` fits it as it is.
- *Why not duplicate:* duplicating would only avoid a dependency between two packages that ship together on one branch.
- *What is duplicated:* the ajv payload validator (`src/validate.ts`, about 20 lines), because the agent client does
  not export its own and exporting it would change that package.

The tests and the example also use the agent client's vendored reference provider (`../hcp-agent-client/test/`) by
relative path, rather than vendoring a second copy.

## Tests

```sh
npm test -w @starter/hcp-mgmt-standin
```

Hermetic: no network, fixed keys, identifiers and clock (the reference World's).

- `effects.test.ts`: the six kinds in any order, unknown kinds and bad details, the checklist text, the policies and
  the prompt.
- `telling.test.ts`: the "Telling…" rule over audit events and summaries built from the specifications' examples, each
  checked against its schema: told, an event for another grant ignored, an earlier notice ignored, abandoned, nothing to
  tell (audit and summary), disconnected, ended, the bound, and the summary fallback.
- `spec-examples.test.ts`: the specifications' own examples
  ([`test/fixtures/spec-examples.json`](test/fixtures/spec-examples.json), extracted unmodified at the commit it records)
  validate against the schemas of the modules this package uses.
- `standin.test.ts`: the stand-in and the real agent client against the fake VTA (below): consent matched on the scanned
  thread and number, the checklist, effects reordered with an unknown kind, decline, an unscanned thread, a different
  client, the purpose choice, seed and query, revoke, "Telling…", the notice and "told", nothing to tell, abandoned,
  the summary fallback, tokenless governance and another DID refused, and the audit read's paging.
- `example.test.ts`: runs `examples/end-to-end.ts`.

**The fake VTA** (`test/fake-vta.ts`). The vendored reference provider (the Trust Tasks repository's
`examples/hcp-demo-ts`, the shared HCP test vectors) answers the agent's grant request, hold and query, unmodified. It
has no consent request, audit log, summary, tokenless revoke or create, so the fake adds them around it, in the VTA's
shapes, as VTI main's merged HCP provider answers (A3, A4, A5, the A9 transcript) and A6 reads its log: a held request
raises a VTA-signed `task-consent/request` with `parentThreadId` on the held thread and the six effect kinds; a decision
approves or declines the hold (`task-consent/decision:noPending` once the request has lapsed); governance is accepted
from the admin DID only; audit events follow the `hcp/_shared/0.1` AuditEvent shape as A6 projects them, and a cursor
works only with the filters it was issued for; the revocation notice (threadId = its `noticeId`) goes out only when
something was disclosed, and only when the test says, so "Telling…" can be seen first; a non-retryable error in answer
abandons it. Entries the person creates are added to the reference provider's
query answers, re-signed with the VTA's key.

## What is still to do

- **A live VTA.** The consent request (A3), the notices (A5), query and create (A4) and the spine (A8) are merged in
  VTI main; the audit log and summary (A6) are in review. No VTA release carries them yet, and the starter's VTA image
  is built without the `hcp` feature, so this package runs only against the fake.
- **Carriage.** Against a live VTA the stand-in's `carrier` reaches the VTA over TSP from the admin DID (for example a
  `MediatorCarrier` from the agent client, with the admin DID as its identity), and `receive` is fed the consent
  requests its mediator delivers. Not wired or checked live.

## Assumptions and open questions

- **The effects contract** is VTI `docs/05-design-notes/hcp.md` §5.1 at VTI commit 216fd014b (blob 06537e4f6f85).
- **No grantId before approval.** The consent request is matched on the thread (`parentThreadId`), never a grantId.
  The grant's id is learnt from the agent's grant (here) or, on a phone, the earliest `grant.issued` after approval.
- **The decision's thread.** The decision is a new document on its own thread; the VTA matches it on `challenge` and
  `payloadDigest`, as its own approver code does.
- **The entry's subject** for a tokenless create is the VTA's, not the admin DID: the person's pairwise id for the
  Management Client's VID (`pairwise_subject_id`), which a client cannot compute. The VTA answers the whole `Entry`
  to the Management Client (VTI demo contract item 9). Since VTI #2905 (main `1cb1ab7f0a`) the VTA ignores the
  `subject.id` a tokenless create sends and stores and answers the person's own pairwise id,
  `urn:vti:hcp:subject:<hex>`. The stand-in sends a `urn:uuid:` placeholder on the first create, caches the
  `subject.id` that create's `Entry` answers (`standin.subjectId`) and sends it from then on; the answer always wins
  over a cached one. Keyring follows the same rule. `record.provenance.source` is
  `management-client`, which `hcp/entries/create` does not fix.
- **The task shapes** are the prebuilt modules of `@openvtc/trust-tasks` 0.31.11, the pin the agent client uses;
  `spec-examples.test.ts` checks they agree with the specifications' examples.
