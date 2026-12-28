// Who may sign in at the running OIDC provider. The provider re-reads the list when it changes (no restart).
//   npm run oidc:allow -- <did>     add an identifier (the one your wallet shows when it is refused)
//   npm run oidc:allow -- list      show the list
// The list lives in the provider's memory with the rest of its state: `oidc:down`, `down` or a restart empties it.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { die } from "./env.js";
import { composeEnvNow } from "./lib/compose.js";
import { allowEntry, allowedDid, listedDids } from "./lib/phone.js";
import { composeArgv } from "./lib/tunnel.js";

const arg = process.argv[2];
if (!arg) die("usage: npm run oidc:allow -- <did> | list");
const did = arg === "list" ? undefined : allowedDid(arg) ?? die("that is not a DID (did:webvh:..., did:key:...). Copy the whole identifier.");
const dc = (args: string[], input?: string) =>
  spawnSync("docker", composeArgv(process.cwd(), ["-f", "docker-compose.yml", "-f", "docker-compose.oidc.yml", "--profile", "oidc"], ["exec", "-T", "oidc-provider", ...args]), { encoding: "utf8", input, env: composeEnvNow() });

const cur = dc(["cat", "/var/lib/oidc/allow.toml"]);
if (cur.status !== 0) die(`could not read the allow list; is the provider running (npm run oidc:up)?\n${cur.stderr}`);
const have = listedDids(cur.stdout);
if (!did) console.log(have.length ? have.join("\n") : "nobody is on the allow list.");
else if (have.includes(did)) console.log("already on the allow list.");
else {
  const r = dc(["sh", "-c", "cat >> /var/lib/oidc/allow.toml"], `\n${allowEntry(did)}`);
  if (r.status !== 0) die(`could not write the allow list:\n${r.stderr}`);
  console.log(`added. ${have.length + 1} identifier(s) may sign in. Start the sign-in again.`);
}
