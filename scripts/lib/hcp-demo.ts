// The HCP demo variant (docs/HCP-DEMO.md): the pure parts of `npm run hcp:demo`. Settings for `up`, the env file it writes
// for the agent client and the runbook, the seed, the Management Client edit, and the ACL reads `link` needs.
// Nothing here touches Docker, the network or the disk; scripts/hcp-demo.ts does.
import type { Pins } from "../pins.js";

/** Written by `hcp:demo -- up` at the starter root, read by the agent client CLI and the runbook. Gitignored. */
export const HCP_DEMO_ENV_FILE = ".hcp-demo.env";
/** The pins overlay naming the demo's images (VTA and VTC at a VTI ref, the VTA + `hcp`; the mediator); `PINS_OVERLAY=pins.hcp-demo.json npm run images:build vta` builds the VTA. */
export const HCP_DEMO_OVERLAY = "pins.hcp-demo.json";
/** HCP 4.5's registered slug, the one Keyring's "add a memory" writes; a grant must name it to read those entries. */
export const DEMO_CATEGORY = "general_preferences";
/** The person's context before the demo starts (`hcp:demo -- seed`). Step 6 of the script adds "I'm vegetarian" live. */
export const DEFAULT_SEED: readonly SeedEntry[] = [{ text: "Prefers a window seat", categories: [DEMO_CATEGORY] }];
/** Shown on the consent checklist as the agent's operator. Override with HCP_CLIENT_OPERATOR_ID / _NAME. */
export const DEFAULT_OPERATOR = { id: "urn:openvti-starter:hcp-demo:agent-operator", name: "OpenVTI starter demo agent operator" } as const;

export interface SeedEntry { text: string; categories: string[] }

/** The demo VTA's image, as images:build tags it under the overlay: `<image>:<version>-<ref8>` (vta:hcp-3a1abb27). */
export const demoVtaImage = (p: Pins): string => `${p.vti.vta.image}:${p.vti.vta.version}-${p.vti.vta.ref.slice(0, 8)}`;
/** The demo VTC's image under the overlay, `<image>:<version>-<ref8>` (vtc:main-3a1abb27); only WITH_VTC=1 runs it. */
export const demoVtcImage = (p: Pins): string => `${p.vti.vtc.image}:${p.vti.vtc.version}-${p.vti.vtc.ref.slice(0, 8)}`;

/** A mediator's local tag `<image>:<version>-<ref8>` (what images:build and images:pull tag): under the demo overlay mediator:0.58.0-2142e562. */
export const pinnedMediatorTag = (p: Pins): string =>
  `${p.messaging.mediator.image}:${p.messaging.mediator.version}-${p.messaging.mediator.ref.slice(0, 8)}`;

export interface DemoUpPlan {
  /** Environment for `npm run up -- --tunnel` (MODE, WITH_VTC, VTA_IMAGE and the [hcp] settings the entrypoint reads). */
  env: Record<string, string>;
  /** What the operator should see before the stack starts. */
  notes: string[];
}

/**
 * Settings for `hcp:demo -- up`. Each can be overridden in the shell or .env; the defaults are the demo's:
 * MODE=tunnel, no VTC, the overlay's VTA image, the kit admin as the Management Client (the stand-in; `link` moves it to
 * Keyring), and a configured Client Operator. HCP_CLIENT_OPERATOR_NAME=none leaves the operator unset on purpose.
 */
export function demoUpPlan(overlayPins: Pins, get: (k: string) => string | undefined): DemoUpPlan {
  const notes: string[] = [];
  const vtaImage = get("VTA_IMAGE") || demoVtaImage(overlayPins);
  if (get("VTA_IMAGE")) notes.push(`VTA_IMAGE=${vtaImage} (from your environment, not ${HCP_DEMO_OVERLAY})`);
  const mc = get("HCP_MANAGEMENT_CLIENT") || "kit";
  const opName = get("HCP_CLIENT_OPERATOR_NAME");
  const opId = get("HCP_CLIENT_OPERATOR_ID");
  const operator = opName === "none" ? { id: "", name: "" } : { id: opId || DEFAULT_OPERATOR.id, name: opName || DEFAULT_OPERATOR.name };
  if (opName === "none") notes.push("HCP_CLIENT_OPERATOR_NAME=none: the checklist will say \"Client Operator not configured\"");
  const withVtc = get("WITH_VTC") === "1";
  if (withVtc) notes.push("WITH_VTC=1: the community (VTC) starts too; the demo does not need it");
  return {
    env: {
      MODE: "tunnel",
      WITH_VTC: withVtc ? "1" : "0",
      VTA_IMAGE: vtaImage,
      HCP_MANAGEMENT_CLIENT: mc,
      HCP_CLIENT_OPERATOR_ID: operator.id,
      HCP_CLIENT_OPERATOR_NAME: operator.name,
    },
    notes,
  };
}

