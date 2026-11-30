# @starter/hcp-agent-client

The AI agent's side of HCP, the [Human Context Protocol](https://github.com/loyalagents/hcp-spec/blob/b790561/spec/2.0-draft-3/specification.md)
(2.0-draft-3), carried as `hcp/*` Trust Tasks over TSP 1.0 (binding `tsp/0.3`). In HCP terms it is a
**Context Client**. It:

1. asks the person's provider (their VTA) for a grant with `hcp/grants/request`, shows a pairing QR (the HCP connect
   link Keyring scans) and number, and
   waits through the hold, resubmitting on the same thread;
2. queries the person's context with `hcp/entries/query` under the grant's token;
3. receives `hcp/grants/revoked` notices, deduplicates them on `noticeId`, drops the grant's token and every copy
   disclosed under it, and acknowledges; it also takes the VTA's `task-consent/granted` doorbell after approval
   (fire-and-forget: no reply, advisory only, reported through `onConsentGranted`);
4. gives a model **tools** ("get the user's travel preferences") that run the query behind the scenes. The token never
   enters the model's context (HCP 10.5).

It is an optional client that runs beside the stack, never inside the VTA. It is **tested against the shared HCP
reference provider and has not yet run against a live VTA** (see [What is still to do](#what-is-still-to-do)). Node 22+.

## Example

```ts
import { ContextTools, HcpAgentClient, didWebvhResolver, identityFromSeed, resolveProvider } from "@starter/hcp-agent-client";

const identity = identityFromSeed(seed);                           // an Ed25519 did:key: the only VID a connect link names
const resolveDid = didWebvhResolver(fetchText);                      // or any resolver for the VTA's DID method
const { keys: provider } = await resolveProvider(vtaDid, resolveDid); // the VTA's DID comes from configuration (VTA_DID)
const client = new HcpAgentClient({ identity, provider, carrier, resolveDid }); // carrier: moves sealed bytes to the VTA and back

const outcome = await client.requestGrant(
  {
    access: [{
      type: "https://hcp.example/spec/authorization/context-access",
      actions: ["read"],
      categories: ["general_preferences"],
      purposes: [{ code: "https://purposes.example/travel-booking", description: "Book trips that match how you like to travel" }],
    }],
  },
  { onPairing: (p) => console.log(`Scan ${p.link} and type ${p.number}`) }, // p.qr is the same link
);
if (outcome.kind !== "granted") throw new Error(`no grant: ${outcome.kind}`);

const tools = new ContextTools(client, {
  tools: [{
    name: "get_general_preferences",
    description: "The user's travel preferences, as they shared them.",
    categories: ["general_preferences"],
    purpose: "https://purposes.example/travel-booking",
  }],
});
// Give tools.definitions() to the model. When it calls a tool:
const result = await tools.call("get_general_preferences", { question: "How do they like to fly?" });
// result.text: the entries, the purpose and each one's "use until". Never the token.

// Notices arrive on the agent's own TSP route (its mediator):
const ack = await client.receive(sealedNotice);   // send `ack` back to the VTA, when present
```

Through the agent's mediator, a `MediatorCarrier` is the carrier and runs the receive loop:

```ts
// Log in to the mediator and open the WebSocket (@openvtc/pnm-core, as @starter/tsp-client does):
const { link, mediator, close } = await connectMediatorLink({ identity, mediatorDid, providerDid: vtaDid });
const mc = new MediatorCarrier({ identity, mediator, provider, link });
const client = new HcpAgentClient({ identity, provider, carrier: mc.carrier, resolveDid });
await mc.relate();                                                        // TSP relationship with the VTA
const loop = mc.run({ onInbound: (m) => client.receive(m), signal });    // notices in, acknowledgements back
```

A runnable version of all of this, offline, is [`examples/walkthrough.ts`](examples/walkthrough.ts): identity, the
mediator carrier, a grant held and then approved, a query through the tool layer, and a revocation notice through the
receive loop, against the vendored reference provider behind a fake mediator (the same setup as the tests). Four marked
lines say what to swap for a live VTA. `test/example.test.ts` runs it, so it stays in step with the API.

```sh
npm run example -w @starter/hcp-agent-client
```

## API

| | |
|---|---|
| `new HcpAgentClient(options)` | `identity`, `provider` (VID and TSP public keys), `carrier` (`(wire, { id, threadId }) => reply`); optional `resolveDid` (so a did:webvh VTA's proofs verify), `clock`, `newId`, `proofVerifier` (default: `ResolvingProofVerifier` over `resolveDid`, else did:key only), `maxHoldSeconds` (default 600), `clockSkewMs` (default 60 s, for reply freshness), `observer` (`sent`, `received`, `notice`: logs only, never a model; each gets a copy with every `accessToken` replaced by its `accessTokenDigest`, whose proof therefore no longer verifies; `notice` sees a message **before any check** and is untrusted), `onRevoked`, `onConsentGranted` (once per approval digest the VTA announces with `task-consent/granted`, with the threads `requestGrant` is still holding; advisory, the hold keeps resubmitting on its own schedule). |
| `discover()` | The provider's `hcp/*` Type URIs (`trust-task-discovery` 0.4). |
| `requestGrant(ask, { onPairing, onHeld, maxHoldSeconds })` | Sends the request; on each `trust-task-next-step` waits the hint's `retryAfter` (default 5 s when the hint is absent or invalid), counted from receipt, then resubmits a **new document** on the same thread. A `retryAfter` that reaches past `maxHoldSeconds` is waited only until the limit. Returns `granted` (the grant object, no token), `refused` (`code`, `message`) or `held` (gave up waiting). A grant response that arrives after a revocation notice for that grant is dropped and its token never stored: `refused` with the client's own code `grantRevoked`. |
| `resubmit(threadId)` | One resubmission. After approval the provider issues a **new token under the same grant**; the client keeps it beside the earlier ones, which stay valid until the grant ends. This is how to recover a lost response: the client never re-sends an earlier document and does not rely on a replay record. |
| `query(grantId, { query, purpose, categories?, maxEntries? })` | `entries` in the provider's relevance order, never filtered, reordered or padded by the client, each with its text, categories and `useUntil`. The client caps each `useUntil` at min(response + 1 h, grant `expiresAt`), where the response time is the earlier of the provider's `respondedAt` and the client's clock. On `hcp:invalidToken` it forgets the grant at once. Returns `no-grant` without sending anything once a grant is forgotten, and `no-grant` for a reply that arrives after the grant was revoked while the query was in flight (the entries are dropped, never returned or kept). |
| `receive(wire)` | One sealed message from the provider: an `hcp/grants/revoked` notice. Runs the receiving pipeline (sender, freshness, replay, proof, schema), refuses a notice without an `authentication` proof (`proofInvalid`) or from anyone but the provider (`permissionDenied`, or the pipeline's `identityMismatch`), then: a new `noticeId` purges the grant and calls `onRevoked`; a known one is only acknowledged. Returns the sealed acknowledgement. Processed notices are kept 25 hours, with the signed notice. Or a `task-consent/granted` 0.1 notice, which the VTA pushes after approval: it has no response form, so `receive` returns nothing; it must be addressed to the agent, name no issuer but the provider, and pass its schema (else it throws, and the receive loop drops it, sending nothing back). Never treated as authorization: the grant still comes only from the resubmission. |
| `grants()`, `grant(id)`, `processedNotices()`, `forgetGrant(id)`, `purgeExpired()` | State, without tokens. |
| `pairingFor(vid, threadId)`, `pairingNumber(threadId, vid)` | The pairing: the QR text, which is the HCP connect link `https://link.trustoverip.org/t#_from=<vid>&_id=<uuid>&_type=/vti/flow/hcp-connect/0.1` (`threadId` = `urn:uuid:<uuid>`), and the four-digit number. Keyring reads only this link (`readHcpConnectLink`), so the agent's VID must be an Ed25519 `did:key`; `pairingFor` throws otherwise. The VTA's DID is not in the link: both sides know their VTA already. |
| `hcpConnectLink({ clientVid, threadId })`, `readHcpConnectLink(text)`, `isEd25519DidKey(vid)` | Write and read the connect link with Keyring's rules: exactly `_from`, `_id`, `_type` in the fragment, `_type` relative or absolute, a lower-case v4 UUID, an Ed25519 `did:key`, at most 251 UTF-8 bytes. |
| `resolveProvider(vtaDid, resolveDid)`, `providerFromDidDocument(doc)` | The VTA's keys and `TSPTransport` route from its DID document, wherever the VTA is hosted (its own service or one a community hosts). The resolver is yours to pass. |
| `new MediatorCarrier({ identity, mediator, provider, link })` | Carries the client's messages through the agent's mediator. `carrier` wraps each Direct TSP message in a Routed message to the mediator with the provider as the remaining hop, and waits at most `replyTimeoutMs` (default 30 s) for the reply on the request's thread. `relate()` sends the TSP relationship invite and waits for the accept. `wrap` / `unwrap`: inbound frames are the provider's Direct message, or that message in a Nested (or hop-less Routed) message from the mediator. `link` is a `MediatorLink` (`send(frame)`, `receive(timeoutMs)`); `connectMediatorLink` makes one. |
| `connectMediatorLink({ identity, mediatorDid, providerDid, login?, allowInsecure?, webSocketImpl?, fetch?, resolveDid?, maxQueue? })` | Logs in to the mediator and opens its WebSocket with `@openvtc/pnm-core`'s `connectMediatorSession` (the same login `@starter/tsp-client` uses), and resolves the mediator's TSP keys from its DID document: through `resolveDid` when given, else pnm-core's built-in resolver (which does not use `fetch` or `allowInsecure`; those apply to the login). Returns `{ link, mediator, close }`. A `did:key` logs in with the X25519 key its DID document derives (`didKeyLogin`); a `did:peer:2` passes `login` (`keyAgreementKid`, `secretJwk` from `didPeerFromSeed`). A closed socket is not reopened: reads and sends then throw, the receive loop backs off and gives up, and you connect again. |
| `new SocketMediatorLink(socket, { maxQueue, onDrop })` | The `MediatorLink` over an open socket (`sendBinary`, `onInboundTsp`, `close`, `isOpen`: pnm-core's `MediatorConnection`). Every inbound TSP frame goes on a queue (default at most 1000, the oldest dropped beyond that) that `receive` drains. The mediator deletes its copy once the frame is queued, so frames queued and not yet read are lost if the process ends; the provider re-sends an unacknowledged notice and the client de-duplicates on `noticeId`. |
| `mc.run({ onInbound, signal, runForMs, minBackoffMs, maxBackoffMs, maxConsecutiveFailures })` | The receive loop: each read waits at most `pollTimeoutMs` (default 5 s); a message the provider pushes goes to `onInbound` (usually `client.receive`) and its reply goes back through the mediator; a link failure backs off from 500 ms, doubling to at most 30 s, and the loop rejects after 5 in a row; an unreadable frame, a frame from neither the mediator nor the provider, a reply nobody waits for, or a message `onInbound` throws on is dropped (`onDrop`, default `console.warn`). Stops on the signal or after `runForMs`. A notice read while a request waits is kept for the loop (at most `maxInbox`, default 100). |
| `ResolvingProofVerifier({ resolveDid })` | Verifies Data Integrity proofs from any DID `resolveDid` resolves: the key must be listed in the issuer's DID document under the proof's purpose and controlled by the issuer; the signature is checked over the document as received (`eddsa-jcs-2022`, Ed25519). did:key issuers go to the library's verifier, unresolved. Never throws; `verifyDetailed` says why a proof failed. |
| `didWebvhResolver(fetchText, { now? })`, `resolveDidWebvhLog(did, log, witness?, { now? })`, `didWebvhUrl(did)`, `checkDidWebvhEntries(log)`, `didWebvhEntryHash(entry, previousVersionId)` | A `resolveDid` for did:webvh: fetches `did.jsonl` (and `did-witness.json`, when there is one) with your `fetchText` and **verifies the log** before using its document. The package makes its own checks on every entry first: a non-empty proof, the entry hash recomputed from the previous `versionId` (the SCID for the first entry) and equal to the entry's own, the version number, and `versionTime` strictly increasing and not more than 5 minutes ahead. Then `didwebvh-ts` checks the SCID, that each proof is by an authorised update key (verified with strict Ed25519), pre-rotation and portability, and the witness threshold. A deactivated DID is refused. With no `did-witness.json`, the witness proofs are none: a log that names witnesses then fails, and nothing is fetched behind your `fetchText`. See the note on `didwebvh-ts` under [Assumptions](#assumptions-and-open-questions). |
| `ed25519KeyOf(doc, vmId, purpose)` | The Ed25519 key a DID document lists under a signing purpose, controlled by the document's DID. `providerFromDidDocument` takes the provider's TSP keys only from methods the document's DID controls, too. |
| `identityFromSeed`, `identityFromKeys`, `identityFromPeer`, `publicKeysOf` | The agent's identity: an Ed25519 `did:key` from one seed (its X25519 TSP key derived from it, as the `did:key` document and the mediator login derive it), a `did:key` from both keys, or the `did:peer:2` with a mediator route that `@starter/tsp-client`'s `didPeerFromSeed` makes. Only a `did:key` can be named in a connect link; the VTA still pushes notices to it through the mediator it last sent TSP from. |

Every document the client issues is signed with `proofPurpose: authentication`. Every reply is checked before use:
from the provider, addressed to this client, on the thread, fresh (`issuedAt` no earlier than the request's and not
ahead of the client's clock, each within `clockSkewMs`), not a reply already accepted (ids are remembered while a
replay could still pass the freshness check, at most 10 000), signed (unless it is a refusal the receiver's library
pipeline builds unsigned), an `authentication` proof that verifies, and a payload valid against its schema. A mediator
cannot forge a reply, but it could replay or mis-deliver one; these checks refuse that.

## Demo CLI (the V0 demo's agent)

The agent's side of the V0 demo script (VTI `tasks/hcp-demo-plan.md`, steps 2, 5, 7 and 9), against a running VTA
built with `hcp`, through its mediator, with the person on Keyring. Plain terminal, deterministic, no model: an answer
quotes the person's own entries, in the order the VTA returned them.

```sh
npm run hcp:agent                                  # from the starter root, reads .hcp-demo.env
npm run hcp:agent -- --ask "Where do I like to sit?" --qr ascii
npm run hcp:agent -- --help
```

- **Configuration**: `HCP_VTA_DID`, `HCP_MEDIATOR_DID`, `HCP_MEDIATOR_URL` (and optionally `HCP_PURPOSE`,
  `HCP_CATEGORY`, `HCP_AGENT_SEED_FILE`), each taken from its flag (`--vta-did`, `--mediator-did`, `--mediator-url`, …),
  else the process environment, else `.hcp-demo.env` at the starter root (`--env-file` for another), which the demo
  environment writes. `HCP_MEDIATOR_URL` is shown and checked against the mediator's DID document; the DID decides the
  route. The defaults ask for `general_preferences` (what Keyring's "add a memory" writes) under the DTG draft purpose
  `task-execution/1`.
- **Identity**: an Ed25519 `did:key` from the seed in `.vta/hcp-agent.seed` (made on the first run, mode 0600, never
  committed), so the agent is the same one on every start.
- **Step 2**: the pairing QR (Keyring's HCP connect link) drawn in the terminal (`--qr blocks|ascii|off`,
  `--invert-qr` for a dark-on-light terminal), the link as text, and the four-digit number.
- **Step 5**: a "waiting for the person" line on each hold, resubmitting after the hint's `retryAfter`; then the grant
  (never the token) and the answers. Questions are read one per line from stdin (`--ask` queues some first); each
  answer cites its entries by number and lists each entry's purpose (its human label and the words the agent asked
  with) and `useUntil`.
- **Step 7**: an entry not cited in an earlier answer is marked new, so the "vegetarian dinner" answer cites the
  memory the person just added.
- **Step 9**: the receive loop runs the whole time, so the VTA's `task-consent/granted` and the revocation notice are
  handled as they arrive. On the notice the CLI prints it, purges, sends the next query once with the old token
  (`confirmRevoked`, below) to show the VTA refuses it `hcp:invalidToken`, and stops.

`confirmRevoked(grantId, query)` is for demonstrations and conformance checks only: it presents the last token of a
grant that a processed revocation notice ended, once, and reports how the provider answered (`refused` with its code,
`accepted` as a provider fault whose entries are dropped unread, or `unavailable` when there is nothing to present).
Outside a demo, a client never sends a revoked grant's token again.

## The tool layer (HCP 10.5)

`ContextTools` turns tool specs (a name, a description, the HCP categories it reads, the purpose) into tool definitions
in the shape MCP takes, and runs a call:

- it picks the active grant that covers the tool's categories and purpose; if there is none, or the grant has ended, the
  model gets one fixed "no access" text and nothing is sent;
- the client builds the query and presents the token; the tool layer never reads it;
- the result has only the entries' text, categories and `useUntil`, and the purpose. No token, no `ref`, no grant id.
  Every disclosed entry is listed, in the provider's order: one whose content is not text (structured content, a
  credential) appears as a placeholder line with its categories, never dropped;
- the provider's directives are passed to your `applyDirectives` hook, in code, and never to the model. A deny turns the
  result into a refusal. **Without `applyDirectives`, a result that carries any directive is withheld**, because the
  host cannot honour it; a host that does not apply directives must say so to the person;
- a last check compares every result with every token the client holds, and the last 1000 it dropped (kept in memory
  for this check only), and withholds one that contains any.

`toMcpResult(result)` gives an MCP `CallToolResult`.

## Tests

```sh
npm test -w @starter/hcp-agent-client
```

The tests are hermetic: no network, fixed keys, identifiers and clock. They run the client against the **reference
provider** of the Trust Tasks repository's
[`examples/hcp-demo-ts`](https://github.com/trustoverip/dtgwg-trust-tasks-tf/tree/main/examples/hcp-demo-ts), the shared
test vectors for every HCP implementation, vendored unmodified in `test/reference/` at the commit in
[`test/reference/SOURCE.json`](test/reference/SOURCE.json). A test checks the vendored files against that commit's hashes.
The client takes the reference Context Client's place and every message is a real sealed TSP 1.0 message.

- `golden.test.ts`: the client drives the eight steps of the shared scenario and the run prints the upstream
  `transcript.golden.txt` byte for byte.
- `client.test.ts`: the hold and resubmission, a new token on resubmission with both tokens valid, the authentication
  proofs, the pairing, query order and the `useUntil` cap (from the client's clock when the provider's is ahead),
  copies dropped at `useUntil`, revocation and purge, revocation while a query or a grant response is in flight, a
  duplicate notice, `hcp:invalidToken` before any notice, decline and an expired hold, a `retryAfter` past `maxHoldSeconds`, the reply checks (recipient, freshness, a
  replayed reply and a replayed next step), a notice with
  the wrong proof purpose (`proofInvalid`), notices sealed or issued by someone other than the provider, notice records
  kept 25 hours and then dropped, the next step's hint, and the provider's keys from a DID document (only keys its DID
  controls).
- `vta-a9.test.ts`: the client against a fake VTA built from VTI's own demo transcript (A9,
  `vta-service/tests/it/hcp_demo.transcript.golden.txt`), vendored unmodified in `test/vectors/vta-a9/` with its commit
  and hash in `SOURCE.json`. The fake (`vta-a9.ts`) answers with the transcript's documents, placeholders filled in, and
  follows the VTA's rules: a reply's `threadId` is the request's `threadId`, else its `id` (VTI #2906); a resubmission
  gets a new token under the same grant; the cap of 5, or `maxEntries` up to 20; `useUntil`; the refusals (another
  VID's token, a purpose the grant does not cover, a decline, a lapsed hold, a revoked grant's token); and the notice
  on `threadId` = `noticeId`, a fresh document per attempt, delivered only by an acknowledgement from the VID it was
  sent to. The tests cover each of these, and a re-sent notice acknowledged every time but handled once.
- `verifier.test.ts`: proofs from a did:webvh VTA against a fixture DID document (`did-fixture.ts`, built from fixed
  seeds): the key under the proof's purpose, the controller, an unresolvable DID, the proof's own checks; the client's
  replies and revocation notices from that VTA, refused without `resolveDid`; and a did:webvh log that verifies, is
  tampered with, or is missing.
- `webvh.test.ts`: did:webvh 0.5 and 1.0 logs: a two-entry log resolves, and `didWebvhEntryHash` matches the library's
  hashes; refused: an entry with no proof (`[]`, `{}` or none), an entry signed by the update key but off the hash
  chain or misnumbered, a `versionTime` not after the previous one or in the future, a deactivated DID, a 0.5 log
  hashed over the placeholder, and a log naming witnesses with no `did-witness.json` (without touching the global
  `fetch`).
- `webvh-real.test.ts`: real-world did:webvh logs. The `didwebvh-rs` 0.8.3 and did:webvh test-suite vectors and logs
  from the `affinidi-webvh-service` corpus, vendored unmodified in `test/vectors/webvh/` with their provenance and
  hashes in its `SOURCE.json`, and a log in the shape a VTA publishes (create, then a TSP update that rotates the update
  key under pre-rotation), built from the spec in `vta-log.ts`. Every log a VTA would serve resolves; each refused one
  is listed with its reason (a tampered entry, a log off the spec's hash chain, a deactivated DID, a witness threshold
  not met).
- `mediator.test.ts`: the mediator carrier against a fake mediator (`fake-mediator.ts`) in front of the reference provider, with direct and
  nested delivery: the relationship invite, a held grant and a query; wrap and unwrap; a notice through the receive
  loop with its acknowledgement; a notice that arrives during a request; the reply timeout; backoff and giving up;
  dropped frames, including one from neither the mediator nor the provider; the abort signal.
- `link.test.ts`: `SocketMediatorLink` over a fake socket (queued and waiting reads, the bounded wait, a full queue, a
  closed socket) and the `did:key` login key.
- `live-mediator.test.ts`: **opt-in, skipped unless `HCP_LIVE_MEDIATOR_DID` is set.** The client and the reference
  provider each log in to a real mediator with `connectMediatorLink` and exchange sealed TSP 1.0 messages through it:
  the relationship invite and accept, a held grant, a query, a revocation notice and its acknowledgement; and a notice
  pushed while the agent is logged out, delivered when it logs in again. `HCP_LIVE_MEDIATOR_INSECURE=1` allows an
  `http://` mediator (a local test mediator only); `HCP_LIVE_REPORT=<prefix>` writes how each frame arrived.
- `cli.test.ts`: the demo CLI. The QR drawing carries exactly the QR's modules (read back from the characters, both
  ways round), with finder patterns, and the longest link fits 80 columns; the configuration's precedence (flag,
  environment, `.hcp-demo.env`) and its errors; the seed file (0600, the same `did:key` on every start); every printed
  line; and the session against the reference provider: two holds shown and waited out, answers with purpose and
  `useUntil`, a new entry marked, the notice, the purge, and the old token refused `hcp:invalidToken` once.
- `example.test.ts`: runs `examples/walkthrough.ts` end to end.
- `tools.test.ts`: tool results and definitions never contain a token, including after revocation; observers see
  digests, never tokens; directives are applied in code, and withheld without a hook; a non-text entry is a
  placeholder in its place; the last guard, including for a forgotten grant's tokens.

To move to a newer reference: copy `src/demo.ts`, `src/validator.ts` and `transcript.golden.txt` from one upstream
commit into `test/reference/`, its `trust-tasks.lock` and `trust-tasks/` into this package, update `SOURCE.json`, and
run `npm run generate -w @starter/hcp-agent-client` (the generated `src/trust-tasks/` is committed).

### When the VTI golden drift alarm fires

`npm run vti:golden-drift` fetches VTI's A9 golden at `main` and compares its sha256 with `test/vectors/vta-a9/SOURCE.json`.
The `vti-golden-drift` workflow runs it daily, by hand, and on a pull request that touches the vendored golden, its
`SOURCE.json`, the script or the workflow. Exit 0 is no change, exit 1 is drift: the run prints main's head, the newest
commit that touched the file and a diff of vendored versus main, also in the job summary. Exit 2 means the file could not be
fetched, so nothing is known: re-run it. Exit 3 means the vendored file no longer matches its own `SOURCE.json`.

On drift:

1. Read the commits that changed the file (the run names the newest) and the diff: what changed in what the VTA sends or
   accepts?
2. Refresh the vendored copy from **one** upstream commit: copy `hcp_demo.transcript.golden.txt` unmodified into
   `test/vectors/vta-a9/`, and set `commit` and the file's sha256 in `SOURCE.json` to match. `vta-a9.test.ts` and the alarm
   then pass at that commit.
3. Check the fakes: the A9 fake (`test/vta-a9.ts`) and any other fake VTA built on VTI's behaviour (the Keyring stand-in's
   fake) still follow what the new transcript shows, including order and fields they do not read today. Fix them and their
   comments in the same change.
4. If the VTA's behaviour changed (not only the transcript's wording), re-pin the HCP demo's VTA to that commit, rebuild its
   image, and rehearse the demo live before relying on it.

