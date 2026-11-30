// Drift alarm for VTI's HCP demo golden transcript (A9): fetch vta-service/tests/it/hcp_demo.transcript.golden.txt at VTI
// main and compare its sha256 with the vendored copy's packages/hcp-agent-client/test/vectors/vta-a9/SOURCE.json.
//   npm run vti:golden-drift
// Exit 0: same. Exit 1: drift (prints main's head commit, the newest commit that touched the file, and a unified diff of
// vendored versus main). Exit 2: the file could not be fetched (network, rate limit, outage): never a pass. Exit 3: the
// vendored file does not match its own SOURCE.json.
// No auth is needed (public repository). GITHUB_TOKEN, when set (Actions), is sent to the GitHub API for the commit details.
// In Actions the report also goes to $GITHUB_STEP_SUMMARY. Run daily by .github/workflows/vti-golden-drift.yml.
import "./lib/cli.js";
import { appendFileSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checkDrift, EXIT, report, summary, VENDORED_DIR, type Source } from "./lib/vti-golden-drift.js";

const source = JSON.parse(readFileSync(join(VENDORED_DIR, "SOURCE.json"), "utf8")) as Source;
const vendored = readFileSync(join(VENDORED_DIR, basename(source.path)), "utf8");
const r = await checkDrift({ source, vendored, fetch, token: process.env.GITHUB_TOKEN || undefined });

const text = report(r, source);
(r.kind === "same" ? console.log : console.error)(text);
if (process.env.GITHUB_ACTIONS === "true" && r.kind !== "same") {
  const title = r.kind === "drift" ? "VTI HCP demo golden changed on main" : r.kind === "network" ? "VTI golden drift check could not run" : "Vendored VTI golden inconsistent";
  console.log(`::error title=${title}::${text.split("\n")[0]}`);
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(r, source));
process.exit(EXIT[r.kind]);
