// Opt-in browser check of the "What is happening" sidebar: the real server.mjs with the fake CLI and SCHOOL_TRACE=1,
// driven in a real Chromium by playwright-core. Run it with `npm run test:browser` (see README.md). It is not named
// *.test.mjs, so `npm test` never picks it up; when playwright-core or a browser is missing it skips, it does not fail.
// Set BROWSER_PATH to a Chrome/Chromium binary to use it instead of Playwright's own download.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
    s.on("error", rej);
  });
}

test("trace sidebar in a real browser", async (t) => {
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    return t.skip("playwright-core is not installed (npm install --no-save playwright-core)");
  }
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH || undefined, args: ["--no-sandbox"] });
  } catch (e) {
    return t.skip(`no browser to launch (${String(e.message).split("\n")[0]}); npx playwright-core install chromium, or set BROWSER_PATH`);
  }
  t.after(() => browser.close());

  const home = mkdtempSync(path.join(os.tmpdir(), "hcp-site-browser-"));
  const port = await freePort();
  const server = spawn(process.execPath, [path.join(here, "server.mjs")], {
    stdio: "ignore",
    env: {
      ...process.env,
      HCP_SITE_PLUGIN: path.join(here, "testing", "fake-cli.mjs"),
      HCP_SITE_HOME: home,
      HCP_SITE_PORT: String(port),
      HCP_SITE_MEDIATOR_DID: "did:example:test-mediator",
      SCHOOL_TRACE: "1",
      FAKE_VTA_ANSWER_MS: "100",
      FAKE_HCP_APPROVE_MS: "300",
      FAKE_HCP_REVOKE_AFTER: "4",
    },
  });
  t.after(() => {
    server.kill("SIGTERM");
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(url + "trace.json")).ok) break;
    } catch {}
    assert.ok(i < 100, "the site did not start");
    await sleep(100);
  }

  for (const [w, h] of [[1920, 1080], [1280, 720], [700, 900]]) {
    await t.test(`${w}x${h}`, async () => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const p = await ctx.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      p.on("console", (m) => m.type() === "error" && !/favicon|404/.test(m.text()) && errors.push(m.text()));
      await p.request.post(url + "reset");
      await p.goto(url);
      await p.click('form[action="/start"] button');
      await p.waitForFunction(() => document.querySelectorAll("#trace li").length > 0);
      for (let i = 0; i < 40; i++) {
        await sleep(250);
        await p.goto(url);
        if (await p.$('form[action="/read-again"]')) break;
      }
      const m = await p.evaluate(() => {
        const t = document.querySelector("#trace");
        const q = (s) => t.querySelector(s);
        const lis = [...t.querySelectorAll("li:not(.future)")];
        return {
          width: t.getBoundingClientRect().width,
          minCard: Math.min(...lis.map((l) => l.getBoundingClientRect().height)),
          say: getComputedStyle(q(".say")).fontSize,
          more: getComputedStyle(q(".more")).fontSize,
          tech: getComputedStyle(q(".tech")).fontSize,
          techShown: q(".tech").getBoundingClientRect().height > 0,
          label: getComputedStyle(q(".tech b")).color,
          overflow: lis.filter((l) => l.scrollWidth > l.clientWidth + 1).length,
          hscroll: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.equal(m.width, w >= 1280 ? 640 : w, "panel width (full width when stacked)");
      assert.ok(m.minCard >= 150, `cards at least 150px tall, got ${m.minCard}`);
      assert.deepEqual([m.say, m.more, m.tech], ["26px", "20px", "16px"]);
      assert.ok(m.techShown, "technical lines show by default");
      assert.equal(m.label, "rgb(29, 78, 216)", "blue label");
      assert.equal(m.overflow, 0);
      assert.equal(m.hscroll, false);

      // A long technical string wraps inside its card.
      const wrap = await p.evaluate(() => {
        const e = document.querySelector("#trace .tech");
        e.textContent = "Trust Task: task-consent/decision/0.2 · answer: hcp/grants/request/0.1#response";
        const li = e.closest("li");
        return { wraps: e.getBoundingClientRect().height > 24 || e.scrollWidth <= e.clientWidth, fits: li.scrollWidth <= li.clientWidth };
      });
      assert.ok(wrap.fits);

      // The toggle and the rail both survive a reload.
      await p.click("#trace-tech");
      await p.reload();
      assert.equal(await p.$eval("#trace", (e) => e.classList.contains("show-tech")), false);
      await p.click("#trace-tech");
      await p.click("#trace-toggle");
      await p.reload();
      await sleep(400);
      assert.equal(await p.$eval("#trace", (e) => e.classList.contains("closed")), true);
      if (w >= 1280) assert.equal(await p.$eval("#trace", (e) => e.getBoundingClientRect().width), 56);
      await p.click("#trace-toggle");
      await sleep(400); // the width change is animated
      if (w >= 1280) assert.equal(await p.$eval("#trace", (e) => e.getBoundingClientRect().width), 640);

      // Read again, then the fake revokes.
      await p.click("details summary");
      await p.click('form[action="/read-again"] button');
      for (let i = 0; i < 40; i++) {
        await sleep(250);
        const { lines } = await (await fetch(url + "trace.json")).json();
        if (lines.some((l) => /revoked\/0\.1/.test(l.tech || ""))) break;
      }
      await p.reload();
      const { lines } = await (await fetch(url + "trace.json")).json();
      assert.ok(lines.length <= 100);
      for (const l of lines) assert.deepEqual(Object.keys(l).filter((k) => !["seq", "at", "from", "to", "say", "more", "tech", "label", "reported"].includes(k)), []);
      assert.ok(lines.some((l) => /revoked\/0\.1/.test(l.tech || "")), "revoke is logged");
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
});
