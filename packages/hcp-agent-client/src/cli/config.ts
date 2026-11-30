// The demo CLI's configuration: flags, then the process environment, then `.hcp-demo.env` at the starter root (the
// demo environment writes that file; see the D3 demo variant). The same variable names work in all three places.

import { join } from "node:path";

/** The variables the demo environment file carries, and the flag that overrides each. */
export const CONFIG_VARS = {
  HCP_VTA_DID: "--vta-did",
  HCP_MEDIATOR_DID: "--mediator-did",
  HCP_MEDIATOR_URL: "--mediator-url",
  HCP_PURPOSE: "--purpose",
  HCP_CATEGORY: "--category",
  HCP_AGENT_SEED_FILE: "--seed-file",
} as const;
export type ConfigVar = keyof typeof CONFIG_VARS;

export const DEFAULT_ENV_FILE = ".hcp-demo.env";
/** Under `.vta/`, which the starter already keeps out of git (per-user generated state). */
export const DEFAULT_SEED_FILE = join(".vta", "hcp-agent.seed");
/** The DTG registry's draft purpose the demo asks for (hcp-demo-plan "Purposes"). */
export const DEFAULT_PURPOSE = "https://registry.trustoverip.org/dtg/purpose/task-execution/1";
/** HCP's registered slug; Keyring's "add a memory" writes it, and a grant must name it to see those entries. */
export const DEFAULT_CATEGORY = "general_preferences";

export type Source = "flag" | "env" | "file" | "default";

export interface DemoConfig {
  vtaDid: string;
  mediatorDid: string;
  /** The mediator's endpoint, shown in the header and checked against its DID document; the DID decides the route. */
  mediatorUrl?: string;
  purpose: string;
  /** Shown to the person on the approve screen, and printed with each answer. */
  purposeDescription: string;
  category: string;
  seedFile: string;
  envFile: string;
  qr: "blocks" | "ascii" | "off";
  invertQr: boolean;
  /** Questions asked right after the grant, before any typed on stdin. */
  ask: string[];
  maxHoldSeconds: number;
  /** Where each value came from (for the header). */
  sources: Partial<Record<ConfigVar, Source>>;
}

export class ConfigError extends Error {}

export const USAGE = `Usage: npm run hcp:agent -- [options]

The HCP demo agent: shows the pairing QR and number, waits while the person
decides, then answers questions from the person's context, one per line on
stdin ("quit" to stop). A revocation notice is printed when it arrives.

Configuration (flag, else environment variable, else ${DEFAULT_ENV_FILE}):
  --vta-did <did>        HCP_VTA_DID        the person's VTA
  --mediator-did <did>   HCP_MEDIATOR_DID   the mediator the agent logs in to
  --mediator-url <url>   HCP_MEDIATOR_URL   the mediator's endpoint (shown, checked)
  --purpose <iri>        HCP_PURPOSE        default ${DEFAULT_PURPOSE}
  --category <slug>      HCP_CATEGORY       default ${DEFAULT_CATEGORY}
  --seed-file <path>     HCP_AGENT_SEED_FILE  default ${DEFAULT_SEED_FILE} (created on first run)
Other options:
  --env-file <path>      default ./${DEFAULT_ENV_FILE}
  --ask <question>       ask this first (repeatable)
  --purpose-description <text>   default "Answer your questions from what you've told Keyring"
  --qr blocks|ascii|off  default blocks; --invert-qr for a dark-on-light terminal
  --max-hold <seconds>   stop waiting for the person after this long (default 600)
  --help`;

/** `KEY=value` lines; `#` comments, blank lines, an optional `export `, and single or double quotes. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!;
    const q = value[0];
    if ((q === '"' || q === "'") && value.length >= 2 && value.endsWith(q)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    out[m[1]!] = value;
  }
  return out;
}

export interface ParsedArgs {
  help: boolean;
  values: Map<string, string>;
  ask: string[];
  invertQr: boolean;
}

const VALUE_FLAGS = new Set([...Object.values(CONFIG_VARS), "--env-file", "--ask", "--qr", "--max-hold", "--purpose-description"]);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { help: false, values: new Map(), ask: [], invertQr: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--invert-qr") parsed.invertQr = true;
    else {
      const eq = arg.indexOf("=");
      const name = eq > 0 ? arg.slice(0, eq) : arg;
      if (!VALUE_FLAGS.has(name)) throw new ConfigError(`unknown option ${arg}`);
      const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined) throw new ConfigError(`${name} needs a value`);
      if (name === "--ask") parsed.ask.push(value);
      else parsed.values.set(name, value);
    }
  }
  return parsed;
}

export interface ResolveInput {
  argv: readonly string[];
  env: Record<string, string | undefined>;
  /** The starter root: where `.hcp-demo.env` and the seed file are looked for. */
  root: string;
  /** Reads a file, or `undefined` when it does not exist. */
  readFile(path: string): string | undefined;
}

