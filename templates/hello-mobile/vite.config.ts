import { readFileSync } from "node:fs";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { devProxy, VTA_PROXY } from "../../scripts/lib/dev-proxy.ts";

// Two pages from one dev server:
//   /             the phone: scan the consent QR, verify, type the match code, biometric, sign and send the decision
//   /laptop.html  the laptop: shows the pending request from `npm run approvals:demo` as a QR plus its match code
// The phone reaches this server over USB (`adb reverse tcp:5173 tcp:5173`, then http://localhost:5173), from the emulator
// (http://10.0.2.2:5173), or over Wi-Fi with `npm run dev:lan` (vite --host). It calls /__vta here and Vite forwards to VTA_URL,
// so the VTA's CORS list never applies and the VTA can stay on 127.0.0.1 (README.md).
//
// DEV ONLY: `vite` (serve) embeds the approver's private key from .vta/approver.json in the page, the same way the web templates
// embed VTA_CREDENTIAL. With --host that key is readable by anyone on the network who can open the page. `vite build` (what a
// bundled Capacitor app ships) never embeds it; the bundled app asks for it once instead.
export default defineConfig(({ command, mode }) => {
  const e = loadEnv(mode, "../..", ["VTA_", "APPROVER_", "MOBILE_"]);
  const root = (f: string) => new URL(`../../${f}`, import.meta.url);
  let approver: { did: string; privateKeyMultibase: string } | null = null;
  try { approver = JSON.parse(readFileSync(root(".vta/approver.json"), "utf8")); } catch { /* run npm run approvals:setup */ }

  // DEV ONLY: the requester's refusal (written by `npm run approvals:demo`), for the laptop page and the phone's "fetch" button.
  // It holds VTA-signed consent requests, no secrets; the phone verifies the signature whatever this server says.
  const refusal: Plugin = {
    name: "serve-refusal",
    configureServer(s) {
      s.middlewares.use("/__refusal", (_req, res) => {
        res.setHeader("cache-control", "no-store");
        try {
          const body = readFileSync(root(".vta/refusal.json"));
          res.setHeader("content-type", "application/json");
          res.end(body);
        } catch {
          res.statusCode = 404;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end("No pending request: .vta/refusal.json does not exist. Run `npm run approvals:demo` at the repo root.");
        }
      });
    },
  };

  return {
    envDir: "../..",
    plugins: [refusal],
    define: {
      __MOBILE__: JSON.stringify({
        vtaProxy: VTA_PROXY,
        // A bundled app has no dev server, so no proxy: set MOBILE_VTA_URL to a VTA the phone can reach (tunnel mode) before `vite build`.
        vtaUrl: e.MOBILE_VTA_URL ?? "",
        target: e.VTA_URL ?? "http://localhost:8100",
        approver: command === "serve" ? approver : null,
        approverDid: e.APPROVER_DID || approver?.did || "",
        dev: command === "serve",
      }),
    },
    server: { port: 5173, proxy: devProxy({ vtaUrl: e.VTA_URL }) },
    // Builds the phone page only: laptop.html needs the dev server's /__refusal, so it is a dev-server page.
    build: { target: "es2022" },
  };
});
