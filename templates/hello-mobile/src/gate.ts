// The "are you really here?" prompt before an approval, behind one function.
//   native: @aparajita/capacitor-biometric-auth (fingerprint/face, device PIN allowed as a fallback by the OS dialog).
//   browser / PWA: a WebAuthn platform passkey with user verification (the phone's own lock-screen check), created on first use.
//   neither: an explicit confirm() that says it is NOT a biometric.
// This is an app-level gate: it decides whether the app signs, it does not bind the approver key to the hardware. The VTA sees
// only the signed decision, never how (or whether) the person was checked. Plugin behaviour on a real phone: not verified here.
import { Capacitor } from "@capacitor/core";
import type { GateResult } from "./flow.ts";

const PASSKEY_ID = "hello-mobile.passkey-id"; // localStorage: the id of the gate passkey this browser created

const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

async function nativeGate(reason: string): Promise<GateResult> {
  const { BiometricAuth } = await import("@aparajita/capacitor-biometric-auth");
  const info = await BiometricAuth.checkBiometry();
  if (!info.isAvailable && !info.deviceIsSecure) return { ok: false, method: "biometric", detail: info.reason || "no biometric or screen lock is set up on this device" };
  try {
    await BiometricAuth.authenticate({ reason, androidTitle: "Approve on this phone", androidSubtitle: reason, allowDeviceCredential: true, cancelTitle: "Cancel" });
    return { ok: true, method: info.isAvailable ? "biometric" : "device lock" };
  } catch (e) {
    return { ok: false, method: "biometric", detail: String((e as { code?: string }).code ?? (e as Error).message) };
  }
}

async function passkeyAvailable(): Promise<boolean> {
  try { return !!globalThis.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
}

async function passkeyGate(): Promise<GateResult> {
  const rpId = location.hostname;
  let id: string | null = null;
  try { id = localStorage.getItem(PASSKEY_ID); } catch { /* storage blocked */ }
  try {
    if (!id) {
      const c = (await navigator.credentials.create({
        publicKey: {
          rp: { name: "hello-mobile approver gate", id: rpId },
          user: { id: random(16), name: "approver", displayName: "Approver gate" },
          challenge: random(32),
          pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
          authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
          timeout: 60_000,
        },
      })) as PublicKeyCredential | null;
      if (!c) return { ok: false, method: "passkey", detail: "no passkey was created" };
      id = b64u(c.rawId);
      try { localStorage.setItem(PASSKEY_ID, id); } catch { /* next time it asks to create again */ }
      return { ok: true, method: "passkey (created now)" };
    }
    const a = await navigator.credentials.get({
      publicKey: { challenge: random(32), rpId, allowCredentials: [{ type: "public-key", id: fromB64u(id) }], userVerification: "required", timeout: 60_000 },
    });
    return a ? { ok: true, method: "passkey" } : { ok: false, method: "passkey", detail: "cancelled" };
  } catch (e) {
    return { ok: false, method: "passkey", detail: (e as Error).name === "NotAllowedError" ? "cancelled or timed out" : (e as Error).message };
  }
}

/** Which gate this page would use, for the status line. */
export async function gateKind(): Promise<"biometric" | "passkey" | "confirm"> {
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("BiometricAuthNative")) return "biometric";
  if (await passkeyAvailable()) return "passkey";
  return "confirm";
}

export async function presenceGate(reason: string): Promise<GateResult> {
  const k = await gateKind();
  if (k === "biometric") return nativeGate(reason);
  if (k === "passkey") return passkeyGate();
  const ok = globalThis.confirm(`${reason}\n\nNo biometric or passkey is available here, so this is only a confirmation, not a presence check.`);
  return { ok, method: "confirm (no biometric available)" };
}
