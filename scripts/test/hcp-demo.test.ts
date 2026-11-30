// The HCP demo variant (npm run hcp:demo, docs/HCP-DEMO.md): the pins overlay, the up settings, the env file contract
// with the agent client, the seed, the Management Client edit and the VTA entrypoint's [hcp] block (run in a throwaway
// shell, no Docker).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_OPERATOR, DEFAULT_SEED, DEMO_CATEGORY, HCP_DEMO_ENV_FILE, demoImageProblem, demoImageRefNote, demoUpPlan, demoVtaImage, demoVtcImage,
  manageScript, parseDemoEnv, parsePnmGrant, parseSeed, pickPhoneAdmin, pinnedMediatorTag, readDemoEnv, renderDemoEnv,
} from "../lib/hcp-demo.js";
import { applyPinsOverlay, type Pins } from "../pins.js";

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
const committed = (): Pins => JSON.parse(read("pins.json"));
const demoPins = () => applyPinsOverlay(committed(), JSON.parse(read("pins.hcp-demo.json")));
const KIT = "did:key:z6MkfakeKitAdmin";
const PHONE = "did:peer:2.Vz6MkfakePhone.Ez6LSfakePhone";

test("pins.hcp-demo.json: VTA + VTC at VTI main 3a1abb27 (VTA + hcp), mediator 0.58.0, nothing else", () => {
  const base = committed();
  const p = demoPins();
  const VTI = "3a1abb27d4e9ef4f938a356501f67523b5b6f533";
  assert.equal(p.vti.vta.ref, VTI);
  assert.equal(p.vti.vtc.ref, VTI, "the VTC is built from the same VTI commit");
  assert.ok(p.vti.vta.features!.split(",").includes("hcp") && p.vti.vta.features!.split(",").includes("tsp"));
  assert.equal(demoVtaImage(p), "vta:hcp-3a1abb27");
  assert.equal(demoVtcImage(p), "vtc:main-3a1abb27");
  assert.equal(p.messaging.mediator.ref, "2142e5623c816dcd551351365b69a2af23e7e553", "affinidi-messaging-mediator v0.58.0");
  assert.equal(pinnedMediatorTag(p), "mediator:0.58.0-2142e562");
  // Every other pin, digest and switch is the committed one.
  assert.equal(p.vti.vtc.features, base.vti.vtc.features);
  assert.equal(p.messaging.mediator.features, base.messaging.mediator.features);
  assert.deepEqual({ ...p.messaging, mediator: base.messaging.mediator }, base.messaging);
  assert.deepEqual(p.images, base.images);
  assert.equal(p.vti.vta.image, base.vti.vta.image);
  assert.equal(p.vti.repo, base.vti.repo);
  // and the committed pins are untouched by applying it
  assert.deepEqual(committed(), base);
});

test("a pins overlay may change only tag/ref/version/features of the three images", () => {
  const base = committed();
  const ok = applyPinsOverlay(base, { messaging: { mediator: { version: "0.99.0" } }, vti: { vtc: { tag: "x" } } });
  assert.equal(ok.messaging.mediator.version, "0.99.0");
  assert.equal(ok.vti.vtc.tag, "x");
  for (const [bad, why] of [
    [{ images: { available: true } }, /"images" cannot be overlaid/],
    [{ vti: { repo: "https://example.invalid" } }, /"vti.repo" cannot be overlaid/],
    [{ vti: { vta: { digest: "sha256:00" } } }, /vti\.vta\.digest cannot be overlaid/],
    [{ vti: { vta: { image: "evil" } } }, /vti\.vta\.image cannot be overlaid/],
    [{ vti: { vta: { ref: "684fc0b6" } } }, /full 40-character commit/],
    [{ vti: { vta: { version: "a b" } } }, /usable in an image tag/],
    [{ vti: { vta: { features: "" } } }, /non-empty string/],
    [[], /not a JSON object/],
  ] as const) assert.throws(() => applyPinsOverlay(base, bad), why, JSON.stringify(bad));
});

