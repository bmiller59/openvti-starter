import assert from "node:assert/strict";
import { test } from "node:test";
import { KIT_REPO, KIT_TAG, kitSteps } from "../lib/kit.js";

test("a fresh clone gets the kit cloned, built and the sites installed", () => {
  assert.deepEqual(kitSteps("/k", "/s", () => false), [
    ["git", "clone", "--branch", KIT_TAG, KIT_REPO, "/k"],
    ["npm", "--prefix", "/k", "install"],
    ["npm", "--prefix", "/k", "run", "build"],
    ["npm", "--prefix", "/s", "install"],
  ]);
});

test("nothing is run when it is all there, and an unbuilt kit is not cloned again", () => {
  assert.deepEqual(kitSteps("/k", "/s", () => true), []);
  assert.deepEqual(kitSteps("/k", "/s", (p) => p === "/k" || p.startsWith("/s/")), [["npm", "--prefix", "/k", "install"], ["npm", "--prefix", "/k", "run", "build"]]);
});

test("sites installed before they used the kit's interface package are installed again", () => {
  assert.deepEqual(kitSteps("/k", "/s", (p) => !p.endsWith("@vta-developer-kit/interface")), [["npm", "--prefix", "/s", "install"]]);
});
