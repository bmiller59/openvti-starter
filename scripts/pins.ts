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
  /** The opt-in OIDC provider image (vti.oidcProvider). Absent or null digest = not published. */
  oidcProvider?: { digest: string | null };
  /** The DID hosting server image (messaging.didHost), for a phone's sign-in. Absent or null digest = not published. */
  didHost?: { digest: string | null };
}
export interface OidcProviderPin { image: string; binary: string; ref: string; version: string; note: string }
export interface Pins {
  updated: string;
  vti: { repo: string; vta: ImagePin; vtc: ImagePin; oidcProvider?: OidcProviderPin; pinnedOn: string; why: string; note: string };
  messaging: {
    mediator: MediatorPin;
    /** affinidi/affinidi-webvh-service `did-hosting-daemon` (`npm run start:oidc-phone`). */
    didHost?: MediatorPin;
    redis: { image: string; tag: string };
    cloudflared: { validated: string; note: string };
    why: string;
    note: string;
  };
  images: ImagesPin;
  farm: { assumed: Record<string, string>; note: string; portal: Record<string, string> };
  npm: Record<string, string>;
}
export const pins = (): Pins => JSON.parse(readFileSync(new URL("../pins.json", import.meta.url), "utf8"));
/** The image name the Farm portal's selector lists for the pinned VTA: `<version>-<short ref>`. */
export const farmImageTag = (p: Pins = pins()) => `${p.vti.vta.version}-${p.vti.vta.ref.slice(0, 8)}`;
