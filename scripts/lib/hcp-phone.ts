// Make a linked phone the person's HCP Management Client: the one key the VTA puts HCP access requests to.
//
// A VTA with one unrestricted administrator uses that one. Linking a phone makes a second, and the VTA does not choose
// between two: until one is named, every HCP request is refused ("Ambiguous"). The name must be the phone's long-term
// did:peer, which exists only once linking has finished (Keyring swaps the did:key it showed for it), so this runs in two parts:
//   prepare()  before or after the grant: the lab admin holds the role and sets the person's HCP context, which only the holder may do
//   name()     once the did:peer is an administrator: the lab admin hands the role to it
// Pure over `task` (one signed Trust Task over TSP: the VTA refuses these over HTTPS), so it is tested without a VTA.
export type Task = (type: string, payload: unknown) => Promise<any>;

const TT = "https://trusttasks.org/spec";
const GET = `${TT}/hcp/management-client/get/0.1`;
const SET = `${TT}/hcp/management-client/set/0.1`;
/** Where the person's notes live, and the category of an entry that names none: the one Keyring files its notes under. */
export const HCP_SOURCES = { sources: [{ contextId: "general", prefixes: [], defaultCategory: "general_preferences" }] };

const code = (e: unknown) => String((e as { code?: string }).code ?? "");

/** Another key holds the role, and only that key can hand it on. */
export class RoleHeld extends Error {
  constructor(readonly holder: string) {
    super(`another key is already the HCP Management Client (${holder}); only it can hand the role on`);
  }
}

/** Open a connection, trying again a few times. For connecting only: nothing has been sent to the VTA when it fails. */
export async function retryConnect<T>(connect: () => Promise<T>, o: { tries?: number; everyMs?: number } = {}): Promise<T> {
  for (let left = (o.tries ?? 6) - 1; ; left--) {
    try {
      return await connect();
    } catch (e) {
      if (left <= 0) throw e;
      await new Promise((r) => setTimeout(r, o.everyMs ?? 3000));
    }
  }
}

/** The key in effect, or undefined when there is none. */
export async function managementClient(task: Task): Promise<string | undefined> {
  const r = await task(GET, {});
  return typeof r?.managementClient === "string" ? r.managementClient : undefined;
}

/** The lab admin takes the role if nobody was named, and sets the person's HCP context. Safe to repeat. Throws RoleHeld when another key has it. */
export async function prepare(task: Task, admin: string): Promise<void> {
  const holder = await managementClient(task);
  if (holder && holder !== admin) throw new RoleHeld(holder);
  await task(`${TT}/vta/contexts/create/1.0`, { id: "general", name: "General" }).catch((e) => {
    if (!/conflict|exists/i.test(`${code(e)} ${(e as Error).message}`)) throw e;
  });
  // Named, not only "the sole administrator": the role then stays with the lab admin while the phone is being linked.
  await task(SET, { did: admin });
  await task(`${TT}/hcp/context-sources/set/0.1`, HCP_SOURCES);
}

/** Hand the role to the phone and read it back. */
export async function name(task: Task, phone: string): Promise<void> {
  const holder = await managementClient(task);
  if (holder !== phone) await task(SET, { did: phone, replace: true });
  const now = await managementClient(task);
  if (now !== phone) throw new Error(`the VTA still reports ${now ?? "nobody"} as the HCP Management Client`);
}

export interface AclAdmin { subject: string; label?: string }

/** The administrators in an acl/list reply that a phone could be: role admin, a did:peer. */
export function phoneAdmins(reply: unknown): AclAdmin[] {
  const list = (reply as any)?.entries ?? (reply as any)?.acl ?? reply;
  if (!Array.isArray(list)) return [];
  return list
    .filter((e: any) => e?.role === "admin" && String(e?.subject ?? e?.did ?? "").startsWith("did:peer:"))
    .map((e: any) => ({ subject: e.subject ?? e.did, ...(e.label ? { label: e.label } : {}) }));
}

/** Wait until linking has finished: an administrator did:peer that was not there before. Undefined when time runs out. */
export async function waitForPhone(list: () => Promise<unknown>, before: ReadonlySet<string>, o: { timeoutMs: number; everyMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number }): Promise<string | undefined> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const end = now() + o.timeoutMs;
  for (;;) {
    // A reading that fails (a quick tunnel hiccup) is not an answer: ask again until the limit.
    const fresh = phoneAdmins(await list().catch(() => [])).filter((a) => !before.has(a.subject));
    if (fresh.length > 1) throw new Error("more than one phone was linked at once; name one: npm run agent-connect:link -- name <did:peer:...>");
    if (fresh[0]) return fresh[0].subject;
    if (now() >= end) return undefined;
    await sleep(o.everyMs ?? 3000);
  }
}
