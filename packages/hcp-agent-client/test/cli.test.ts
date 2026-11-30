// The demo CLI's presentation logic (src/cli/): the QR it draws, its configuration, the agent's seed file, the
// lines it prints, and the session driven end to end against the reference provider (hold and retry, answers with
// purpose and useUntil, a new entry cited, the revocation notice, purge, and the old token refused). Hermetic.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ConfigError, DEFAULT_CATEGORY, DEFAULT_PURPOSE, DEFAULT_SEED_FILE, parseEnvFile, resolveConfig } from "../src/cli/config.js";
import { answerLines, heldLine, noticeLines, probeLines, purposeLabel } from "../src/cli/format.js";
import { qrMatrix, renderQr } from "../src/cli/qr.js";
import { formatSeed, loadOrCreateSeed, parseSeed } from "../src/cli/seed.js";
import { DemoSession, demoAsk, type SessionClient } from "../src/cli/session.js";
import { HCP_LINK_MAX_BYTES, identityFromSeed, pairingFor, type GrantOutcome, type QueryOutcome, type RequestGrantOptions } from "../src/index.js";
import { PURPOSE, harness, stepRevoke } from "./harness.js";

const UUID = "f379e906-bd39-4345-a081-27d6e9a9a7ba";
const AGENT = identityFromSeed(new Uint8Array(32).fill(7)).vid; // DEMO ONLY seed
const LINK = pairingFor(AGENT, `urn:uuid:${UUID}`).link;

// ── QR ────────────────────────────────────────────────────────────────────────

/** Reads the module grid back out of the half-block lines (ink = light module, as on a dark terminal). */
function fromBlocks(lines: string[], inkIsDark: boolean): boolean[][] {
  const rows: boolean[][] = [];
  for (const l of lines) {
    rows.push([...l].map((c) => c === "█" || c === "▀"));
    rows.push([...l].map((c) => c === "█" || c === "▄"));
  }
  return rows.map((r) => r.map((ink) => (inkIsDark ? ink : !ink)));
}

function withMargin(m: boolean[][], margin: number): boolean[][] {
  const n = m.length + 2 * margin;
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => m[r - margin]?.[c - margin] ?? false));
}

test("qr: the half-block drawing carries exactly the QR's modules, with a light quiet zone, either way round", () => {
  const m = qrMatrix(LINK);
  for (const invert of [false, true]) {
    const lines = renderQr(LINK, { invert, margin: 2 });
    const grid = fromBlocks(lines, invert).slice(0, m.length + 4); // an odd size leaves one padding row
    assert.deepEqual(grid, withMargin(m, 2));
    assert.ok(lines.every((l) => [...l].length === m.length + 4));
    assert.equal(lines.length, Math.ceil((m.length + 4) / 2));
  }
});

test("qr: finder patterns in three corners, ascii style mirrors the matrix, off draws nothing, output is stable", () => {
  const m = qrMatrix(LINK);
  const n = m.length;
  for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
    assert.ok(m[r]![c]! && m[r + 6]![c + 6]! && !m[r + 1]![c + 1]! && m[r + 3]![c + 3]!, `finder at ${r},${c}`);
  }
  const ascii = renderQr(LINK, { style: "ascii", margin: 1 });
  assert.equal(ascii.length, n + 2);
  assert.equal(ascii[1]!.slice(2, 16), "##############", "the top finder row: 7 dark modules");
  assert.deepEqual(renderQr(LINK, { style: "off" }), []);
  assert.deepEqual(renderQr(LINK), renderQr(LINK));
});

test("qr: the longest connect link Keyring reads still fits an 80-column terminal", () => {
  const long = `https://link.trustoverip.org/t#_from=${AGENT}&_id=${UUID}&_type=/vti/flow/hcp-connect/0.1`.padEnd(HCP_LINK_MAX_BYTES, "x");
  const lines = renderQr(long);
  assert.ok(lines[0]!.length <= 76, `width ${lines[0]!.length}`);
  assert.ok(lines.length <= 40);
});

// ── Configuration ─────────────────────────────────────────────────────────────