test("hcp:demo up: tunnel, no VTC, the overlay's image, the kit as Management Client and a configured operator", () => {
  const p = demoPins();
  const plan = demoUpPlan(p, () => undefined);
  assert.deepEqual(plan.env, {
    MODE: "tunnel", WITH_VTC: "0", VTA_IMAGE: "vta:hcp-3a1abb27", HCP_MANAGEMENT_CLIENT: "kit",
    HCP_CLIENT_OPERATOR_ID: DEFAULT_OPERATOR.id, HCP_CLIENT_OPERATOR_NAME: DEFAULT_OPERATOR.name,
  });
  assert.deepEqual(plan.notes, []);
  const env: Record<string, string> = { VTA_IMAGE: "vta:mine", HCP_MANAGEMENT_CLIENT: PHONE, HCP_CLIENT_OPERATOR_ID: "https://op.example", HCP_CLIENT_OPERATOR_NAME: "Op", WITH_VTC: "1" };
  const o = demoUpPlan(p, (k) => env[k]);
  assert.equal(o.env.VTA_IMAGE, "vta:mine");
  assert.equal(o.env.HCP_MANAGEMENT_CLIENT, PHONE);
  assert.equal(o.env.HCP_CLIENT_OPERATOR_NAME, "Op");
  assert.equal(o.env.WITH_VTC, "1");
  assert.equal(o.notes.length, 2);
  const none = demoUpPlan(p, (k) => (k === "HCP_CLIENT_OPERATOR_NAME" ? "none" : undefined));
  assert.equal(none.env.HCP_CLIENT_OPERATOR_ID, "");
  assert.equal(none.env.HCP_CLIENT_OPERATOR_NAME, "");
  assert.match(none.notes.join(), /not configured/);
});

