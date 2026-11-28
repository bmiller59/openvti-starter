// The agent client and the stand-in, both in front of the fake VTA, with the
// reference World's fixed keys, clock and identifiers. Used by the tests and
// by examples/end-to-end.ts.

import type { TrustTaskDocument } from "@openvtc/trust-tasks/runtime";
import { HcpAgentClient, identityFromKeys, type Clock, type HcpAgentClientOptions } from "@starter/hcp-agent-client";

import { HcpManagementStandin, approveAll, type StandinOptions } from "../src/index.js";
import { FakeVta, World, type FakeVtaOptions } from "./fake-vta.js";

export interface Setup {
  world: World;
  vta: FakeVta;
  client: HcpAgentClient;
  standin: HcpManagementStandin;
  clock: Clock;
  /** Every document the stand-in sent, in order. */
  standinSent: TrustTaskDocument<any>[];
}

export function setup(
  options: { vta?: FakeVtaOptions; standin?: Partial<StandinOptions>; client?: Partial<HcpAgentClientOptions>; world?: World } = {},
): Setup {
  const world = options.world ?? new World();
  const vta = new FakeVta(world, options.vta);
  const { provider: P, contextClient: C, management: M } = world;
  const clock: Clock = { now: world.clock.now, issue: world.clock.tick, sleep: async (s) => world.clock.advance(s) };
  const provider = { vid: P.vid, signingKey: P.sigPub, encryptionKey: P.encPub };
  const client = new HcpAgentClient({
    identity: identityFromKeys(C.sigPriv, C.encPriv), // DEMO ONLY keys: the reference World's registered Context Client
    provider,
    carrier: vta.agentCarrier,
    clock,
    newId: world.ids.next,
    ...options.client,
  });
  const standinSent: TrustTaskDocument<any>[] = [];
  const standin = new HcpManagementStandin({
    identity: identityFromKeys(M.sigPriv, M.encPriv), // DEMO ONLY keys: the reference World's Management Client, enrolled as the admin DID
    provider,
    carrier: vta.mgmtCarrier,
    policy: approveAll(),
    clock,
    newId: world.ids.next,
    observer: { sent: (d) => void standinSent.push(d) },
    ...options.standin,
  });
  vta.pushConsent = (wire) => standin.receive(wire);
  vta.pushNotice = (wire) => client.receive(wire);
  return { world, vta, client, standin, clock, standinSent };
}
