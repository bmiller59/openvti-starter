// Payload validation with a full JSON Schema 2020-12 engine (ajv), as the
// agent client does (its validator is not one of its public exports, and these
// few lines are cheaper to repeat than to export). The schemas come from the
// prebuilt modules of @openvtc/trust-tasks, with their cross-file `$ref`s
// inlined.

import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { PayloadValidator } from "@openvtc/trust-tasks/runtime";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = addFormats(new Ajv2020({ strict: false, allErrors: true }));
const compiled = new WeakMap<object, ReturnType<typeof ajv.compile>>();

/** The schema errors of `value`, empty when it is valid. */
export function schemaErrors(schema: object, value: unknown): string[] {
  let validate = compiled.get(schema);
  if (validate === undefined) {
    validate = ajv.compile(schema);
    compiled.set(schema, validate);
  }
  return validate(value) ? [] : (validate.errors ?? []).map((e) => `payload${e.instancePath} ${e.message}`);
}

/** The validator the inbound SPEC §7.2 pipeline runs (item 2). */
export const schemaValidator: PayloadValidator = {
  validate(schema, payload) {
    const errors = schemaErrors(schema as object, payload);
    return { ok: errors.length === 0, errors };
  },
};
