// The demo's script with both sides, offline: the agent client asks for a
// grant, the person (this stand-in) scans, checks the effects checklist and
// approves, seeds a memory, the agent queries, the person revokes, sees
// "Telling…", the VTA's notice reaches the agent, and "Telling…" resolves.
//
// The VTA is the fake one in test/fake-vta.ts: the vendored reference provider
// with the consent request, audit log, summary and tokenless governance added
// around it, on the reference World's fixed keys and clock. Against a live
// VTA, the agent client's carrier is a MediatorCarrier, the stand-in's carrier
// reaches the VTA over TSP from the enrolled admin DID, and the stand-in's
// `receive` is fed the consent requests its own mediator delivers.
//
//   npm run example -w @starter/hcp-mgmt-standin
//   npm run example -w @starter/hcp-mgmt-standin -- --prompt     # decide at the terminal

import { promptPolicy, terminalIo, tellingText, type ConsentPolicy } from "../src/index.js";
import { ASK, PURPOSE } from "../test/fake-vta.js";
import { setup } from "../test/setup.js";

export async function endToEnd(log: (line: string) => void = () => undefined, policy?: ConsentPolicy): Promise<string[]> {
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
    log(line);
  };
  const s = setup(policy === undefined ? {} : { standin: { policy } });
  const { client, standin, vta, world } = s;
  const name = world.registeredClients.get(client.vid)!.name;

  // 1. The person seeds a memory from their app (hcp/entries/create, no token).
  const created = await standin.createEntry({ text: "Prefers vegetarian meals on flights.", categories: ["travel_preferences"] });
  say(`person: added a memory (${created.kind})`);

  // 2-4. The agent asks; the person scans the QR and types the number; the VTA holds the request and asks the person.
  const granted = await client.requestGrant(ASK, {
    onPairing: (p) => {
      say(`agent: scan ${p.qr} and type ${p.number}`);
      standin.scanned({ vid: p.vid, threadId: p.threadId, vtaDid: p.vtaDid, number: p.number });
      say("person: scanned, number typed");
    },
    onHeld: async ({ threadId, retryAfter }) => {
      say(`agent: held, resubmitting in ${retryAfter} s`);
      const pending = standin.pending().find((x) => x.threadId === threadId);
      if (pending === undefined) return;
      say(`person: ${name} asks for access:\n${pending.text}`);
      const decided = await standin.decide(threadId);
      say(`person: ${decided.kind}`);
    },
  });
  if (granted.kind !== "granted") throw new Error(`no grant: ${granted.kind}`);
  say(`agent: granted ${granted.grantId}, until ${granted.grant.expiresAt}`);

  // 5. The agent answers from the person's context.
  const answer = await client.query(granted.grantId, { query: "How do they like to fly?", purpose: PURPOSE, categories: ["travel_preferences"] });
  if (answer.kind !== "entries") throw new Error(`query: ${answer.kind}`);
  for (const e of answer.entries) say(`agent: "${e.text}" (for ${answer.purpose}, use until ${e.useUntil})`);

  // 8. The person revokes, and watches "Telling…" until it resolves. The VTA's notice goes out between polls.
  const revoked = await standin.revoke(granted.grantId);
  if (revoked.kind !== "revoked") throw new Error(`revoke: ${revoked.code}`);
  const final = await standin.watchTelling(
    { grantId: granted.grantId, client: client.vid, revokedAt: revoked.revokedAt },
    {
      onState: (st) => say(`person: ${tellingText(name, st, world.clock.now())}`),
      beforePoll: async (poll) => {
        if (poll === 1) say(`VTA: ${await vta.deliverNotices()} revocation notice(s) delivered`);
      },
    },
  );

  // 9. The agent was told: it dropped the grant, and the next query is refused.
  say(`agent: notices processed ${client.processedNotices().length}; grants held ${client.grants().length}`);
  const after = await client.query(granted.grantId, { query: "How do they like to fly?", purpose: PURPOSE });
  say(`agent: query after the notice: ${after.kind}`);
  say(`done: ${final.state}`);
  return lines;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const io = process.argv.includes("--prompt") ? terminalIo() : undefined;
  try {
    await endToEnd((line) => console.log(line), io === undefined ? undefined : promptPolicy(io));
  } finally {
    io?.close();
  }
}
