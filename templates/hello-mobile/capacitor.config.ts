import type { CapacitorConfig } from "@capacitor/cli";

// Read by `npx cap sync` / `npx cap run`, not by Vite. Two ways to run the app on a phone:
//
//   Live reload (the event default): CAP_SERVER_URL=http://localhost:5173 npx cap sync android
//     The WebView loads the Vite dev server, so the /__vta proxy, the embedded dev key and hot reload all work.
//     http://localhost:5173 works on a USB phone or an emulator after `adb reverse tcp:5173 tcp:5173`; without it the emulator
//     uses http://10.0.2.2:5173 (no camera in the WebView there: not a secure origin; the native scanner still works).
//     Plain http needs `cleartext`, set below only for an http:// server URL.
//
//   Bundled (no CAP_SERVER_URL): the app ships dist/ and is served as https://localhost (Android) or capacitor://localhost (iOS).
//     There is no dev server, so no proxy and no /__refusal; the page calls MOBILE_VTA_URL (set it before `vite build`), which
//     must be a VTA the phone can reach (MODE=tunnel). The VTA's CORS list holds only http://localhost:<port> origins, so
//     CapacitorHttp is turned on to send fetch() through native HTTP, where CORS does not apply. That patching is from
//     Capacitor's docs and was not exercised with this kit; if it misbehaves, set CORS_ORIGINS_TOML instead (docs/MODES.md).
const serverUrl = process.env.CAP_SERVER_URL?.trim();

const config: CapacitorConfig = {
  // Change this to your own reverse-DNS id before installing on a phone you care about.
  appId: "org.example.hellomobile",
  appName: "Pocket approver",
  webDir: "dist",
  server: serverUrl ? { url: serverUrl, cleartext: serverUrl.startsWith("http://") } : { androidScheme: "https" },
  plugins: { CapacitorHttp: { enabled: !serverUrl } },
};

export default config;
