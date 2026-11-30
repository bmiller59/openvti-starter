import { readFileSync } from "node:fs";

/** One image built from its own ref of the VTI monorepo. */
export interface ImagePin { image: string; tag: string; ref: string; version: string; service: string; features?: string }
export interface MediatorPin { image: string; repo: string; ref: string; version: string; features: string; service: string }
/** Prebuilt images (docs/IMAGES.md). `digest` is the multi-arch index digest the publish workflow reports; null = not recorded. */
export interface ImagesPin {
  /** The one switch: can participants pull the prebuilt images? false = everyone builds locally and IMAGES=auto never touches the network. */
  available: boolean;
  /** One line: why `available` is what it is. */
  why: string;
  registry: string;
  platforms: string[];
  note: string;
  /** Who must have signed the published images (docs/VERIFY.md). */
  verify: { repo: string; workflow: string; issuer: string; note: string };
  vta: { digest: string | null };
  vtc: { digest: string | null };
  mediator: { digest: string | null };
}
export interface Pins {
  updated: string;
  vti: { repo: string; vta: ImagePin; vtc: ImagePin; pinnedOn: string; why: string; note: string };
  messaging: {
    mediator: MediatorPin;
    redis: { image: string; tag: string };
    cloudflared: { validated: string; note: string };
    why: string;
    note: string;
  };
  images: ImagesPin;
  farm: { assumed: Record<string, string>; note: string; portal: Record<string, string> };
  npm: Record<string, string>;
}
/**
 * A variant overlay (`PINS_OVERLAY=<file>`, e.g. pins.hcp-demo.json): builds and runs a variant of a pinned image
 * without editing pins.json. It may only change `tag`, `ref`, `version` and `features` of `vti.vta`, `vti.vtc` and
 * `messaging.mediator` (plus top-level `note` / `why` strings, which are ignored); anything else is refused, so an
 * overlay never moves a digest, `images.available` or the registry. Unset = pins.json exactly as committed.
 */
export const PINS_OVERLAY_FIELDS = ["tag", "ref", "version", "features"] as const;
const OVERLAY_TARGETS = [["vti", "vta"], ["vti", "vtc"], ["messaging", "mediator"]] as const;
export function applyPinsOverlay(base: Pins, overlay: unknown, where = "PINS_OVERLAY"): Pins {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObj(overlay)) throw new Error(`${where}: not a JSON object`);
  const out: Pins = structuredClone(base);
  for (const [top, v] of Object.entries(overlay)) {
    if (top === "note" || top === "why") { if (typeof v !== "string") throw new Error(`${where}: ${top} must be a string`); continue; }
    const subs = OVERLAY_TARGETS.filter(([t]) => t === top).map(([, s]) => s as string);
    if (!subs.length) throw new Error(`${where}: "${top}" cannot be overlaid (only vti.vta, vti.vtc, messaging.mediator)`);
    if (!isObj(v)) throw new Error(`${where}: ${top} must be an object`);
    for (const [sub, fields] of Object.entries(v)) {
      if (!subs.includes(sub)) throw new Error(`${where}: "${top}.${sub}" cannot be overlaid (only vti.vta, vti.vtc, messaging.mediator)`);
      if (!isObj(fields)) throw new Error(`${where}: ${top}.${sub} must be an object`);
      const target = (out as unknown as Record<string, Record<string, Record<string, unknown>>>)[top][sub];
      for (const [k, val] of Object.entries(fields)) {
        if (!(PINS_OVERLAY_FIELDS as readonly string[]).includes(k)) throw new Error(`${where}: ${top}.${sub}.${k} cannot be overlaid (only ${PINS_OVERLAY_FIELDS.join(", ")})`);
        if (typeof val !== "string" || val === "") throw new Error(`${where}: ${top}.${sub}.${k} must be a non-empty string`);
        if (k === "ref" && !/^[0-9a-f]{40}$/.test(val)) throw new Error(`${where}: ${top}.${sub}.ref must be a full 40-character commit`);
        if (k === "version" && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(val)) throw new Error(`${where}: ${top}.${sub}.version must be usable in an image tag`);
        target[k] = val;
      }
    }
  }
  return out;
}
/** The overlay file named by PINS_OVERLAY (relative to the current directory), or undefined. */
export const pinsOverlayPath = (get: (k: string) => string | undefined = (k) => process.env[k]): string | undefined => get("PINS_OVERLAY") || undefined;
const committedPins = (): Pins => JSON.parse(readFileSync(new URL("../pins.json", import.meta.url), "utf8"));
export const pins = (): Pins => {
  const o = pinsOverlayPath();
  return o ? applyPinsOverlay(committedPins(), JSON.parse(readFileSync(o, "utf8")), `PINS_OVERLAY=${o}`) : committedPins();
};
/** The image name the Farm portal's selector lists for the pinned VTA: `<version>-<short ref>`. */
export const farmImageTag = (p: Pins = pins()) => `${p.vti.vta.version}-${p.vti.vta.ref.slice(0, 8)}`;