/** Refuse an image that cannot run the demo, from its labels (images:build sets them). Undefined = fine or unknown. */
export function demoImageProblem(image: string, labels: Record<string, string> | undefined, overlayPins: Pins): string | undefined {
  if (!labels) return `the image ${image} is not here. Build it: PINS_OVERLAY=${HCP_DEMO_OVERLAY} npm run images:build vta (docs/HCP-DEMO.md), or load it with docker load.`;
  const features = labels["org.buildathon.vta-features"];
  if (features === undefined || features === "") return undefined; // unlabelled (not built by images:build): nothing to check
  const have = features.split(",");
  const missing = ["hcp", "tsp"].filter((f) => !have.includes(f));
  if (missing.length) return `the image ${image} was built without ${missing.map((f) => `\`${f}\``).join(" and ")} (features: ${features}); the demo needs both. Build it: PINS_OVERLAY=${HCP_DEMO_OVERLAY} npm run images:build vta.`;
  return undefined;
}
/** A note (not a refusal) when the image's VTI ref is not the one the overlay names. */
export function demoImageRefNote(image: string, labels: Record<string, string> | undefined, overlayPins: Pins): string | undefined {
  const ref = labels?.["org.buildathon.vti-ref"] ?? labels?.["org.buildathon.pinned-ref"];
  if (!ref || ref === overlayPins.vti.vta.ref) return undefined;
  return `note: ${image} was built from VTI ${ref.slice(0, 8)}, not the demo's ${overlayPins.vti.vta.ref.slice(0, 8)} (${HCP_DEMO_OVERLAY}).`;
}

/** The variables the env file holds. The first five are the contract with the agent client CLI; keep their names. */
export const DEMO_ENV_KEYS = [
  "HCP_VTA_DID", "HCP_MEDIATOR_DID", "HCP_MEDIATOR_URL", "HCP_VTA_IMAGE", "HCP_MEDIATOR_IMAGE",
  "HCP_VTA_URL", "HCP_MANAGEMENT_CLIENT", "HCP_CLIENT_OPERATOR_NAME", "HCP_CATEGORY", "HCP_STARTED_AT",
] as const;
export type DemoEnv = Partial<Record<(typeof DEMO_ENV_KEYS)[number], string>> & {
  HCP_VTA_DID: string; HCP_MEDIATOR_DID: string; HCP_MEDIATOR_URL: string; HCP_VTA_IMAGE: string; HCP_MEDIATOR_IMAGE: string;
};