test("hcp:demo up refuses an image without hcp or tsp, and notes a different VTI ref", () => {
  const p = demoPins();
  assert.match(demoImageProblem("vta:x", undefined, p)!, /not here.*PINS_OVERLAY=pins\.hcp-demo\.json npm run images:build vta/);
  assert.match(demoImageProblem("vta:x", { "org.buildathon.vta-features": "setup,rest,didcomm,tsp,webvh" }, p)!, /without `hcp`/);
  assert.match(demoImageProblem("vta:x", { "org.buildathon.vta-features": "setup,hcp" }, p)!, /without `tsp`/);
  assert.equal(demoImageProblem("vta:x", { "org.buildathon.vta-features": p.vti.vta.features! }, p), undefined);
  assert.equal(demoImageProblem("vta:x", {}, p), undefined, "an unlabelled image is not checked");
  assert.equal(demoImageRefNote("vta:x", { "org.buildathon.vti-ref": p.vti.vta.ref }, p), undefined);
  assert.match(demoImageRefNote("vta:x", { "org.buildathon.vti-ref": "8e483b261789d51b0aa565d7a346c361de48ad73" }, p)!, /8e483b26, not the demo's 3a1abb27/);
});

test(".hcp-demo.env: the five contract names, shell-sourceable, read back exactly", () => {
  const e = {
    HCP_VTA_DID: "did:webvh:Qmfake:vta-fake.trycloudflare.com",
    HCP_MEDIATOR_DID: "did:webvh:Qmfake2:med-fake.trycloudflare.com",
    HCP_MEDIATOR_URL: "https://med-fake.trycloudflare.com",
    HCP_VTA_IMAGE: "vta:hcp-3a1abb27",
    HCP_MEDIATOR_IMAGE: "mediator:0.58.0-2142e562",
    HCP_VTA_URL: "https://vta-fake.trycloudflare.com",
    HCP_MANAGEMENT_CLIENT: KIT,
    HCP_CLIENT_OPERATOR_NAME: DEFAULT_OPERATOR.name,
    HCP_CATEGORY: DEMO_CATEGORY,
  };
  const text = renderDemoEnv(e);
  for (const k of ["HCP_VTA_DID", "HCP_MEDIATOR_DID", "HCP_MEDIATOR_URL", "HCP_VTA_IMAGE", "HCP_MEDIATOR_IMAGE"]) assert.match(text, new RegExp(`^${k}=`, "m"));
  assert.match(text, /^HCP_CLIENT_OPERATOR_NAME='OpenVTI starter demo agent operator'$/m, "a value with spaces is quoted");
  assert.deepEqual(readDemoEnv(text), e);
  // A POSIX shell sources it to the same values.
  const dir = mkdtempSync(join(tmpdir(), "hcp-demo-env-"));
  try {
    writeFileSync(join(dir, HCP_DEMO_ENV_FILE), text);
    const r = spawnSync("sh", ["-c", `. ./${HCP_DEMO_ENV_FILE} && printf '%s|%s|%s' "$HCP_VTA_DID" "$HCP_MEDIATOR_URL" "$HCP_CLIENT_OPERATOR_NAME"`], { cwd: dir, encoding: "utf8" });
    assert.equal(r.stdout, `${e.HCP_VTA_DID}|${e.HCP_MEDIATOR_URL}|${e.HCP_CLIENT_OPERATOR_NAME}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => renderDemoEnv({ ...e, HCP_VTA_DID: "" }), /HCP_VTA_DID is empty/);
  assert.throws(() => renderDemoEnv({ ...e, HCP_CLIENT_OPERATOR_NAME: "it's" }), /single quote/);
  assert.throws(() => readDemoEnv("HCP_VTA_DID=did:x:y\n"), /lacks HCP_MEDIATOR_DID/);
  assert.deepEqual(parseDemoEnv("# c\nexport A=1\nB=\"two words\"\n\n"), { A: "1", B: "two words" });
  assert.match(read(".gitignore"), /^\.hcp-demo\.env$/m, "the env file is never committed");
});

test("seed: the default is one general_preferences entry; a seed file is checked", () => {
  assert.deepEqual(DEFAULT_SEED, [{ text: "Prefers a window seat", categories: ["general_preferences"] }]);
  assert.deepEqual(parseSeed([{ text: "a" }, { text: "b", categories: ["https://example.com/cat"] }]), [
    { text: "a", categories: ["general_preferences"] }, { text: "b", categories: ["https://example.com/cat"] },
  ]);
  assert.throws(() => parseSeed([]), /non-empty JSON array/);
  assert.throws(() => parseSeed([{ text: " " }]), /non-empty "text"/);
  assert.throws(() => parseSeed([{ text: "a", categories: ["Not A Slug"] }]), /slugs or absolute URIs/);
});

function runManage(config: string | undefined, did: string): { status: number | null; out: string; err: string; config?: string } {
  const dir = mkdtempSync(join(tmpdir(), "hcp-demo-manage-"));
  try {
    const c = join(dir, "config.toml");
    if (config !== undefined) writeFileSync(c, config);
    const r = spawnSync("sh", ["-c", manageScript(did, c)], { encoding: "utf8" });
    return { status: r.status, out: r.stdout, err: r.stderr, config: config === undefined ? undefined : readFileSync(c, "utf8") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test("manage: rewrites management_client in [hcp], adds it when absent, refuses without [hcp]", () => {
  const base = `[server]\nport = 8100\n\n[[hcp.purposes]]\ncode = "x"\ndescription = "y"\n\n[secrets]\nbackend = "plaintext"\n`;
  const withMc = `${base}\n[hcp]\nmanagement_client = "${KIT}"\n\n[hcp.client_operator]\nid = "i"\nname = "n"\n`;
  const a = runManage(withMc, PHONE);
  assert.equal(a.status, 0, a.err);
  assert.equal(a.out.trim(), `management_client = "${PHONE}"`);
  assert.equal(a.config, withMc.replace(KIT, PHONE));
  const b = runManage(`${base}\n[hcp]\n\n[hcp.client_operator]\nid = "i"\nname = "n"\n`, PHONE);
  assert.equal(b.status, 0, b.err);
  assert.match(b.config!, new RegExp(`^\\[hcp\\]\\nmanagement_client = "${PHONE.replace(/\./g, "\\.")}"\\n`, "m"));
  const c = runManage(base, PHONE);
  assert.equal(c.status, 3);
  assert.match(c.err, /no \[hcp\] section/);
  assert.equal(c.config, base);
  assert.throws(() => manageScript('did:key:z6Mk"; rm -rf /'), /not a DID/);
  assert.throws(() => manageScript("did:key:a|b"), /not a DID/);
});

test("Keyring's phone admin: the one unrestricted admin that is not the kit's", () => {
  const kit = { subject: KIT, role: "admin", act: { scope: "all" } };
  const app = { subject: "did:key:z6MkfakeApp", role: "application", act: { scope: "contexts" } };
  const phone = { subject: PHONE, role: "admin", act: { scope: "all" }, label: "keyring-phone" };
  const scoped = { subject: "did:key:z6MkfakeVtc", role: "admin", act: { scope: "contexts" } };
  assert.deepEqual(pickPhoneAdmin([kit, app, phone, scoped], KIT), { did: PHONE });
  assert.match((pickPhoneAdmin([kit, app], KIT) as { error: string }).error, /link Keyring first/);
  assert.match((pickPhoneAdmin([kit, phone, { ...phone, subject: "did:peer:2.Vz6Mkother" }], KIT) as { error: string }).error, /2 admins besides/);
});

test("grant takes the argv Keyring's enrolment page passes to pnm", () => {
  const page = ["--vta", "alice", "acl", "create", "--did", PHONE, "--role", "admin", "--expires", "1h", "--label", "keyring-phone"];
  assert.deepEqual(parsePnmGrant(page), { did: PHONE, expiresInMs: 3600_000, label: "keyring-phone" });
  assert.deepEqual(parsePnmGrant(["acl", "create", "--did", PHONE, "--expires", "30m"]), { did: PHONE, expiresInMs: 1800_000, label: "keyring-phone" });
  for (const [bad, why] of [
    [["acl", "delete", "--did", PHONE], /expected `acl create/],
    [["acl", "create"], /--did needs a DID/],
    [["acl", "create", "--did", PHONE, "--role", "application"], /only --role admin/],
    [["acl", "create", "--did", PHONE, "--expires", "forever"], /--expires must look like/],
    [["acl", "create", "--did", PHONE, "--expires", "48h"], /capped at 24h/],
  ] as const) assert.match((parsePnmGrant(bad) as { error: string }).error, why);
});

