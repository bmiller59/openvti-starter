// Shared by the live checks: `npm run test:roles` and `npm run e2e`. Neither runs in `npm test`. They drive your own stack
// (MODE=local, or MODE=tunnel, where every call goes out through the public quick-tunnel URLs); never a Farm.
import { env, LOCAL_VTA_URL, LOCAL_VTC_URL, mode, vtcUrl } from "../env.js";

/** Why your own stack cannot be used, or undefined when both services answer. Never throws. */
export async function stackProblem(): Promise<string | undefined> {
  if (mode() === "farm") return "MODE=farm: these checks drive your own Docker stack (MODE=local or MODE=tunnel), not a Farm.";
  const vta = env("VTA_URL") ?? LOCAL_VTA_URL;
  const vtc = vtcUrl();
  if (!env("VTA_CREDENTIAL")) return "no VTA_CREDENTIAL in .env. Start the stack with `WITH_VTC=1 npm run up`.";
  for (const [what, base] of [["VTA", vta], ["VTC", vtc]] as const) {
    try {
      const r = await fetch(`${base.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) return `${what} at ${base} answered HTTP ${r.status}. Start the stack with \`WITH_VTC=1 npm run up\`.`;
    } catch {
      return `${what} at ${base} did not answer. Start the stack with \`WITH_VTC=1 npm run up\`.`;
    }
  }
  return undefined;
}

/**
 * Print a clear SKIP and exit 0, unless REQUIRE_STACK=1 (use that in CI that is supposed to have the stack): then FAIL, exit 1.
 * A caller that must tell a skip from a pass (pins:verify) sets SKIP_EXIT_STATUS (1-125) and gets that status instead of 0.
 */
export function skip(what: string, why: string): never {
  const need = process.env.REQUIRE_STACK === "1";
  console.error(`${need ? "FAIL" : "SKIP"} ${what}: ${why}`);
  process.exit(need ? 1 : skipExitStatus(process.env));
}

/** The exit status of a skip: SKIP_EXIT_STATUS when it is a whole number from 1 to 125, else 0. */
export function skipExitStatus(env: Record<string, string | undefined>): number {
  const n = Number(env.SKIP_EXIT_STATUS);
  return Number.isInteger(n) && n >= 1 && n <= 125 ? n : 0;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Paces calls to stay inside the VTC's admission budgets (docs/VTC-SURFACE.md): a signer with no ACL entry shares one
 * per-address bucket (burst 10, then one per 5 s); a known signer has its own (burst 60, then one per 500 ms).
 * It spends less than the burst on purpose, then spaces calls by the refill time.
 */
export class Pacer {
  private n = 0;
  private last = 0;
  constructor(private readonly burst: number, private readonly gapMs: number) {}
  async next(): Promise<void> {
    if (this.n++ >= this.burst) {
      const wait = this.last + this.gapMs - Date.now();
      if (wait > 0) await sleep(wait);
    }
    this.last = Date.now();
  }
}
export const anonymousPacer = () => new Pacer(7, 5200);
export const knownPacer = () => new Pacer(50, 550);
