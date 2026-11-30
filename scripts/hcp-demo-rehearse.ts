// The HCP demo, rehearsed end to end with the software stand-in in Keyring's place (docs/HCP-DEMO.md, "Rehearse"):
// against the stack `npm run hcp:demo -- up` started, read from .hcp-demo.env. The stand-in is the kit's admin did:key
// (the Management Client `up` configures), over TSP through the run's mediator; the agent is the agent client with a fresh
// Ed25519 did:key. It runs the nine script steps and checks each against the VTA's real answers, including that the
// consent checklist names the configured Client Operator. The context is the one `hcp:demo -- seed` put there.
//   npm run hcp:demo -- rehearse [label]   (or npx tsx scripts/hcp-demo-rehearse.ts [label])
// Writes .vta/hcp-demo-<label>.json (steps + a transcript with tokens redacted) and .vta/hcp-demo-<label>-consent-request.json
// (the pushed task-consent/request as received, signed document + sealed TSP frame: it holds no token). Exit 0 = every step passed.
import "./lib/cli.js";
import { writeFileSync } from "node:fs";
import {
  HcpAgentClient,
  MediatorCarrier,
  connectMediatorLink,
  didWebvhResolver,
  identityFromSeed,
  redactTokens,
  resolveProvider,
  type ResolveDid,
} from "@starter/hcp-agent-client";
import { HcpManagementStandin, approveAll, FINAL_STATES, type TellingState } from "@starter/hcp-mgmt-standin";
import { base64 } from "@scure/base";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { loadAdmin } from "./env.js";
import { DEFAULT_SEED, DEMO_CATEGORY, HCP_DEMO_ENV_FILE, readDemoEnv } from "./lib/hcp-demo.js";

const label = process.argv[2] ?? "rehearsal";
const PURPOSE = "https://registry.trustoverip.org/dtg/purpose/task-execution/1";
const CATEGORY = DEMO_CATEGORY; // HCP 4.5 registered slug; Keyring's addHcpMemory writes it
const SEEDED = DEFAULT_SEED[0].text;
/** The person's id as the VTA answers it to the Management Client: `urn:vti:hcp:subject:` + an HMAC-SHA256 tag (VTI #2905). */
const SUBJECT_ID = /^urn:vti:hcp:subject:[0-9a-f]{64}$/;
const ASK = {
  access: [{
    type: "https://hcp.example/spec/authorization/context-access",
    actions: ["read"],
    categories: [CATEGORY],
    purposes: [{ code: PURPOSE, description: "Book travel the way you like it" }],
  }],
} as any;

type Step = { step: string; ok: boolean; ms: number; detail: unknown };
const steps: Step[] = [];
const transcript: unknown[] = [];
/** The pushed task-consent/request, captured raw for the Keyring replay (c6Replay). */
let consentCapture: { receivedAt: string; document: unknown; wireBase64: string } | undefined;
/** task-consent/granted notices the agent took (advisory), and every frame its receive loop dropped. */
const consentGranted: unknown[] = [];
const agentDrops: string[] = [];
const t0 = Date.now();
function record(step: string, ok: boolean, started: number, detail: unknown): void {
  steps.push({ step, ok, ms: Date.now() - started, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${step} (${Date.now() - started} ms): ${JSON.stringify(detail)}`);
}
function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms} ms: ${what}`)), ms))]);
}
function save(): void {
  writeFileSync(`.vta/hcp-demo-${label}.json`, JSON.stringify({ label, startedAt: new Date(t0).toISOString(), steps, transcript, consentRequest: consentCapture, consentGranted, agentDrops }, null, 2));
  if (consentCapture) writeFileSync(`.vta/hcp-demo-${label}-consent-request.json`, JSON.stringify({ label, ...consentCapture }, null, 2));
}
const observer = (who: string) => ({
  sent: (d: any) => transcript.push({ at: new Date().toISOString(), from: who, type: d.type, threadId: d.threadId, doc: redactTokens(d) }),
  received: (d: any) => transcript.push({ at: new Date().toISOString(), to: who, type: d.type, threadId: d.threadId, doc: redactTokens(d) }),
  notice: (d: any) => transcript.push({ at: new Date().toISOString(), to: who, notice: true, type: d.type, doc: redactTokens(d) }),
});

