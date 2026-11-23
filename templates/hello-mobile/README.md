# hello-mobile: Pocket approver

A phone app for the [approvals demo](../../docs/APPROVALS.md). The laptop asks the VTA to run a gated task, and the VTA refuses it
until an approver agrees. The laptop then shows the VTA-signed consent request as a QR code with a six-character match code. The
phone scans the code and verifies the request against the VTA's verified `did:webvh` log. You type the code you see on the laptop,
confirm with a biometric, and the phone signs and sends the `task-consent/decision`. The laptop's next retry then runs the task.

The stack is Vite + TypeScript + `@starter/vta-client`, the same as `hello-web`, wrapped in [Capacitor](https://capacitorjs.com)
for Android. The same page also runs as a plain web page (PWA-style) in the phone's browser, so you need no Android toolchain to try it.

Labels: **[verified]** run while building this template; **[emulator]** run on an Android 15 (API 35, Google Play) emulator against a
mock VTA (a real did:webvh log and real signatures, but no real auth, ACLs or task execution); **[unverified]** not tried. No physical
phone and no live VTA were used for the Android app. On 2026-11-22 the protocol code (`src/flow.ts`) alone was also run against a live local VTA 0.83.0 / VTC 0.31.0 with a stubbed gate **[verified]**; the pages, camera and biometric were not. See [docs/MOBILE-APP.md](../../docs/MOBILE-APP.md) for the full table.

## Run the demo (laptop + phone browser, no Android SDK)

```sh
npm run reset                    # only if a stack exists: the approval rule is seeded on a volume's FIRST boot
npm run approvals:setup          # mints the approver key (.vta/approver.json) and APPROVER_DID
WITH_VTC=1 npm run up
npm run dev -w @starter/hello-mobile     # serves the phone page (/) and the laptop page (/laptop.html) on 5173
npm run approvals:demo           # second terminal: the requester. It is refused, writes .vta/refusal.json and waits
```

1. On the laptop, open http://localhost:5173/laptop.html. It shows the QR and the match code; the `approvals:demo` terminal prints the same code.
2. Connect an Android phone by USB with USB debugging on, run `adb reverse tcp:5173 tcp:5173`, then open **http://localhost:5173** in Chrome on the phone.
   Through `adb reverse` the page is `localhost`, a secure context, so the camera and passkeys work.
3. Tap **Scan the laptop's QR**. Type the code you see on the laptop, tap **Approve**, and confirm the prompt.
4. The `approvals:demo` terminal prints `approved and executed`. A **Deny** makes it stop with "denied or lapsed".

The QR carries the signed request itself (about 1 KB at error-correction level L) **[verified in unit tests: encoded, then decoded with
the phone page's decoder]**. A larger request, or `laptop.html?qr=url`, turns the QR into a link to `/__refusal` on the dev server.
**Fetch from the laptop** and **Paste instead** load the same request without a camera. All three paths go through the same
signature check.

## Run it as an Android app (Capacitor)

You need Node 22+ (Capacitor 8's CLI requires it), Android Studio with an SDK, and a phone or emulator. Capacitor 8 compiles for
Java 21: Android Studio's bundled JDK is fine, but a command-line `./gradlew` needs `JAVA_HOME` set to a JDK 21 (JDK 17 fails). This template ships
no `android/` folder; you generate it:

```sh
cd apps/my-approver               # after: npm run new -- my-approver --from hello-mobile
npm run android:add               # vite build && cap add android  (copies the native project; needs no SDK)
CAP_SERVER_URL=http://localhost:5173 npx cap sync android   # live reload: the app loads the Vite dev server
npm run dev                       # keep it running
adb reverse tcp:5173 tcp:5173     # USB phone or emulator
npm run android:run               # or: npx cap open android, then Run in Android Studio
```

- **Live reload is the event default.** With `CAP_SERVER_URL` set, the WebView loads the dev server. You keep the `/__vta`
  proxy, the dev-only approver key and hot reload, and the VTA stays on `127.0.0.1` with no compose change. `capacitor.config.ts`
  sets `cleartext: true` only for an `http://` server URL. Run `cap sync` again whenever you change `CAP_SERVER_URL`.
- **Emulator without `adb reverse`:** `CAP_SERVER_URL=http://10.0.2.2:5173` (the emulator's route to the host). That origin is
  not secure, so the WebView has no `getUserMedia` (the native scanner still works) and no `crypto.randomUUID`. `src/secure-context.ts`
  fills in `crypto.randomUUID` from `getRandomValues`. **[emulator]**: the page loads over cleartext http, verifies the request and
  sends the decision; the status line reads `scanner: native · gate: biometric`.
- **Coming back from the scanner can reload the page.** Google's scanner is a separate screen; while it is open the WebView can
  lose the Vite dev server's socket, and Vite then reloads the page when the app returns (seen on the emulator, not every time).
  `src/phone.ts` keeps the scan's result in `sessionStorage` for 30 s and picks it up after such a reload **[emulator]**.
- **Wi-Fi:** `npm run dev:lan` (`vite --host`) and `CAP_SERVER_URL=http://<laptop LAN IP>:5173`. This only works if the venue
  network lets devices see each other. Plain http over the LAN is not a secure context (same limits as 10.0.2.2), and **anyone on
  the network can open the page and read the embedded approver key**. Prefer USB.
- **Native plugins** sit behind small adapters, each with a web fallback:
  - `src/scanner.ts`: [`@capacitor-mlkit/barcode-scanning`](https://github.com/capawesome-team/capacitor-mlkit) `scan()`, Google's ready-made scanner UI. It needs Google Play
    services, installs its module on first use and needs no camera permission. The web fallback is `getUserMedia` + jsQR.
  - `src/gate.ts`: [`@aparajita/capacitor-biometric-auth`](https://github.com/aparajita/capacitor-biometric-auth), with the device PIN allowed. The web fallback is a WebAuthn
    platform passkey with user verification, then a plain `confirm()` that says it is not a biometric.
  - `cap add`/`cap sync` find both plugins **[verified]**. On the emulator **[emulator]**: Google's scanner UI opens with no manifest
    changes and shows the camera; a cancel comes back as `failed: scan canceled.`. Decoding a real QR through it is **[unverified]**
    (the emulator's virtual-scene camera could not be pointed at a QR poster headless). The biometric prompt appears with the request's
    match code, an enrolled emulator fingerprint (`adb emu finger touch 1`) approves, and a cancelled prompt signs and sends nothing.
    The biometric needs a screen lock and an enrolled fingerprint (Settings > Security). On a physical phone both are **[unverified]**. If you switch to the plugin's
    `startScan()` (your own camera UI), add the `CAMERA` permission and the `com.google.mlkit.vision.DEPENDENCIES` meta-data from its README to `android/app/src/main/AndroidManifest.xml`.
- **Bundled build (no dev server)**: leave `CAP_SERVER_URL` unset. The app is served as `https://localhost` (`capacitor://localhost`
  on iOS). It has no proxy, no `/__refusal` and no embedded key: you paste `.vta/approver.json` once, and it is kept in local
  storage. Set `MOBILE_VTA_URL` to a VTA the phone can reach before `vite build`. That means `MODE=tunnel`: the local VTA is bound to the laptop's
  loopback. The VTA's CORS list holds only `http://localhost:<port>` origins, so the config turns on `CapacitorHttp`, which sends
  `fetch` through native HTTP, where CORS does not apply **[unverified with this kit]**. Otherwise use `CORS_ORIGINS_TOML` ([docs/MODES.md](../../docs/MODES.md)).
  Hand the request over by QR or paste (no Fetch button there).
- **iOS:** `npx cap add ios` on a Mac with Xcode. Not tried.

## What this does and does not show

- It shows the real protocol against the real VTA. The phone verifies the VTA's signature, the recipient and the expiry, and it requires the typed
  match code (checked *before* the biometric prompt, so it never asks for a fingerprint to approve a mismatch). It signs the decision
  with `assertionMethod`, and it opens a REST session as the approver. `approvals:demo` grants that minimal `monitor` entry; see
  [APPROVALS.md](../../docs/APPROVALS.md).
- **The approver key is a copy of `.vta/approver.json`, not a key generated in the phone.** The VTA only asks approvers named on
  its first boot, so the phone must use that DID. DEV ONLY: `npm run dev` embeds the key in the page it serves, and `vite build` never does
  (tested in `test/qr.test.ts`).
- **The biometric is an app-level gate.** It decides whether the app signs. It does not bind the key to secure hardware, and the VTA
  cannot tell whether a prompt happened. A stolen, unlocked phone with this app can approve ([MOBILE-WALLET.md](../../docs/MOBILE-WALLET.md)).
- **The request travels by QR (or the dev server), not by messaging.** That is why this works in `MODE=local`. The VTA's own push to an
  approver is not used.
- `.vta/refusal.json` stays after a decision. The laptop page keeps showing the old request until `approvals:demo` writes a new one.
  The request expires after 15 minutes, and the laptop page says when it has.
- The page reaches the VTA through the dev server. If something fails, the page states the cause, e.g. a stack that is down: run
  `npm run doctor`.

Files: `src/flow.ts` (scan → verify → code → gate → sign → send, unit-tested), `src/qr.ts`, `src/scanner.ts`, `src/gate.ts`,
`src/approver-key.ts`, `src/phone.ts` / `index.html` (phone), `src/laptop.ts` / `laptop.html` (laptop), `vite.config.ts`, `capacitor.config.ts`.
Tests: `npm test -w @starter/hello-mobile`.
