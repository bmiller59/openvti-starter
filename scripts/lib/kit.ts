import { join } from "node:path";

export const KIT_REPO = "https://github.com/OpenVTC/vta-developer-kit";
/** The kit release this starter runs: the tag cloned when there is no checkout, and the files downloaded. */
export const KIT_RELEASE = "0.1.0";
export const KIT_TAG = `kit-v${KIT_RELEASE}`;
export const kitClone = (kit: string): string[] => ["git", "clone", "--branch", KIT_TAG, KIT_REPO, kit];

/** The commands still needed for the HCP school sites, given what is already on disk. */
export function kitSteps(kit: string, sites: string, exists: (path: string) => boolean): string[][] {
  const steps: string[][] = [];
  if (!exists(kit)) steps.push(kitClone(kit));
  if (!exists(join(kit, "packages/hcp/dist/src/index.js"))) steps.push(["npm", "--prefix", kit, "install"], ["npm", "--prefix", kit, "run", "build"]);
  // Both links: a checkout installed before the sites used the kit's match number has only the first.
  if (!["hcp", "interface"].every((p) => exists(join(sites, "node_modules/@vta-developer-kit", p)))) steps.push(["npm", "--prefix", sites, "install"]);
  return steps;
}
