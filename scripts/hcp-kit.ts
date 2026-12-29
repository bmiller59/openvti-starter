// `npm run hcp:kit`: what the HCP school sites need from outside this repository, and only what is missing:
// the developer kit beside it (KIT_DIR, default ../vta-developer-kit) cloned and built, and the sites' dependencies.
// Run by `npm run start:hcp` and `start:hcp-phone` (docs/two-use-cases.md, section 3a).
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { die } from "./env.js";
import { kitSteps } from "./lib/kit.js";

const kit = resolve(process.env.KIT_DIR ?? "../vta-developer-kit");
const sites = resolve("examples/hcp-schools");
for (const s of kitSteps(kit, sites, existsSync)) {
  console.log(`$ ${s.join(" ")}`);
  if (spawnSync(s[0]!, s.slice(1), { stdio: "inherit" }).status !== 0) die(`\`${s.join(" ")}\` failed (npm 10 or newer is needed; docs/two-use-cases.md, section 3a).`);
}
if (!existsSync(join(kit, "lab/stack.sh"))) die(`${kit} has no lab/stack.sh: is it the developer kit?`);