/** Run the entrypoint's hcp-config block in a throwaway shell; returns the [hcp] section it renders. */
function renderHcp(vars: Record<string, string>): { status: number | null; section: string; err: string } {
  const sh = read("vta-entrypoint.sh");
  const a = sh.indexOf("# BEGIN hcp-config");
  const b = sh.indexOf("# END hcp-config");
  assert.ok(a > 0 && b > a, "vta-entrypoint.sh has the hcp-config block");
  const dir = mkdtempSync(join(tmpdir(), "hcp-demo-entry-"));
  try {
    const section = join(dir, "hcp.toml");
    const r = spawnSync("sh", ["-eu", "-c", sh.slice(a, b)], { encoding: "utf8", env: { PATH: process.env.PATH, ADMIN_DID: KIT, HCP_SECTION: section, ...vars } });
    let out = "";
    try { out = readFileSync(section, "utf8"); } catch { /* not written */ }
    return { status: r.status, section: out, err: r.stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test("vta-entrypoint.sh renders [hcp] management_client and client_operator, or nothing", () => {
  assert.deepEqual(renderHcp({}), { status: 0, section: "", err: "" });
  const kit = renderHcp({ HCP_MANAGEMENT_CLIENT: "kit", HCP_CLIENT_OPERATOR_ID: DEFAULT_OPERATOR.id, HCP_CLIENT_OPERATOR_NAME: DEFAULT_OPERATOR.name });
  assert.equal(kit.status, 0, kit.err);
  assert.equal(kit.section, `\n[hcp]\nmanagement_client = "${KIT}"\n\n[hcp.client_operator]\nid = "${DEFAULT_OPERATOR.id}"\nname = "${DEFAULT_OPERATOR.name}"\n`);
  assert.equal(renderHcp({ HCP_MANAGEMENT_CLIENT: PHONE }).section, `\n[hcp]\nmanagement_client = "${PHONE}"\n`);
  assert.equal(renderHcp({ HCP_CLIENT_OPERATOR_ID: "i", HCP_CLIENT_OPERATOR_NAME: "n" }).section, `\n[hcp]\n\n[hcp.client_operator]\nid = "i"\nname = "n"\n`);
  for (const [vars, why] of [
    [{ HCP_CLIENT_OPERATOR_NAME: "n" }, /both HCP_CLIENT_OPERATOR_ID and HCP_CLIENT_OPERATOR_NAME/],
    [{ HCP_CLIENT_OPERATOR_ID: "i" }, /both HCP_CLIENT_OPERATOR_ID and HCP_CLIENT_OPERATOR_NAME/],
    [{ HCP_MANAGEMENT_CLIENT: 'did:key:a"b' }, /HCP_MANAGEMENT_CLIENT contains a quote/],
    [{ HCP_CLIENT_OPERATOR_ID: "i", HCP_CLIENT_OPERATOR_NAME: "a\\b" }, /HCP_CLIENT_OPERATOR_NAME contains a quote, a backslash/],
    [{ HCP_CLIENT_OPERATOR_ID: "i\nj", HCP_CLIENT_OPERATOR_NAME: "n" }, /HCP_CLIENT_OPERATOR_ID contains .* a newline/],
  ] as const) {
    const r = renderHcp(vars as Record<string, string>);
    assert.equal(r.status, 1, JSON.stringify(vars));
    assert.match(r.err, why);
    assert.equal(r.section, "", "nothing rendered on a refusal");
  }
  // The section is appended after setup only on first boot, and the variables reach the container.
  const sh = read("vta-entrypoint.sh");
  assert.ok(sh.indexOf("# END hcp-config") < sh.indexOf("vta setup --from /tmp/setup.toml"), "checked before setup, so a refusal leaves no half-made volume");
  assert.match(sh, /if \[ -s "\$HCP_SECTION" \]; then\n\s+cat "\$HCP_SECTION" >> "\$CONFIG"/);
  const compose = read("docker-compose.yml");
  for (const k of ["HCP_MANAGEMENT_CLIENT", "HCP_CLIENT_OPERATOR_ID", "HCP_CLIENT_OPERATOR_NAME"]) assert.match(compose, new RegExp(`^\\s+${k}: "\\$\\{${k}:-\\}"$`, "m"));
});