const SAFE = /^[A-Za-z0-9_@%+=:,./-]*$/;
/** Shell-sourceable and dotenv-readable: bare when safe, else single-quoted. A value with a quote or a newline is refused. */
function quote(k: string, v: string): string {
  if (/['\n\r]/.test(v)) throw new Error(`${k} cannot hold a single quote or a newline`);
  return SAFE.test(v) ? v : `'${v}'`;
}
export function renderDemoEnv(e: DemoEnv): string {
  for (const k of ["HCP_VTA_DID", "HCP_MEDIATOR_DID", "HCP_MEDIATOR_URL", "HCP_VTA_IMAGE", "HCP_MEDIATOR_IMAGE"] as const) {
    if (!e[k]) throw new Error(`${k} is empty`);
  }
  const lines = [
    "# HCP demo: this run's stack (npm run hcp:demo -- up). Rewritten every run; deleted by npm run hcp:demo -- down.",
    "# A quick-tunnel stack gets new hostnames and DIDs every run, so never reuse these values across runs.",
  ];
  for (const k of DEMO_ENV_KEYS) if (e[k] !== undefined) lines.push(`${k}=${quote(k, e[k]!)}`);
  return lines.join("\n") + "\n";
}
export function parseDemoEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"')))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
/** The env file's values, refusing a file that lacks the five contract variables. */
export function readDemoEnv(text: string): DemoEnv {
  const e = parseDemoEnv(text);
  const missing = ["HCP_VTA_DID", "HCP_MEDIATOR_DID", "HCP_MEDIATOR_URL", "HCP_VTA_IMAGE", "HCP_MEDIATOR_IMAGE"].filter((k) => !e[k]);
  if (missing.length) throw new Error(`${HCP_DEMO_ENV_FILE} lacks ${missing.join(", ")}: run npm run hcp:demo -- up`);
  return e as DemoEnv;
}

/** A seed file: a JSON array of {text, categories}. Categories default to the demo's. */
export function parseSeed(json: unknown): SeedEntry[] {
  if (!Array.isArray(json) || json.length === 0) throw new Error("a seed file is a non-empty JSON array of {\"text\": \"…\", \"categories\": [\"…\"]}");
  return json.map((x, i) => {
    if (typeof x !== "object" || x === null || typeof (x as SeedEntry).text !== "string" || !(x as SeedEntry).text.trim()) throw new Error(`seed entry ${i}: needs a non-empty "text"`);
    const cats = (x as SeedEntry).categories ?? [DEMO_CATEGORY];
    if (!Array.isArray(cats) || !cats.length || !cats.every((c) => typeof c === "string" && /^([a-z][a-z0-9_]*|[a-zA-Z][a-zA-Z0-9+.-]*:\S+)$/.test(c))) {
      throw new Error(`seed entry ${i}: "categories" must be HCP category slugs or absolute URIs`);
    }
    return { text: (x as SeedEntry).text, categories: cats };
  });
}

/** A DID safe to write into the VTA's TOML and a sed replacement (no quotes, spaces, `|` or `\`). */
export const isPlainDid = (s: string): boolean => /^did:[a-z0-9]+:[A-Za-z0-9._:%~-]+$/.test(s) && s.length <= 4096;

/**
 * Shell run inside the VTA container by `hcp:demo -- manage`: point `[hcp] management_client` at `did`. The config
 * must already hold the explicit [hcp] header that `hcp:demo -- up` writes on first boot. Prints the new line.
 */
export function manageScript(did: string, config = "/var/lib/vta/config.toml"): string {
  if (!isPlainDid(did)) throw new Error(`not a DID this can write: ${did}`);
  return [
    "set -eu",
    `C=${config}`,
    `grep -q '^\\[hcp\\]$' "$C" || { echo "no [hcp] section in $C: start the stack with npm run hcp:demo -- up" >&2; exit 3; }`,
    `if grep -q '^management_client = ' "$C"; then sed -i 's|^management_client = .*$|management_client = "${did}"|' "$C";`,
    `else awk '{ print } /^\\[hcp\\]$/ { print "management_client = \\"${did}\\"" }' "$C" > "$C.new" && cat "$C.new" > "$C" && rm -f "$C.new"; fi`,
    `grep '^management_client = ' "$C"`,
  ].join("\n");
}

/** acl/list/0.3 entries, as much of them as the demo reads. */
export interface AclEntryLite { subject: string; role?: string; act?: { scope?: string }; label?: string; expiresAt?: string }
/** Unrestricted admins (role admin, act all): the VTA's fallback Management Client is the only one of these. */
export const unrestrictedAdmins = (entries: readonly AclEntryLite[]): AclEntryLite[] =>
  entries.filter((e) => e.role === "admin" && e.act?.scope === "all");
/**
 * After Keyring links, the phone's admin DID: the one unrestricted admin that is not this kit's admin. Keyring links with
 * a temporary key and then rotates to a long-lived one, so this is read after the rotation settles, not at the grant.
 */
export function pickPhoneAdmin(entries: readonly AclEntryLite[], kitAdmin: string): { did: string } | { error: string } {
  const others = unrestrictedAdmins(entries).filter((e) => e.subject !== kitAdmin);
  if (others.length === 1) return { did: others[0].subject };
  if (!others.length) return { error: "no admin besides the kit's: link Keyring first (docs/HCP-DEMO.md, Link Keyring)" };
  return { error: `${others.length} admins besides the kit's (${others.map((e) => e.subject).join(", ")}): name the phone's DID: npm run hcp:demo -- manage <did>` };
}

/**
 * The argv Keyring's lab enrolment page passes to its `pnm` when the admin presses grant:
 * `--vta <slug> acl create --did <did> --role admin --expires <n>h --label <label>`. `hcp:demo -- grant` takes the same
 * argv, so the page can grant on this kit's VTA (PNM_BIN=scripts/hcp-demo-pnm).
 */
export function parsePnmGrant(argv: readonly string[]): { did: string; expiresInMs: number; label: string } | { error: string } {
  const a = [...argv];
  const opt = (name: string): string | undefined => { const i = a.indexOf(name); if (i < 0) return undefined; const v = a[i + 1]; a.splice(i, 2); return v; };
  opt("--vta");
  const did = opt("--did");
  const role = opt("--role") ?? "admin";
  const expires = opt("--expires") ?? "1h";
  const label = opt("--label") ?? "keyring-phone";
  if (a.join(" ") !== "acl create") return { error: `expected \`acl create --did <did> …\`, got: ${argv.join(" ")}` };
  if (!did || !isPlainDid(did)) return { error: `--did needs a DID (got ${did ?? "nothing"})` };
  if (role !== "admin") return { error: `only --role admin is granted here (got ${role})` };
  const m = expires.match(/^(\d+)(m|h)$/);
  if (!m || Number(m[1]) < 1) return { error: `--expires must look like 30m or 1h (got ${expires})` };
  const expiresInMs = Number(m[1]) * (m[2] === "h" ? 3600_000 : 60_000);
  if (expiresInMs > 24 * 3600_000) return { error: "--expires is capped at 24h for the demo" };
  return { did, expiresInMs, label };
}
