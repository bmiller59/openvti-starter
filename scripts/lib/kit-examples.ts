// The parts of `npm run kit:oidc` and `npm run kit:hcp` that need no stack, so they can be tested. The examples themselves
// are the developer kit's (KIT_DIR, default ../vta-developer-kit); nothing here is a copy of them.
import { KIT_RELEASE, KIT_REPO, KIT_TAG } from "./kit.js";

export type Lang = "python" | "typescript";
export const HCP_STEPS = ["connect", "confirm", "show", "down"] as const;
export type HcpStep = (typeof HCP_STEPS)[number];
/** The Docker network of the HCP lab (`npm run start:hcp`): the lab's names resolve only there. */
export const LAB_NETWORK = "hcplab_lab";
/** The compose project of an example's containers: this checkout's name plus a suffix, so it never touches another. */
export const sideProject = (stack: string, kind: "oidc" | "hcp"): string => `${stack}-kit-${kind}`;
/** Where the lab's made-up profile is filed (scripts/demo-hcp-phone.ts). */
export const LAB_CATEGORY = "general_preferences";

export const parseLang = (v: string | undefined): Lang | undefined => (v === "python" || v === "typescript" ? v : undefined);

export const parseHcpStep = (v: string | undefined): HcpStep | undefined =>
  v === undefined ? "connect" : (HCP_STEPS as readonly string[]).includes(v) ? (v as HcpStep) : undefined;

/** Your copy of an example: git-ignored, never overwritten, so you can edit it and run it again. */
export const appDir = (kind: "oidc" | "hcp", lang: Lang): string => `kit-apps/${kind}-${lang}`;

/** The VTA's DID from the DID log the lab saved (one JSON entry per line). */
export function didFromLog(log: string): string | undefined {
  return /"id"\s*:\s*"(did:webvh:[^"#]+)"/.exec(log)?.[1];
}

/** `<package>@<version>` as the kit's TypeScript README installs it, so the version is read from the kit and not copied here. */
export function pinnedSpec(readme: string, pkg: string): string | undefined {
  const esc = pkg.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(`${esc}@\\d+\\.\\d+\\.\\d+`).exec(readme)?.[0];
}

/** `uname -m` for Node's `process.arch`, as the wheel names have it. */
export const wheelArch = (arch: string): string | undefined => ({ x64: "x86_64", arm64: "aarch64" })[arch];

export const wheelFor = (files: string[], arch: string): string | undefined =>
  files.filter((f) => f.startsWith("vta_kit_connect-") && f.endsWith(`_${wheelArch(arch)}.whl`)).sort().at(-1);

/** Where a file of the kit release is downloaded from (no sign-in). */
export const releaseUrl = (file: string): string => `${KIT_REPO}/releases/download/${KIT_TAG}/${file}`;
export const releaseWheel = (arch: string): string | undefined => {
  const a = wheelArch(arch);
  return a && `vta_kit_connect-${KIT_RELEASE}-py3-none-manylinux_2_28_${a}.whl`;
};
/** The release's tarball of a kit package (`interface`, `hcp`). */
export const releaseTarball = (name: string): string => releaseUrl(`vta-developer-kit-${name}-${KIT_RELEASE}.tgz`);
/** The SHA-256 the release's `SHA256SUMS` gives for a file. */
export const sha256For = (sums: string, file: string): string | undefined =>
  sums.split("\n").map((l) => l.trim().split(/\s+/)).find(([, name]) => name === file)?.[0];

/** What this starter adds to the kit's `compose.yaml` and `lab.yaml`: the secret file and your copy of the example. */
export function pythonOverride(secretFile: string, example: string): string {
  return `# Written by \`npm run kit:hcp -- python\`; used with the developer kit's compose.yaml and lab.yaml.
services:
  app:
    volumes: [${JSON.stringify(`${example}:/app/example.py:ro`)}]
secrets:
  connect:
    file: ${JSON.stringify(secretFile)}
`;
}

/** The Caddy front for the sign-in examples: https for the provider, with a certificate authority of its own. */
export function caddyfile(issuerHost: string, providerPort: number): string {
  return `{\n\tlocal_certs\n\tskip_install_trust\n}\n${issuerHost} {\n\treverse_proxy vta:${providerPort}\n}\n`;
}

export interface SignInStack {
  lang: Lang;
  image: string;
  frontImage: string;
  /** The starter stack's Docker network, where the provider is `vta:<port>`. */
  network: string;
  issuerHost: string;
  appPort: number;
  appDir: string;
  workDir: string;
  /** Settings written into the file. */
  settings: Record<string, string>;
}

/**
 * The compose file (JSON, which compose reads) for a sign-in example and its TLS front. Secrets are named, not written:
 * compose takes their values from the environment of the command that runs it.
 */
export function signInCompose(o: SignInStack): string {
  const python = o.lang === "python";
  return JSON.stringify(
    {
      services: {
        front: {
          image: o.frontImage,
          volumes: [`${o.workDir}/Caddyfile:/etc/caddy/Caddyfile:ro`],
          networks: { default: { aliases: [o.issuerHost] } },
        },
        app: {
          image: o.image,
          init: true,
          working_dir: "/app",
          ports: [`127.0.0.1:${o.appPort}:8000`],
          volumes: [`${o.appDir}:/app:ro`, `${o.workDir}/ca:/ca:ro`],
          environment: {
            ...o.settings,
            OIDC_CLIENT_SECRET: null,
            ...(python
              ? { SESSION_SECRET: null, PYTHONDONTWRITEBYTECODE: "1", PYTHONUNBUFFERED: "1" }
              : { NODE_EXTRA_CA_CERTS: "/ca/root.crt" }),
          },
          // The lab's CA is for the app only: set for pip too, it would replace the public ones and the install would fail.
          command: python ? ["sh", "-c", "pip install -q --root-user-action=ignore -r requirements.txt && REQUESTS_CA_BUNDLE=/ca/root.crt exec python app.py"] : ["node", "oidc.mjs"],
        },
      },
      networks: { default: { name: o.network, external: true } },
    },
    null,
    1,
  );
}