test("config: the env file format (comments, export, quotes, inline comments)", () => {
  assert.deepEqual(parseEnvFile("# demo\nHCP_VTA_DID=did:webvh:abc:example.com\nexport HCP_MEDIATOR_DID=\"did:webvh:m:example.com\"\n\nHCP_MEDIATOR_URL='https://m.example.com' \nX=1 # note\nnot a line\n"), {
    HCP_VTA_DID: "did:webvh:abc:example.com",
    HCP_MEDIATOR_DID: "did:webvh:m:example.com",
    HCP_MEDIATOR_URL: "https://m.example.com",
    X: "1",
  });
});

const files = (map: Record<string, string>) => (p: string) => map[p];

test("config: a flag beats the environment, which beats .hcp-demo.env at the root; defaults fill the rest", () => {
  const root = "/starter";
  const file = "HCP_VTA_DID=did:webvh:file:vta.example\nHCP_MEDIATOR_DID=did:webvh:file:med.example\nHCP_MEDIATOR_URL=https://med.example\n";
  const c = resolveConfig({ argv: ["--vta-did", "did:webvh:flag:vta.example"], env: { HCP_MEDIATOR_DID: "did:webvh:env:med.example" }, root, readFile: files({ "/starter/.hcp-demo.env": file }) })!;
  assert.equal(c.vtaDid, "did:webvh:flag:vta.example");
  assert.equal(c.mediatorDid, "did:webvh:env:med.example");
  assert.equal(c.mediatorUrl, "https://med.example");
  assert.deepEqual(c.sources, { HCP_VTA_DID: "flag", HCP_MEDIATOR_DID: "env", HCP_MEDIATOR_URL: "file", HCP_PURPOSE: "default", HCP_CATEGORY: "default", HCP_AGENT_SEED_FILE: "default" });
  assert.equal(c.purpose, DEFAULT_PURPOSE);
  assert.equal(c.category, DEFAULT_CATEGORY);
  assert.equal(c.seedFile, join(root, DEFAULT_SEED_FILE));
  assert.equal(c.envFile, "/starter/.hcp-demo.env");
  assert.equal(c.qr, "blocks");
});

test("config: --flag=value, --env-file, --ask (repeatable), --qr; an empty variable counts as unset", () => {
  const c = resolveConfig({
    argv: ["--env-file=demo/run.env", "--ask", "seat", "--ask=vegetarian dinner", "--qr", "ascii", "--invert-qr", "--max-hold", "30"],
    env: { HCP_VTA_DID: "" },
    root: "/s",
    readFile: files({ "/s/demo/run.env": "HCP_VTA_DID=did:webvh:a:v.example\nHCP_MEDIATOR_DID=did:webvh:b:m.example\n" }),
  })!;
  assert.equal(c.vtaDid, "did:webvh:a:v.example");
  assert.deepEqual(c.ask, ["seat", "vegetarian dinner"]);
  assert.equal(c.qr, "ascii");
  assert.equal(c.invertQr, true);
  assert.equal(c.maxHoldSeconds, 30);
  assert.equal(c.mediatorUrl, undefined);
});

test("config: everything missing or wrong is named at once; --help; unknown options; a named env file that is missing", () => {
  assert.throws(() => resolveConfig({ argv: [], env: {}, root: "/s", readFile: () => undefined }), (e: Error) => e instanceof ConfigError && /HCP_VTA_DID is not set/.test(e.message) && /HCP_MEDIATOR_DID is not set/.test(e.message));
  assert.throws(() => resolveConfig({ argv: ["--vta-did", "x", "--mediator-did", "did:webvh:b:m", "--mediator-url", "nope", "--qr", "png"], env: {}, root: "/s", readFile: () => undefined }), (e: Error) => /not a DID: x/.test(e.message) && /not a URL/.test(e.message) && /--qr must be/.test(e.message));
  assert.equal(resolveConfig({ argv: ["--help"], env: {}, root: "/s", readFile: () => undefined }), undefined);
  assert.throws(() => resolveConfig({ argv: ["--vta"], env: {}, root: "/s", readFile: () => undefined }), /unknown option --vta/);
  assert.throws(() => resolveConfig({ argv: ["--ask"], env: {}, root: "/s", readFile: () => undefined }), /--ask needs a value/);
  assert.throws(() => resolveConfig({ argv: ["--env-file", "gone.env"], env: {}, root: "/s", readFile: () => undefined }), /no such env file: \/s\/gone.env/);
});

