// The pairing QR, drawn with plain characters so it scans from a terminal.
//
// Two styles: `blocks` packs two module rows into one line with half blocks (a square-ish code that fits a
// 80x24 terminal for a link of up to ~250 bytes); `ascii` prints `##` for a dark module and two spaces for a light one,
// for terminals or fonts without block characters. `blocks` draws the LIGHT modules (and the quiet zone), which is
// what a light-on-dark terminal needs; `invert` swaps that for a dark-on-light terminal.

import qrcode from "qrcode-generator";

export type QrStyle = "blocks" | "ascii" | "off";

export interface QrOptions {
  style?: QrStyle;
  /** Swap dark and light (for a dark-on-light terminal). */
  invert?: boolean;
  /** Quiet zone in modules on each side (default 2; the standard asks for 4, phones read 2 from a screen). */
  margin?: number;
}

/** The QR code's modules for `text` (byte mode, error correction M), `true` = dark, with no quiet zone. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(String.fromCharCode(...new TextEncoder().encode(text)), "Byte"); // UTF-8 bytes; the connect link is ASCII anyway
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** The QR for `text` as terminal lines (no trailing newline). Empty for style `off`. */
export function renderQr(text: string, options: QrOptions = {}): string[] {
  const style = options.style ?? "blocks";
  if (style === "off") return [];
  const margin = options.margin ?? 2;
  const inner = qrMatrix(text);
  const size = inner.length + 2 * margin;
  const darkAt = (r: number, c: number): boolean => {
    const r0 = r - margin;
    const c0 = c - margin;
    return r0 >= 0 && c0 >= 0 && r0 < inner.length && c0 < inner.length && inner[r0]![c0]!;
  };
  const lines: string[] = [];
  if (style === "ascii") {
    // ascii prints the dark modules as ink: it is meant for dark-on-light output (a log, a printout).
    for (let r = 0; r < size; r++) {
      let line = "";
      for (let c = 0; c < size; c++) line += darkAt(r, c) !== Boolean(options.invert) ? "##" : "  ";
      lines.push(line.trimEnd());
    }
    return lines;
  }
  // blocks prints the light modules as ink (a light-on-dark terminal), the dark ones when inverted.
  const drawn = (r: number, c: number): boolean => r < size && darkAt(r, c) === Boolean(options.invert);
  for (let r = 0; r < size; r += 2) {
    let line = "";
    for (let c = 0; c < size; c++) {
      const top = drawn(r, c);
      const bottom = drawn(r + 1, c);
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(line);
  }
  return lines;
}