/** The configuration, or a {@link ConfigError} naming everything missing or wrong. `undefined` means `--help`. */
export function resolveConfig(input: ResolveInput): DemoConfig | undefined {
  const args = parseArgs(input.argv);
  if (args.help) return undefined;
  const envFile = absolute(input.root, args.values.get("--env-file") ?? DEFAULT_ENV_FILE);
  const fileText = input.readFile(envFile);
  if (fileText === undefined && args.values.has("--env-file")) throw new ConfigError(`no such env file: ${envFile}`);
  const file = fileText === undefined ? {} : parseEnvFile(fileText);
  const sources: DemoConfig["sources"] = {};
  const pick = (name: ConfigVar): string | undefined => {
    const fromFlag = args.values.get(CONFIG_VARS[name]);
    if (fromFlag !== undefined && fromFlag !== "") return (sources[name] = "flag"), fromFlag;
    const fromEnv = input.env[name];
    if (fromEnv !== undefined && fromEnv !== "") return (sources[name] = "env"), fromEnv;
    const fromFile = file[name];
    if (fromFile !== undefined && fromFile !== "") return (sources[name] = "file"), fromFile;
    return undefined;
  };
  const problems: string[] = [];
  const vtaDid = pick("HCP_VTA_DID");
  const mediatorDid = pick("HCP_MEDIATOR_DID");
  const mediatorUrl = pick("HCP_MEDIATOR_URL");
  if (vtaDid === undefined) problems.push(`HCP_VTA_DID is not set (flag --vta-did, the environment, or ${envFile})`);
  else if (!/^did:[a-z0-9]+:\S+$/.test(vtaDid)) problems.push(`HCP_VTA_DID is not a DID: ${vtaDid}`);
  if (mediatorDid === undefined) problems.push(`HCP_MEDIATOR_DID is not set (flag --mediator-did, the environment, or ${envFile})`);
  else if (!/^did:[a-z0-9]+:\S+$/.test(mediatorDid)) problems.push(`HCP_MEDIATOR_DID is not a DID: ${mediatorDid}`);
  if (mediatorUrl !== undefined && !/^(https|wss|http|ws):\/\/\S+$/.test(mediatorUrl)) problems.push(`HCP_MEDIATOR_URL is not a URL: ${mediatorUrl}`);
  const qr = args.values.get("--qr") ?? "blocks";
  if (qr !== "blocks" && qr !== "ascii" && qr !== "off") problems.push(`--qr must be blocks, ascii or off, not ${qr}`);
  const maxHold = Number(args.values.get("--max-hold") ?? "600");
  if (!Number.isInteger(maxHold) || maxHold <= 0) problems.push(`--max-hold must be a positive whole number of seconds`);
  if (problems.length > 0) throw new ConfigError(problems.join("\n"));
  const seed = pick("HCP_AGENT_SEED_FILE");
  const purpose = pick("HCP_PURPOSE");
  const category = pick("HCP_CATEGORY");
  const config: DemoConfig = {
    vtaDid: vtaDid!,
    mediatorDid: mediatorDid!,
    purpose: purpose ?? ((sources.HCP_PURPOSE = "default"), DEFAULT_PURPOSE),
    purposeDescription: args.values.get("--purpose-description") ?? "Answer your questions from what you've told Keyring",
    category: category ?? ((sources.HCP_CATEGORY = "default"), DEFAULT_CATEGORY),
    seedFile: absolute(input.root, seed ?? ((sources.HCP_AGENT_SEED_FILE = "default"), DEFAULT_SEED_FILE)),
    envFile,
    qr: qr as DemoConfig["qr"],
    invertQr: args.invertQr,
    ask: args.ask,
    maxHoldSeconds: maxHold,
    sources,
  };
  if (mediatorUrl !== undefined) config.mediatorUrl = mediatorUrl;
  return config;
}

function absolute(root: string, path: string): string {
  return path.startsWith("/") ? path : join(root, path);
}
