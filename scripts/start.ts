// One command per kind of work (scripts/lib/usecases.ts): `npm run start:<name>`, `npm run stop:<name>`.
// Stop keeps local data; `npm run reset` wipes it.
import "./lib/cli.js";
import { spawnSync } from "node:child_process";
import { die } from "./env.js";
import { npmArgs, usage, useCase } from "./lib/usecases.js";

const [name, verb] = process.argv.slice(2);
const u = useCase(name);
if (!u || (verb && verb !== "down")) die(`usage: npm run start:<name> | stop:<name>\n${usage()}`);
let failed = 0;
for (const step of verb === "down" ? u.down : u.up) {
  const r = spawnSync("npm", npmArgs(step), { stdio: "inherit", env: { ...process.env, ...step.env } });
  if (r.status !== 0) {
    failed = r.status ?? 1;
    if (verb !== "down") break; // a stop goes on: each later step may still have something to remove
  }
}
if (!failed && verb !== "down" && u.next) console.log(`\n${u.next}\nStop: npm run stop:${u.name}`);
process.exit(failed);
