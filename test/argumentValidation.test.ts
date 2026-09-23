import assert from "node:assert/strict";
import test from "node:test";
import { assertSupportedSchema, validateToolArguments } from "../src/mcp/argumentValidation.js";
import { fallbackErrorDiagnostic, publicError } from "../src/shared/publicError.js";

test("published schema subset enforces each constraint and ignores annotations", () => {
  const cases: Array<[Record<string, any>, unknown, unknown]> = [
    [{ type: "integer" }, 2, 1.5], [{ type: ["string", "null"] }, null, 4],
    [{ type: "number", minimum: 1, maximum: 3 }, 2.5, 4], [{ minimum: 1 }, 1, 0],
    [{ type: "boolean" }, false, "false"], [{ type: "string", minLength: 2 }, "אב", "א"],
    [{ maxLength: 1 }, "😀", "ab"], [{ pattern: "^[a-z]+$" }, "ok", "bad.pdf"],
    [{ format: "uuid" }, "e027ef5e-b0ed-4a69-81fd-448e783aacde", "bad"],
    [{ enum: ["yes", "no"] }, "yes", "maybe"], [{ const: "one" }, "one", "two"],
    [{ type: "array", minItems: 1 }, [1], []], [{ maxItems: 1 }, [1], [1, 2]],
    [{ uniqueItems: true }, [{ a: 1 }, { a: 2 }], [{ a: 1, b: 2 }, { b: 2, a: 1 }]],
    [{ items: { type: "integer" } }, [1], ["1"]],
    [{ type: "object", required: ["x"] }, { x: null }, {}],
    [{ properties: { x: { type: "number" } }, additionalProperties: false }, { x: 2 }, { y: 2 }],
    [{ additionalProperties: { type: "string" } }, { arbitrary: "value" }, { arbitrary: 1 }],
    [{ minProperties: 1, maxProperties: 1 }, { a: 1 }, { a: 1, b: 2 }], [{ minProperties: 1 }, { a: 1 }, {}],
    [{ oneOf: [{ type: "integer" }, { type: "object", required: ["start", "end"] }] }, 1, "1"],
    [{ oneOf: [{ type: "integer" }, { type: "number" }] }, 1.5, 1],
  ];
  for (const [schema, valid, invalid] of cases) {
    assertSupportedSchema(schema);
    assert.doesNotThrow(() => validateToolArguments(schema, valid), JSON.stringify(schema));
    assert.throws(() => validateToolArguments(schema, invalid), { code: "invalid_tool_arguments", publicMessage: true });
  }
  validateToolArguments({ description: "annotation", default: 1 }, undefined);
  assert.throws(() => assertSupportedSchema({ properties: { deep: { not: {} } } }), /Unsupported.*not/);
  assert.throws(() => assertSupportedSchema({ format: "uri" }), /Unsupported.*format/);
});

test("argument errors name nested fields and never echo private values or arbitrary keys", () => {
  for (const key of ["requestQuote", "reviewed_text", "text", "note", "finding"]) {
    assert.throws(() => validateToolArguments({ properties: { fields: { properties: { [key]: { pattern: "^ok$" } } } } }, { fields: { [key]: "PRIVATE_SENTINEL" } }), (e: any) => {
      assert.match(e.message, new RegExp(`fields\\.${key}`)); assert.doesNotMatch(e.message, /PRIVATE_SENTINEL/); return true;
    });
  }
  assert.throws(() => validateToolArguments({ additionalProperties: false }, { PRIVATE_SENTINEL: 1 }), (e: any) => !e.message.includes("PRIVATE_SENTINEL"));
  assert.throws(() => validateToolArguments({ type: "object" }, null), /must be object/);
});

test("bridge fallback diagnostics keep only class, code and phase", () => {
  const error = Object.assign(new Error("PRIVATE_SENTINEL C:\\secret\\file"), { code: "ENOENT" });
  assert.deepEqual(fallbackErrorDiagnostic(error, "bridge_error", "update_source_record"), { errorClass: "Error", code: "ENOENT", phase: "update_source_record" });
  assert.doesNotMatch(JSON.stringify(publicError(error, "bridge_error")), /PRIVATE_SENTINEL|secret|ENOENT/);
  assert.equal(fallbackErrorDiagnostic(Object.assign(new Error("authored"), { code: "source_registry_rejected", publicMessage: true }), "bridge_error", "update"), undefined);
});

test("unknown fields list permitted names without reflecting caller keys or values", () => {
  const schema = { properties: { limit: { type: "integer" }, status: { type: "string" } }, additionalProperties: false };
  for (const key of ["limitt", "PRIVATE_SENTINEL", "private text\n".repeat(100)]) {
    assert.throws(() => validateToolArguments(schema, { [key]: "SECRET_VALUE" }), (e: any) => {
      assert.match(e.message, /allowed properties: limit, status/);
      assert.ok(!e.message.includes(key)); assert.doesNotMatch(e.message, /SECRET_VALUE/); return true;
    });
  }
});

test("approval identifier pattern errors explain the rule without echoing the identifier", () => {
  const schema = { properties: { fields: { properties: { approval: { properties: { id: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$" } } } } } } };
  for (const id of ["private.pdf", "", "-start", "a".repeat(129), "אישור"]) {
    assert.throws(() => validateToolArguments(schema, { fields: { approval: { id } } }), (e: any) => {
      assert.match(e.message, /fields.approval.id: use 1-128 ASCII/);
      assert.match(e.message, /dots are not allowed/); assert.doesNotMatch(e.message, /private.pdf/); return true;
    });
  }
  validateToolArguments(schema, { fields: { approval: { id: "a_1-Approved" } } });
});
