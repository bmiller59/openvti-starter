// `npm test` runs the HCP school sites' tests only when the developer kit is installed for them (examples/hcp-schools
// depends on it by a local path: docs/two-use-cases.md). Without it this prints why and exits 0, so a fresh clone's
// `npm test` stays green; `npm run demo:check` reports the same case as "not run".
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
if (!existsSync("examples/hcp-schools/node_modules/@vta-developer-kit/hcp")) {
  console.log("hcp-schools tests skipped: the developer kit is not installed (docs/two-use-cases.md, 'HCP').");
  process.exit(0);
}
process.exit(spawnSync("node", ["--test", "examples/hcp-schools/hcp-site/*.test.mjs"], { stdio: "inherit" }).status ?? 1);