// ── Seed ──────────────────────────────────────────────────────────────────────

test("seed: made once (0600, 64 hex), then the same did:key on every start; a damaged file is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "hcp-agent-seed-"));
  try {
    const path = join(dir, ".vta", "hcp-agent.seed");
    const first = loadOrCreateSeed(path, (n) => new Uint8Array(n).fill(9));
    assert.equal(first.created, true);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(readFileSync(path, "utf8"), /^[0-9a-f]{64}\n$/);
    const again = loadOrCreateSeed(path, () => { throw new Error("must not make a new seed"); });
    assert.equal(again.created, false);
    assert.equal(identityFromSeed(again.seed).vid, identityFromSeed(first.seed).vid);
    assert.deepEqual(parseSeed(formatSeed(first.seed)), first.seed);
    writeFileSync(path, "not hex");
    assert.throws(() => loadOrCreateSeed(path), /64 hex characters/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Lines ─────────────────────────────────────────────────────────────────────

test("format: purpose labels (registry draft, readable fallback, the person's words)", () => {
  assert.equal(purposeLabel(DEFAULT_PURPOSE), "Doing a task you asked for");
  assert.equal(purposeLabel("https://registry.trustoverip.org/dtg/purpose/personalisation/1", "Tailor it"), 'Personalising what you get ("Tailor it")');
  assert.equal(purposeLabel("https://purposes.example/travel-booking"), "Travel booking");
  assert.equal(purposeLabel("urn:x:meal_planning:2"), "Meal planning");
});

const entries = (...e: [string, string][]): QueryOutcome => ({
  kind: "entries",
  grantId: "g1",
  purpose: DEFAULT_PURPOSE,
  retrievalId: "r1",
  entries: e.map(([ref, text]) => ({ ref, text, categories: [DEFAULT_CATEGORY], useUntil: "2026-11-30T05:00:00Z" })),
  categoriesSearched: [DEFAULT_CATEGORY],
  minimization: { method: "lexical" },
  directives: [],
});

test("format: an answer quotes the entries in the provider's order, cites each, marks new ones, lists purpose and useUntil", () => {
  const lines = answerLines(entries(["e2", "I'm vegetarian"], ["e1", "Prefers a window seat"]), { question: "vegetarian dinner", purpose: DEFAULT_PURPOSE, purposeDescription: "Plan meals", seen: new Set(["e1"]) });
  assert.deepEqual(lines, [
    "Q: vegetarian dinner",
    `A: Going by what you've told me: "I'm vegetarian" [1, new]. Also noted: "Prefers a window seat" [2].`,
    "   [1] I'm vegetarian   <- new since the last answer",
    '       purpose:   Doing a task you asked for ("Plan meals")',
    "       use until: 2026-11-30T05:00:00Z",
    "   [2] Prefers a window seat",
    '       purpose:   Doing a task you asked for ("Plan meals")',
    "       use until: 2026-11-30T05:00:00Z",
  ]);
  const ctx = { question: "q", purpose: DEFAULT_PURPOSE, seen: new Set<string>() };
  assert.equal(answerLines(entries(), ctx)[1], "A: Nothing in your context speaks to that, so I have nothing to go on.");
  assert.match(answerLines({ kind: "no-grant", grantId: "g1" }, ctx)[1]!, /hold no grant/);
  assert.deepEqual(answerLines({ kind: "refused", grantId: "g1", code: "hcp:invalidToken", message: "", grantForgotten: true }, ctx).slice(1), [
    "A: The VTA refused: hcp:invalidToken",
    "   The grant is gone: I dropped its token and everything I held under it.",
  ]);
});

test("format: the waiting line, the notice, and the refused probe", () => {
  assert.equal(heldLine({ attempt: 2, retryAfter: 5 }), "  … waiting for the person to approve in Keyring (held 2; asking again in 5 s)");
  const notice = { noticeId: "n1", grantId: "g1", revokedAt: "2026-11-30T01:00:00Z", processedAt: 0, notice: {} as never };
  assert.deepEqual(noticeLines(notice, { copies: 3 }), [
    "Step 9. Revocation notice from the VTA (hcp/grants/revoked)",
    "  grant g1 was revoked at 2026-11-30T01:00:00Z",
    "  notice n1, acknowledged",
    "  Purged: the token and 3 copies held under the grant.",
  ]);
  assert.match(noticeLines(notice, { copies: 1 })[3]!, /1 copy held/);
  assert.equal(probeLines("q", { kind: "refused", grantId: "g1", code: "hcp:invalidToken", message: "" })[1], "A: The VTA refused it: hcp:invalidToken");
  assert.match(probeLines("q", { kind: "accepted", grantId: "g1" })[1]!, /UNEXPECTED/);
  assert.match(probeLines("q", { kind: "unavailable", grantId: "g1" })[1]!, /Not sent/);
});

// ── Session against the reference provider ───────────────────────────────────

test("session: pairs (QR + number), shows each hold, answers with purpose and useUntil, then the notice, purge and refused old token", async () => {
  const lines: string[] = [];
  const session = new DemoSession({ out: (l) => lines.push(l), qr: (t) => renderQr(t, { style: "ascii" }), purpose: PURPOSE, purposeDescription: "Book travel the way you like it", category: "travel_preferences" });
  const h = harness({ onRevoked: (n) => session.noticeReceived(n) });
  // The person approves on the second hold, so the retry loop is visible twice.
  const client: SessionClient = {
    requestGrant: (ask, o: RequestGrantOptions = {}) =>
      h.client.requestGrant(ask, { ...o, onHeld: async (held) => { await o.onHeld?.(held); if (held.attempt === 2) h.world.personApproves(held.threadId); } }),
    query: (g, i) => h.client.query(g, i),
    confirmRevoked: (g, i) => h.client.confirmRevoked(g, i),
  };
  session.attach(client);

  const outcome = await session.pair();
  assert.equal(outcome.kind, "granted");
  const number = lines.find((l) => l.startsWith("  Number: "))!;
  const link = lines.find((l) => l.startsWith("  Link:   "))!.slice(10);
  assert.equal(number.slice(10, 14), pairingFor(h.client.vid, h.sent[0]!.threadId!).number);
  assert.equal(link, pairingFor(h.client.vid, h.sent[0]!.threadId!).link);
  assert.ok(lines.some((l) => l.includes("####")), "the QR is drawn");
  assert.deepEqual(lines.filter((l) => l.includes("waiting for the person")), [
    "  … waiting for the person to approve in Keyring (held 1; asking again in 1 s)",
    "  … waiting for the person to approve in Keyring (held 2; asking again in 1 s)",
  ]);
  assert.equal(h.sent.length, 3, "first request + two resubmissions");
  assert.match(lines.at(-1)!, /^Step 5\. Granted: grant \S+, until \S+ \(the token stays inside the client\)$/);

  lines.length = 0;
  await session.answer("How do I like to fly?");
  assert.equal(lines[0], "Q: How do I like to fly?");
  assert.equal(lines[1], `A: Going by what you've told me: "Prefers aisle seats and early-morning flights." [1]. Also noted: "Avoids overnight layovers." [2].`, "nothing is new in the first answer");
  assert.equal(lines.filter((l) => l === '       purpose:   Travel booking ("Book travel the way you like it")').length, 2);
  assert.equal(lines.filter((l) => /^ {7}use until: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(l)).length, 2);
  lines.length = 0;
  await session.answer("again");
  assert.ok(!lines.some((l) => l.includes("new")), "entries already cited are not new");

  // Step 8-9: the person revokes, the notice arrives, the session prints it and purges; the next query is refused.
  await stepRevoke(h.world, session.grantId!);
  lines.length = 0;
  await h.sendNotice(session.grantId!);
  assert.equal(session.state, "revoked");
  assert.equal(lines[0], "Step 9. Revocation notice from the VTA (hcp/grants/revoked)");
  assert.equal(lines[3], "  Purged: the token and 4 copies held under the grant.");
  assert.equal(h.client.grants().length, 0, "the client holds nothing");
  assert.equal((await session.revoked).grantId, session.grantId);

  lines.length = 0;
  await session.answer("What do you know about me?");
  assert.deepEqual(lines, [
    "Q: What do you know about me?   (the next query, sent once with the old token)",
    "A: The VTA refused it: hcp:invalidToken (The access token is not valid.)",
    "Stopped: the person ended this agent's access.",
  ]);
  const probe = h.sent.at(-1)!;
  assert.match(probe.type, /hcp\/entries\/query\/0\.1#request$/);
  assert.equal(probe.payload.accessTokenDigest, [...h.sent].reverse().find((d) => d !== probe && /entries\/query/.test(d.type))!.payload.accessTokenDigest, "the old token, once");
  lines.length = 0;
  await session.answer("one more");
  assert.match(lines[1]!, /hold no grant/, "stopped: nothing more is sent");
  assert.equal((await h.client.confirmRevoked(session.grantId!, { query: "x", purpose: PURPOSE })).kind, "unavailable", "the probe is one-shot");
});

test("session: the 'vegetarian dinner' step cites the entry the person just added, as new", async () => {
  const lines: string[] = [];
  const answers: QueryOutcome[] = [entries(["e1", "Prefers a window seat"]), entries(["e2", "I'm vegetarian"], ["e1", "Prefers a window seat"])];
  const asked: unknown[] = [];
  const granted: GrantOutcome = { kind: "granted", threadId: "t", grantId: "g1", grant: { grantId: "g1", expiresAt: "2026-11-30T05:00:00Z" } as never, tokenExpiresAt: "2026-11-30T05:00:00Z", tokenCount: 1 };
  const session = new DemoSession({ out: (l) => lines.push(l), qr: () => [], purpose: DEFAULT_PURPOSE, purposeDescription: "Plan meals", category: DEFAULT_CATEGORY }).attach({
    requestGrant: async (ask) => (asked.push(ask), granted),
    query: async (_g, input) => (asked.push(input), answers.shift()!),
    confirmRevoked: async () => { throw new Error("not reached"); },
  });
  await session.pair();
  assert.deepEqual(asked[0], demoAsk(DEFAULT_CATEGORY, DEFAULT_PURPOSE, "Plan meals"));
  await session.answer("seat");
  lines.length = 0;
  await session.answer("vegetarian dinner");
  assert.deepEqual(asked[2], { query: "vegetarian dinner", purpose: DEFAULT_PURPOSE, categories: [DEFAULT_CATEGORY], maxEntries: 5 });
  assert.equal(lines[1], `A: Going by what you've told me: "I'm vegetarian" [1, new]. Also noted: "Prefers a window seat" [2].`);
  assert.equal(lines[2], "   [1] I'm vegetarian   <- new since the last answer");
});

test("session: a refusal mid-run stops it; a notice for another grant is ignored; a hold that runs out stops", async () => {
  const lines: string[] = [];
  let next: QueryOutcome = { kind: "refused", grantId: "g1", code: "hcp:invalidToken", message: "", grantForgotten: true };
  const s = new DemoSession({ out: (l) => lines.push(l), qr: () => [], purpose: DEFAULT_PURPOSE, purposeDescription: "d", category: DEFAULT_CATEGORY }).attach({
    requestGrant: async () => ({ kind: "granted", threadId: "t", grantId: "g1", grant: { grantId: "g1" } as never, tokenExpiresAt: "x", tokenCount: 1 }),
    query: async () => next,
    confirmRevoked: async () => ({ kind: "unavailable", grantId: "g1" }),
  });
  await s.pair();
  s.noticeReceived({ noticeId: "n", grantId: "other", revokedAt: "t", processedAt: 0, notice: {} as never });
  assert.equal(s.state, "granted");
  await s.answer("q");
  assert.equal(s.state, "stopped");
  assert.equal(lines.at(-1), "   The grant is gone: I dropped its token and everything I held under it.");
  next = entries();

  const held = new DemoSession({ out: (l) => lines.push(l), qr: () => [], purpose: DEFAULT_PURPOSE, purposeDescription: "d", category: DEFAULT_CATEGORY }).attach({
    requestGrant: async () => ({ kind: "held", threadId: "t", retryAfter: 5 }),
    query: async () => next,
    confirmRevoked: async () => ({ kind: "unavailable", grantId: "g1" }),
  });
  await held.pair();
  assert.equal(held.state, "stopped");
  assert.match(lines.at(-1)!, /^Stopped waiting: the person has not decided yet/);
});