## What is still to do

- **More live mediator runs.** `live-mediator.test.ts` has passed against the affinidi mediator 0.57.0 (its upstream
  test-mediator fixture: in-memory store, `did:peer` identity, plain HTTP, open access list), with `did:key` parties.
  That mediator delivered every message as the peer sealed it (the Routed layer removed, never wrapped in a Nested
  message), and delivered a notice queued while the agent was logged out on its next login. After a logout it also
  re-delivered the last frame read before it, once; the carrier drops that as a reply nobody waits for. Not run: the
  production mediator binary with Redis, `MODE=tunnel` over https, the 0.48.0 the starter pins, a `did:peer:2` agent,
  and a live VTA.
- **The VTA side.** Holding and approving `hcp/grants/request`, `hcp/entries/query` and the revocation notices are being
  built in the VTA. Until they land, this package runs only against the reference provider.
- **Directives (P1).** `applyDirectives` is the hook; no directive action is interpreted yet. Until a host passes one,
  a result that carries any directive is withheld.

## Assumptions and open questions

- **The pairing number** is Keyring's match number: the first 4 bytes of
  `SHA-256(UTF-8(threadId) || 0x00 || UTF-8(vid))` as an unsigned big-endian 32-bit integer, modulo 10000, four digits
  with leading zeros (Keyring's `packages/core/src/modules/connected-agents/hcp/matchNumber.ts`). Keyring's five shared
  vectors are vendored unmodified in [`test/vectors/match-number.json`](test/vectors/match-number.json), and
  `client.test.ts` checks `pairingNumber` against every one.
- **The `useUntil` cap is a deliberate client policy, stricter than HCP.** The client applies min(response + 1 h, grant
  `expiresAt`) to every copy, the response time being the earlier of the provider's `respondedAt` and the client's own
  clock. HCP 7.6 says the grant does not cap `useUntil`; this client caps it anyway, so that nothing disclosed under a
  grant outlives the grant. Since trust-tasks #1412 the reference provider applies the same cap itself; the client's
  cap stays for a provider that does not.
- **Resubmission and the replay record.** A provider's library may answer a re-delivered copy of an earlier
  `hcp/grants/request` from its replay record. The client never relies on it: every attempt is a new document.
- **did:webvh logs are checked here as well as by `didwebvh-ts`.** The resolver makes its own entry checks before the
  library's, whatever the library version, so the log's integrity does not rest on one library alone. They follow the
  spec's hash chain, so a 0.5 log whose entries are hashed over the `{SCID}` placeholder is refused. VTAs write their
  logs with `didwebvh-rs`, which writes did:webvh 1.0 only and hashes each entry from the previous `versionId`, as the
  spec says; that library's published vectors and a VTA-shaped log resolve (`webvh-real.test.ts`).
- **Notices from the provider only.** The client accepts notices only from the provider it asked, with an
  `authentication` proof, and acknowledges a notice for a grant it no longer holds.
- **Revocation and the host.** A notice (or `hcp:invalidToken`) drops the grant's tokens and every copy the client
  holds. It cannot reach text that has already gone to a model: a conversation, a prompt cache, a log or anything the
  host derived from a tool result. HCP 6.2.2 requires that use of every copy stops, so the host must end use there too,
  for example by acting on `onRevoked` (drop or end the conversation's use of what that tool returned).
- **The signed notice is the host's to keep.** The client keeps each processed notice, signed, for 25 hours, as its
  de-duplication record, and then drops it. hcp/grants/revoked "Retention" says the client should keep the signed
  notice for as long as it might be asked to account for the revocation: a host that needs that keeps
  `ProcessedNotice.notice` from `onRevoked`.
- **Nested library versions.** This package pins its own `@openvtc/trust-tasks` 0.31.11, `@openvtc/trust-tasks-proof`
  0.2.5 and `@openvtc/vti-tsp-js` 0.4.0, nested under it, while the rest of the workspace has 0.28.1, 0.1.6 and 0.2.0
  (through `@openvtc/pnm-core`). That works at runtime, but the two copies' types and classes are not interchangeable:
  pass this package's own values (documents, verifiers, keys) to it, not ones built with the workspace copies.
