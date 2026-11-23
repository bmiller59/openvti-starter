# Mobile app starter (Capacitor)

Back to the [docs index](README.md). Read [SECURITY.md](SECURITY.md) first.

`templates/hello-mobile` is a small Capacitor app on the same Vite + TypeScript + `@starter/vta-client` stack as the web templates. The first demo is the **pocket approver**: a laptop shows a consent request as a QR code plus a 6-character match code, and the phone scans it, verifies it, asks for a biometric, signs the decision and sends it back.

Create your own copy with `npm run new` and pick `hello-mobile`. The template's own [README](../templates/hello-mobile/README.md) has the full run steps.

## Why Capacitor, not a native wallet app

- The client packages are browser TypeScript, so the web code carries over to a phone almost unchanged.
- A native wallet app needs Node 20, JDK 17, Android Studio, Xcode and a first native build, and it reaches a VTA only over DIDComm through a mediator. That needs `MODE=tunnel`, which the event plan keeps out of the room. Such an app stays a good optional stretch (for example as the approver in tunnel mode), not the base.
- A PWA needs no toolchain and is the fallback: the same pages run in a phone browser.

## Before you start

| You need | For | Check |
| --- | --- | --- |
| Node 22 or newer, `npm install` run at the repo root | everything (Capacitor 8's CLI needs Node 22) | `npm run doctor` |
| Docker and the local VTA/VTC images | the stack the requester talks to (`npm run up`) | `npm run doctor` |
| `adb` (Android platform-tools) | a USB phone or emulator; optional, `npm run doctor` reports it as "adb (optional)" and never fails on it | `adb devices` |
| Android Studio with an SDK, and **JDK 21** (JDK 17 fails) | only for the Capacitor app, not for the phone-browser route | `java -version` |

## Quick start: phone browser, no Android toolchain

From the repo root. Use your own copy (`npm run new -- my-approver --from hello-mobile`, then replace `-w @starter/hello-mobile`
with `-w @apps/my-approver`) or run the template in place as below.

```sh
npm run reset                    # only if a stack exists: the approval rule is seeded on a volume's FIRST boot
npm run approvals:setup          # mints the approver key (.vta/approver.json) and writes APPROVER_DID to .env
WITH_VTC=1 npm run up            # VTA (and VTC) on localhost
npm run dev -w @starter/hello-mobile   # phone page on :5173, laptop page on :5173/laptop.html
npm run approvals:demo           # second terminal: the requester is refused, writes .vta/refusal.json and waits
```

1. On the laptop open <http://localhost:5173/laptop.html>: the pending request as a QR plus a match code (the `approvals:demo` terminal prints the same code).
2. Phone on USB with debugging on: `adb reverse tcp:5173 tcp:5173`, then open <http://localhost:5173> in the phone's Chrome. Over `adb reverse` the page is `localhost`, a secure context, so camera and passkeys work.
3. Tap **Scan the laptop's QR** (or **Fetch from the laptop** / **Paste instead** with no camera), type the match code, tap **Approve** and confirm the prompt.
4. `approvals:demo` prints `approved and executed`. **Deny** makes it stop with "denied or lapsed".

Stop with `npm run down`; `npm run reset` also deletes the volumes and `.vta/`. Failures name their cause; first try `npm run doctor`.

## Capacitor Android app

Needs the Android SDK and JDK 21. The template ships no `android/` folder; you generate it (`npm run new` never copies one):

```sh
# run in the template, or in your copy from `npm run new` (then cd apps/my-approver and drop the -w option)
npm run android:add -w @starter/hello-mobile    # vite build && cap add android (needs no SDK)
CAP_SERVER_URL=http://localhost:5173 npx cap sync android    # (from the template folder) live reload: the app loads the Vite dev server
npm run dev -w @starter/hello-mobile            # keep it running
adb reverse tcp:5173 tcp:5173     # USB phone; an emulator can use CAP_SERVER_URL=http://10.0.2.2:5173 instead
npm run android:run -w @starter/hello-mobile    # or npx cap open android and Run in Android Studio
```

Re-run `cap sync` whenever `CAP_SERVER_URL` changes. All the details (emulator, Wi-Fi, plugins, bundled build, iOS) are in the
[template README](../templates/hello-mobile/README.md). Scripts in the template: `dev`, `dev:lan`, `build`, `typecheck`, `test`, `android:add`, `android:sync`, `android:run`.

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

| Area | Status |
| --- | --- |
| Unit tests (tamper, wrong recipient, expiry, wrong code, QR round trip, page ids, dev key only in the dev server) | Verified: 15 tests, run by `npm test` and CI |
| Typecheck and `vite build` | Verified (2026-11-22, on current main) |
| The phone's protocol code (`src/flow.ts`: verify, match code, gate, sign, submit) against a live local VTA 0.83.0 / VTC 0.31.0 (`npm run up`, `approvals:setup`, `approvals:demo`) | Verified once on 2026-11-22 with a script and a stubbed gate: granted, and the demo printed `approved and executed`. The script is not kept in the repo, so this is not repeatable by CI |
| Android emulator (API 35) running the debug APK against a **mock VTA**: native biometric prompt, wrong code, approve, deny, cancelled prompt | Verified earlier, not repeated on current main |
| The pages in a browser or WebView against the live stack, `laptop.html` rendering, the dev proxy | **Not verified** with the 0.83/0.31 pins |
| Decoding a real QR with the native scanner or the browser camera | **Not verified** |
| A physical phone, a real biometric, bundled builds and `CapacitorHttp`, iOS | **Not verified** |
| `cap sync` / `cap add android` / Gradle builds | **Not run** in the 2026-11-22 re-check (no Android SDK or JDK 21 used) |

## Limits to know

- The phone uses a copy of `.vta/approver.json`; there is no supported way yet to enroll a key generated on the phone.
- The biometric is an app-level gate, not hardware-bound, and the VTA cannot tell whether a prompt happened.
- The request travels by QR or the dev server, not messaging, which is why it works in `MODE=local`.
- Push notifications are not supported by the starter's services.
