import { join } from "node:path";

export const KIT_REPO = "https://github.com/bmiller59/vta-developer-kit";

/** The commands still needed for the HCP school sites, given what is already on disk. */
export function kitSteps(kit: string, sites: string, exists: (path: string) => boolean): string[][] {
  const steps: string[][] = [];
  if (!exists(kit)) steps.push(["git", "clone", KIT_REPO, kit]);
  if (!exists(join(kit, "packages/hcp/dist/src/index.js"))) steps.push(["npm", "--prefix", kit, "install"], ["npm", "--prefix", kit, "run", "build"]);
  // Both links: a checkout installed before the sites used the kit's match number has only the first.
  if (!["hcp", "interface"].every((p) => exists(join(sites, "node_modules/@vta-developer-kit", p)))) steps.push(["npm", "--prefix", sites, "install"]);
  return steps;
}
