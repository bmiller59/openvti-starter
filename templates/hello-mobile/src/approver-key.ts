// Which key this phone approves with. DEV ONLY, like VTA_CREDENTIAL in the web templates.
// The VTA only asks approvers it was told about on its first boot (APPROVER_DID, seeded by `npm run approvals:setup`), so the
// phone must hold THAT key: `npm run dev` embeds .vta/approver.json in the page it serves (vite.config.ts). A bundled build
// (`vite build`, `cap sync`) does not embed it, so a bundled app asks you to paste it once and keeps it in localStorage.
// Both are a copy of a software key, not a key made and kept in the phone's secure hardware (docs/MOBILE-WALLET.md).
import { identityFromSeed, seedFromMultibase, type Identity } from "@starter/vta-client";

const STORE = "hello-mobile.approver-key";

/** A pasted value: the whole .vta/approver.json, or just its privateKeyMultibase. */
export function identityFromPaste(text: string): Identity {
  const t = text.trim();
  const mb = t.startsWith("{") ? JSON.parse(t).privateKeyMultibase : t;
  if (typeof mb !== "string" || !mb.startsWith("z")) throw new Error("paste the contents of .vta/approver.json (or its privateKeyMultibase)");
  return identityFromSeed(seedFromMultibase(mb));
}

export function loadApprover(embedded: { privateKeyMultibase: string } | null): { id: Identity; source: "dev server" | "pasted" } | undefined {
  if (embedded?.privateKeyMultibase) return { id: identityFromSeed(seedFromMultibase(embedded.privateKeyMultibase)), source: "dev server" };
  let saved: string | null = null;
  try { saved = localStorage.getItem(STORE); } catch { /* storage blocked */ }
  if (!saved) return undefined;
  try { return { id: identityFromPaste(saved), source: "pasted" }; } catch { return undefined; }
}

export function savePastedApprover(text: string): Identity {
  const id = identityFromPaste(text);
  try { localStorage.setItem(STORE, text.trim()); } catch { /* works for this page load only */ }
  return id;
}

export function forgetPastedApprover(): void {
  try { localStorage.removeItem(STORE); } catch { /* nothing stored */ }
}
