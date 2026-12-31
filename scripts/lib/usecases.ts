// "What do you want to build?": one start command and one stop command per kind of work, each starting only what it needs.
// The table in README.md is checked against this list (scripts/test/start.test.ts).
export interface Step { script: string; args?: string[]; env?: Record<string, string> }
export interface UseCase {
  name: string;
  what: string;
  starts: string;
  tunnels: boolean;
  up: Step[];
  down: Step[];
  /** Printed after a successful start. */
  next: string;
}

/** Order matters: the local, no-phone paths come first. */
export const USE_CASES: readonly UseCase[] = [
  {
    name: "hcp", what: "HCP consent with a stand-in phone", starts: "lab VTA, mediator, redis, TLS front, two school sites", tunnels: false,
    up: [{ script: "images:pull", args: ["vta"] }, { script: "images:pull", args: ["mediator"] }, { script: "hcp:kit" }, { script: "demo:hcp" }], down: [{ script: "demo:hcp", args: ["down"] }],
    next: "",
  },
  {
    name: "oidc", what: "Sign in with your VTA (OIDC), scripted wallet", starts: "VTA, OIDC provider", tunnels: false,
    up: [{ script: "up", args: ["--local", "--no-vtc"] }, { script: "oidc:up", env: { WITH_VTC: "0" } }],
    down: [{ script: "oidc:down" }, { script: "down", env: { WITH_VTC: "0" } }],
    next: "Try it: npm run demo:check (headless) or npm run demo:browser (a real browser; this terminal plays the phone).\nDeveloper kit examples (docs/developer-kit.md): npm run kit:oidc -- python   (or typescript)",
  },
  {
    name: "vta", what: "Plain VTA work", starts: "VTA", tunnels: false,
    up: [{ script: "up", args: ["--local", "--no-vtc"] }], down: [{ script: "down" }],
    next: "Try it: npm run hello",
  },
  {
    name: "vtc", what: "VTA and community (VTC) work", starts: "VTA, VTC", tunnels: false,
    up: [{ script: "up", args: ["--local", "--vtc"] }], down: [{ script: "down" }],
    next: "Try it: npm run hello && npm run vtc:hello",
  },
  {
    name: "oidc-phone", what: "Sign in with your VTA from a real phone", starts: "VTA, mediator, DID host, OIDC provider, demo page", tunnels: true,
    up: [{ script: "phone:oidc" }], down: [{ script: "down" }],
    next: "",
  },
  {
    name: "hcp-phone", what: "HCP consent with a real phone", starts: "VTA, mediator (then the school sites, by hand)", tunnels: true,
    up: [{ script: "up", args: ["--tunnel", "--no-vtc"] }, { script: "hcp:kit" }], down: [{ script: "down" }],
    next: "Next, link the phone and start the school sites: docs/hcp-step-5-run-book.md, from setup step 2: npm run agent-connect:link -- <the owner code Keyring shows> (the sites: examples/hcp-schools/schools-start.sh, and schools-stop.sh).",
  },
];

export const useCase = (name: string | undefined): UseCase | undefined => USE_CASES.find((u) => u.name === name);
export const usage = (): string => USE_CASES.map((u) => `  npm run start:${u.name.padEnd(11)} ${u.what}: ${u.starts}${u.tunnels ? " (public tunnels)" : ""}`).join("\n");
/** `npm run` arguments for one step. */
export const npmArgs = (s: Step): string[] => ["run", "--silent", s.script, ...(s.args?.length ? ["--", ...s.args] : [])];
