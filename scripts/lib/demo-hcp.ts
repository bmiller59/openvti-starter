// The parts of `npm run demo:hcp` that need no stack, so they can be tested.
/** The local image tags the lab is started with: the ones `npm run images:pull` leaves for the current pins. */
export function labImages(p: { vta: { version: string; ref: string }; mediator: { version: string; ref: string } }) {
  return { vta: `vta:${p.vta.version}-${p.vta.ref.slice(0, 8)}`, mediator: `mediator:${p.mediator.version}-${p.mediator.ref.slice(0, 8)}` };
}

/** A default `${NAME:-value}` of the kit's lab/stack.sh, so the images it expects are read from it, not copied here. */
export function stackDefault(script: string, name: string): string | undefined {
  return new RegExp(`\\$\\{${name}:-([^}"]+)\\}`).exec(script)?.[1];
}

/**
 * What a consent request says, as lines for the terminal stand-in: the VTA's own sentence for each effect (what a wallet
 * shows), or, for a request with none, every field but its digests.
 */
export function consentLines(payload: unknown): string[] {
  const effects = (payload as { effects?: { summary?: unknown }[] } | undefined)?.effects ?? [];
  const sentences = effects.map((e) => e.summary).filter((s): s is string => typeof s === "string" && s !== "");
  if (sentences.length) return sentences;
  return Object.entries((payload ?? {}) as Record<string, unknown>)
    .filter(([k]) => !["challenge", "payloadDigest", "payload", "proof"].includes(k))
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
}

/** How long the stand-in phone keeps one session. The mediator closes it after about 15 minutes, and it does not reconnect. */
export const PHONE_SESSION_MS = 5 * 60_000;

/** A fresh session for the stand-in phone. The old one is closed first (a mediator keeps one socket per DID); what it held is kept. */
export async function renewWallet<W extends { inbox: unknown[]; close(): void }>(old: W, open: () => Promise<W>): Promise<W> {
  old.close();
  const fresh = await open();
  fresh.inbox.unshift(...old.inbox.splice(0));
  return fresh;
}
