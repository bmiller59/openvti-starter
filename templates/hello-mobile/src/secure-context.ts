// vta-client calls crypto.randomUUID() for Trust Task ids. Browsers only provide it in a secure context (https or localhost),
// and a phone loading the dev server as http://10.0.2.2:5173 (emulator) or http://<LAN IP>:5173 is not one. getRandomValues()
// is available everywhere, so fill the gap with an RFC 4122 v4 id. Imported first by the phone page.
const c = globalThis.crypto as Crypto & { randomUUID?: () => string };
if (c && typeof c.randomUUID !== "function") {
  (c as any).randomUUID = () => {
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
}
export {};
