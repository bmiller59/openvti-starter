# Mobile app starter (Capacitor)

Back to the [docs index](README.md). Read [SECURITY.md](SECURITY.md) first.

`templates/hello-mobile` is a small Capacitor app on the same Vite + TypeScript + `@starter/vta-client` stack as the web templates. The first demo is the **pocket approver**: a laptop shows a consent request as a QR code plus a 6-character match code, and the phone scans it, verifies it, asks for a biometric, signs the decision and sends it back.

Create your own copy with `npm run new` and pick `hello-mobile`. The template's own [README](../templates/hello-mobile/README.md) has the full run steps.

## Why Capacitor, not a native wallet app

- The client packages are browser TypeScript, so the web code carries over to a phone almost unchanged.
- A native wallet app needs Node 20, JDK 17, Android Studio, Xcode and a first native build, and it reaches a VTA only over DIDComm through a mediator. That needs `MODE=tunnel`, which the event plan keeps out of the room. Such an app stays a good optional stretch (for example as the approver in tunnel mode), not the base.
- A PWA needs no toolchain and is the fallback: the same pages run in a phone browser.

## Ways to run it

| Route | Needs | Notes |
| --- | --- | --- |
| Phone browser (PWA) | `adb reverse tcp:5173 tcp:5173` | Camera needs https or localhost, so use `adb reverse`, not a LAN IP. |
| Capacitor app, live reload | Android SDK, **JDK 21** | `CAP_SERVER_URL=http://10.0.2.2:5173` for an emulator, `localhost` with `adb reverse` for a USB phone. |
| Bundled build (no dev server) | tunnel or farm mode | The proxy is gone and the app origin is not in the VTA's CORS list. `CapacitorHttp` is configured but unverified. |

## Pieces

- `index.html` / `src/phone.ts`: scan (or fetch, or paste), type the match code, approve or deny.
- `laptop.html` / `src/laptop.ts`: shows the pending request as QR plus code. Holds no key and signs nothing.
- `src/flow.ts`: the tested protocol steps (verify, match code, gate, sign, submit).
- `src/scanner.ts` and `src/gate.ts`: adapters. Native MLKit and biometric plugin in the app; camera with jsQR and a WebAuthn passkey in a browser.
- The requester is the CLI `npm run approvals:demo`; see [APPROVALS.md](APPROVALS.md).

## What was and was not verified

Verified: unit tests (tamper, wrong recipient, expiry, wrong code, QR round trip), typecheck, web build, and an Android emulator run (API 35) of the debug APK against a **mock VTA** covering the native biometric prompt, a wrong code, approve, deny and a cancelled prompt.

Not verified: a live VTA round trip and `laptop.html` with `approvals:demo`, decoding a real QR with the native scanner, a physical phone, bundled builds and `CapacitorHttp`, iOS, and the browser fallbacks on a device.

## Limits to know

- The phone uses a copy of `.vta/approver.json`; there is no supported way yet to enroll a key generated on the phone.
- The biometric is an app-level gate, not hardware-bound, and the VTA cannot tell whether a prompt happened.
- The request travels by QR or the dev server, not messaging, which is why it works in `MODE=local`.
- Push notifications are not supported by the starter's services.