const fetchText = async (url: string): Promise<string | undefined> => {
  const r = await fetch(url);
  return r.ok ? await r.text() : undefined;
};

async function main(): Promise<void> {
  if (!existsSync(HCP_DEMO_ENV_FILE)) throw new Error(`no ${HCP_DEMO_ENV_FILE}: start the demo stack with npm run hcp:demo -- up`);
  const demo = readDemoEnv(readFileSync(HCP_DEMO_ENV_FILE, "utf8"));
  const vtaDid = demo.HCP_VTA_DID;
  const mediatorDid = demo.HCP_MEDIATOR_DID;
  const resolveDid: ResolveDid = didWebvhResolver(fetchText);

  // 0. Wiring: the VTA's keys from its did:webvh log; the stand-in = the kit's admin did:key; the agent = a fresh Ed25519 did:key.
  let s = Date.now();
  const provider = (await resolveProvider(vtaDid, resolveDid)).keys;
  const admin = loadAdmin();
  const standinId = identityFromSeed(admin.seed); // X25519 derived as the did:key document and mediator login derive it
  if (standinId.vid !== admin.did) throw new Error(`admin did:key mismatch ${standinId.vid} vs ${admin.did}`);
  if (demo.HCP_MANAGEMENT_CLIENT && demo.HCP_MANAGEMENT_CLIENT !== admin.did) throw new Error(`the Management Client is ${demo.HCP_MANAGEMENT_CLIENT}, not the kit admin: npm run hcp:demo -- manage kit`);
  const sConn = await connectMediatorLink({ identity: standinId, mediatorDid, providerDid: vtaDid });
  const sMc = new MediatorCarrier({ identity: standinId, mediator: sConn.mediator, provider, link: sConn.link, onDrop: (r) => console.warn(`  stand-in drop: ${r}`) });
  const standin = new HcpManagementStandin({ identity: standinId, provider, carrier: sMc.carrier, policy: approveAll(), resolveDid, observer: observer("standin") });

  const agentId = identityFromSeed(new Uint8Array(randomBytes(32)));
  const aConn = await connectMediatorLink({ identity: agentId, mediatorDid, providerDid: vtaDid });
  const aMc = new MediatorCarrier({ identity: agentId, mediator: aConn.mediator, provider, link: aConn.link, onDrop: (r) => (agentDrops.push(r), console.warn(`  agent drop: ${r}`)) });
  let notice: any;
  const agent = new HcpAgentClient({
    identity: agentId, provider, carrier: aMc.carrier, resolveDid, observer: observer("agent"), onRevoked: (n) => (notice = n),
    onConsentGranted: (n) => (consentGranted.push(n), console.log(`  agent: task-consent/granted for ${n.taskType} (held threads ${n.heldThreads.join(", ") || "none"})`)),
  });
  record("0 wiring", true, s, { vtaDid, mediatorDid, mediatorUrl: demo.HCP_MEDIATOR_URL, vtaImage: demo.HCP_VTA_IMAGE, mediatorImage: demo.HCP_MEDIATOR_IMAGE, standin: standinId.vid, agent: agentId.vid });

  try {
    s = Date.now();
    await within(30_000, "stand-in relate", sMc.relate());
    await within(30_000, "agent relate", aMc.relate());
    record("0b TSP relationships (stand-in, agent)", true, s, {});

    // 1. Reset/seed: the stand-in's first TSP contact (a summary), then seed the person's context.
    s = Date.now();
    const sum0 = await within(30_000, "summary", standin.summary());
    record("1a stand-in summary before (governance over TSP from the admin DID)", sum0.kind === "summary" && sum0.clients.length === 0, s, sum0);
    // 1b. The seeded context is hcp:demo -- seed's (checked at 5b: the first answer must cite it).

    // 2-5. The agent asks; the person scans + types the number; consent pushed; approves; resubmission gets the grant.
    s = Date.now();
    let pairing: any;
    let consent: any;
    let decided: any;
    const outcome = await within(240_000, "requestGrant", agent.requestGrant(ASK, {
      onPairing: (p) => {
        pairing = p;
        console.log(`  QR ${p.qr}  number ${p.number}`);
        // The person scans the QR text and types the number; the stand-in reads it as Keyring's readHcpConnectLink does.
        const scan = standin.scanned(p.qr, p.number);
        if (scan.vid !== agentId.vid || scan.threadId !== p.threadId) throw new Error("the connect link did not read back to the agent and thread");
      },
      onHeld: async ({ threadId, attempt, retryAfter }) => {
        console.log(`  held (attempt ${attempt}), retryAfter ${retryAfter}s`);
        if (attempt !== 1) return;
        const ac = new AbortController();
        const loop = sMc.run({
          onInbound: async (m) => {
            const r = await standin.receive(m);
            const pend = standin.pending().find((p) => p.threadId === threadId);
            if (pend) {
              if (!consentCapture) consentCapture = { receivedAt: new Date().toISOString(), document: pend.request, wireBase64: base64.encode(m) };
              ac.abort();
            }
            return r;
          },
          signal: ac.signal,
          runForMs: 60_000,
        });
        const res = await loop;
        const pend = standin.pending().find((p) => p.threadId === threadId);
        consent = pend ? { qr: pairing?.qr, captured: consentCapture !== undefined, kinds: pend.checklist ? Object.keys(pend.checklist) : [], text: pend.text, expiresAt: pend.expiresAt, parentThreadId: (pend.request as any).parentThreadId, effects: (pend.request as any).payload?.effects?.map((e: any) => e.kind) } : { loop: res };
        record("2-3 consent request pushed to the stand-in (parentThreadId = scanned thread, number checked)", pend !== undefined, s, consent);
        const client = (pend?.request as any)?.payload?.effects?.find((e: any) => e.kind === "hcpClient")?.detail;
        const operatorName: string | undefined = client?.operator?.name;
        const wantOperator = demo.HCP_CLIENT_OPERATOR_NAME;
        record("2-3b checklist names the Client Operator (not \"Client Operator not configured\")",
          !!operatorName && operatorName !== "Client Operator not configured" && (!wantOperator || operatorName === wantOperator), s, { operator: client?.operator, expected: wantOperator || "(any configured)" });
        s = Date.now();
        if (pend) {
          decided = await standin.decide(threadId);
          record("4 stand-in approves (task-consent/decision 0.2, assertionMethod)", decided.kind === "approved", s, decided);
        }
        s = Date.now();
      },
    }));
    record("5a resubmission: grant + token", outcome.kind === "granted", s, outcome.kind === "granted" ? { grantId: outcome.grantId, expiresAt: (outcome.grant as any).expiresAt, tokenExpiresAt: outcome.tokenExpiresAt, tokenCount: outcome.tokenCount } : outcome);
    if (outcome.kind !== "granted") return;
    const grantId = outcome.grantId;

    s = Date.now();
    const q1 = await within(30_000, "query 1", agent.query(grantId, { query: "seat", purpose: PURPOSE, categories: [CATEGORY] }));
    record("5b query: answers from the seeded context", q1.kind === "entries" && q1.entries.some((e) => e.text === SEEDED), s, q1.kind === "entries" ? { entries: q1.entries, minimization: q1.minimization, purpose: q1.purpose } : q1);

    s = Date.now();
    const mem = await within(30_000, "create 2", standin.createEntry({ text: "I'm vegetarian", categories: [CATEGORY] }));
    record("6 the person adds a memory (hcp/entries/create)", mem.kind === "created", s, mem.kind === "created" ? { ok: true } : mem);
    // 6b. A tokenless create answers the person's own pairwise subject id (VTI #2905), never the placeholder it was sent
    // nor the admin DID, and the stand-in keeps that one for its next create.
    const answeredSubject = mem.kind === "created" ? mem.created?.subjectId : undefined;
    record("6b create answers the canonical pairwise subject.id, and the stand-in caches it",
      typeof answeredSubject === "string" && SUBJECT_ID.test(answeredSubject) && standin.subjectId === answeredSubject, s,
      { answered: answeredSubject, cached: standin.subjectId });

    s = Date.now();
    const q2 = await within(30_000, "query 2", agent.query(grantId, { query: "vegetarian dinner", purpose: PURPOSE, categories: [CATEGORY] }));
    record("7 next answer uses it (lexical order puts it first)", q2.kind === "entries" && (q2.entries[0]?.text ?? "").includes("vegetarian"), s, q2.kind === "entries" ? { entries: q2.entries.map((e) => ({ text: e.text, useUntil: e.useUntil })) } : q2);

    // 8. Revoke; 9a. the old token is refused by the VTA; 9b. the notice arrives and is acknowledged; Telling -> told.
    s = Date.now();
    const rev = await within(30_000, "revoke", standin.revoke(grantId));
    record("8a revoke (hcp/grants/revoke, tokenless)", rev.kind === "revoked", s, rev);
    if (rev.kind !== "revoked") return;

    s = Date.now();
    const q3 = await within(30_000, "query 3", agent.query(grantId, { query: "seat", purpose: PURPOSE, categories: [CATEGORY] }));
    record("9a old token refused hcp:invalidToken", q3.kind === "refused" && q3.code === "hcp:invalidToken", s, q3);

    s = Date.now();
    const ac = new AbortController();
    const agentLoop = aMc.run({
      onInbound: async (m) => {
        const r = await agent.receive(m);
        if (notice) setTimeout(() => ac.abort(), 1500); // let the acknowledgement go out
        return r;
      },
      signal: ac.signal,
      runForMs: 120_000,
    });
    const states: TellingState[] = [];
    const telling = standin.watchTelling(
      { grantId, client: agentId.vid, revokedAt: rev.revokedAt },
      { intervalSeconds: 3, maxPolls: 50, onState: (st) => { states.push(st); console.log(`  Telling: ${st.state}`); } },
    );
    const [loopRes, finalTelling] = await within(200_000, "notice + telling", Promise.all([agentLoop, telling]));
    record("9b notice received, processed and acknowledged", notice !== undefined, s, { loop: loopRes, notice: notice && { noticeId: notice.noticeId, grantId: notice.grantId, revokedAt: notice.revokedAt } });
    record("8b Keyring-style Telling… -> told", finalTelling.state === "told" && FINAL_STATES.has(finalTelling.state), s, { states: states.map((x) => x.state), final: finalTelling });

    s = Date.now();
    const q4 = await agent.query(grantId, { query: "seat", purpose: PURPOSE });
    record("9c after the notice the client holds nothing (no-grant)", q4.kind === "no-grant" || q4.kind === "refused", s, q4);

    s = Date.now();
    const audit = await within(30_000, "audit", standin.audit({ client: agentId.vid }));
    const kinds = audit.kind === "events" ? audit.events.map((e: any) => `${e.eventType}${e.outcome && e.outcome !== "success" ? `:${e.outcome}` : ""}`) : [];
    record("10a audit read (hcp/audit/read)", audit.kind === "events" && ["grant.issued", "context.read", "grant.revoked", "revocation.notified"].every((k) => kinds.includes(k)), s, audit.kind === "events" ? { eventTypes: kinds } : audit);
    s = Date.now();
    const sum1 = await within(30_000, "summary", standin.summary({ client: agentId.vid } as any));
    record("10b disclosure summary (notification delivered)", sum1.kind === "summary" && sum1.clients[0]?.notification === "delivered", s, sum1);

    // 10c. A second create sends the cached subject.id and the VTA answers the same one (stable per Management Client).
    s = Date.now();
    const sent = standin.subjectId;
    const mem2 = await within(30_000, "create 3", standin.createEntry({ text: "Prefers an aisle seat on short flights", categories: [CATEGORY] }));
    const again = mem2.kind === "created" ? mem2.created?.subjectId : undefined;
    record("10c second create: the cached subject.id is sent and answered unchanged", sent !== undefined && again === sent && standin.subjectId === sent, s, { sent, answered: again });
  } finally {
    sConn.close();
    aConn.close();
    save();
  }
}

main()
  .then(() => {
    save();
    const failed = steps.filter((x) => !x.ok);
    console.log(`\n${label}: ${steps.length - failed.length}/${steps.length} steps passed in ${Math.round((Date.now() - t0) / 1000)} s`);
    process.exit(failed.length ? 1 : 0);
  })
  .catch((e) => {
    record("aborted", false, t0, String(e?.stack ?? e));
    save();
    process.exit(2);
  });
