// The vendored examples are the specifications' own, unmodified, and each one
// validates against the schema of the prebuilt module the stand-in uses: the
// modules and the specification text agree on these shapes.

import assert from "node:assert/strict";
import { test } from "node:test";

import * as auditRead from "@openvtc/trust-tasks/hcp/audit/read/0.1/payload";
import * as summaryTask from "@openvtc/trust-tasks/hcp/disclosures/summary/0.1/payload";
import * as create from "@openvtc/trust-tasks/hcp/entries/create/0.1/payload";
import * as revoke from "@openvtc/trust-tasks/hcp/grants/revoke/0.1/payload";
import * as consentDecision from "@openvtc/trust-tasks/task-consent/decision/0.2/payload";
import * as consentRequest from "@openvtc/trust-tasks/task-consent/request/0.1/payload";

import { readChecklist, schemaErrors } from "../src/index.js";
import { SPEC_EXAMPLES, example } from "./fixtures.js";

const MODULES = {
  "hcp/grants/revoke/0.1": revoke,
  "hcp/disclosures/summary/0.1": summaryTask,
  "hcp/audit/read/0.1": auditRead,
  "hcp/entries/create/0.1": create,
  "task-consent/request/0.1": consentRequest,
  "task-consent/decision/0.2": consentDecision,
} as const;

test("every example of the six specifications validates against its module's schema", () => {
  let checked = 0;
  for (const [spec, m] of Object.entries(MODULES)) {
    const examples = SPEC_EXAMPLES.specs[spec]?.examples ?? [];
    assert.ok(examples.length >= 2, `${spec} has a request and a response example`);
    for (const e of examples) {
      const base = e.type.split("#")[0];
      if (base !== m.TYPE_URI) continue; // an example of another task, shown for context
      const schema = e.type.endsWith("#response") ? m.RESPONSE_PAYLOAD_SCHEMA : m.PAYLOAD_SCHEMA;
      assert.deepEqual(schemaErrors(schema, e.payload), [], `${e.type}`);
      checked++;
    }
  }
  assert.ok(checked >= 12, `checked ${checked}`);
});

test("a consent request from another task degrades to its summaries", () => {
  // The task-consent/request example approves a DID update: its effect kind is not an HCP one.
  const p = example("task-consent/request/0.1", "#request");
  const checklist = readChecklist(p.effects);
  assert.deepEqual(checklist.items.map((i) => i.kind), ["summary"]);
  assert.equal(checklist.client, undefined);
});

test("a schema check rejects a broken fixture (control)", () => {
  const p = example("hcp/grants/revoke/0.1", "#request");
  delete p.grantId;
  assert.notDeepEqual(schemaErrors(revoke.PAYLOAD_SCHEMA, p), []);
});
