// QR scanning behind one function, so the rest of the app does not care where it runs.
//   native (Capacitor on Android/iOS): @capacitor-mlkit/barcode-scanning `scan()`, Google's ready-made scanner UI. On Android it
//     needs Google Play services and its code-scanner module (installed on first use here); it needs no camera permission.
//   browser / PWA: getUserMedia + jsQR on a <video>. Only in a secure context (https, or http://localhost, e.g. over `adb reverse`);
//     on http://<LAN IP> or the emulator's http://10.0.2.2 the browser hides the camera, so use paste or "fetch from laptop".
// The plugin's behaviour on a given phone is not verified here (no device was used to build this kit); every failure falls
// through to an error message, and the page always offers paste and fetch as well.
import { Capacitor } from "@capacitor/core";

export type ScanSource = "native" | "camera" | "none";

/** Which scanner this page would use. */
export function scanSource(): ScanSource {
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("BarcodeScanner")) return "native";
  if (globalThis.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function") return "camera";
  return "none";
}

/** Why there is no camera scanner here, in words a participant can act on. */
export function noScannerReason(): string {
  if (!globalThis.isSecureContext) return `the camera needs a secure page (https or http://localhost); this page is ${location.origin}. Use \`adb reverse tcp:5173 tcp:5173\` and open http://localhost:5173, or paste / fetch below.`;
  return "this browser exposes no camera (navigator.mediaDevices); paste or fetch below.";
}

async function scanNative(): Promise<string> {
  const { BarcodeScanner, BarcodeFormat } = await import("@capacitor-mlkit/barcode-scanning");
  if (Capacitor.getPlatform() === "android") {
    const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
    if (!available) {
      await BarcodeScanner.installGoogleBarcodeScannerModule();
      throw new Error("installing Google's barcode scanner module (needs Play services and a network); try Scan again in a moment");
    }
  }
  const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] });
  const raw = barcodes[0]?.rawValue;
  if (!raw) throw new Error("no QR code was read");
  return raw;
}

/** Scan with the camera into `video`, resolve with the first QR's text. `signal` stops it. */
async function scanCamera(video: HTMLVideoElement, signal?: AbortSignal): Promise<string> {
  const { default: jsQR } = await import("jsqr");
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  const stop = () => { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; video.hidden = true; };
  try {
    video.srcObject = stream;
    video.hidden = false;
    video.setAttribute("playsinline", "");
    await video.play();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    for (;;) {
      if (signal?.aborted) throw new Error("scan cancelled");
      await new Promise((r) => requestAnimationFrame(r));
      if (!video.videoWidth) continue;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
      if (hit?.data) return hit.data;
    }
  } finally {
    stop();
  }
}

/** Scan one QR code with whatever this platform has. */
export async function scanQr(video: HTMLVideoElement, signal?: AbortSignal): Promise<string> {
  const src = scanSource();
  if (src === "native") return scanNative();
  if (src === "camera") return scanCamera(video, signal);
  throw new Error(noScannerReason());
}
