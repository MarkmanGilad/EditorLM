/** The schema subset published by EditorLM. Unknown constraints fail at startup. */
export type ArgumentSchema = Record<string, any>;
const keywords = new Set(["type", "enum", "const", "minimum", "maximum", "minLength", "maxLength", "pattern", "format", "minItems", "maxItems", "uniqueItems", "required", "properties", "additionalProperties", "minProperties", "maxProperties", "items", "oneOf", "description", "default"]);

export function assertSupportedSchema(schema: ArgumentSchema): void {
  for (const key of Object.keys(schema)) if (!keywords.has(key)) throw new Error(`Unsupported tool schema keyword: ${key}`);
  if (schema.format !== undefined && schema.format !== "uuid") throw new Error(`Unsupported tool schema format: ${schema.format}`);
  if (schema.pattern !== undefined) new RegExp(schema.pattern, "u");
  for (const child of Object.values(schema.properties ?? {})) assertSupportedSchema(child as ArgumentSchema);
  if (schema.items) assertSupportedSchema(schema.items);
  if (schema.additionalProperties && typeof schema.additionalProperties === "object") assertSupportedSchema(schema.additionalProperties);
  for (const child of schema.oneOf ?? []) assertSupportedSchema(child);
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>;
  const keys = Object.keys(aa);
  return keys.length === Object.keys(bb).length && keys.every(k => Object.hasOwn(bb, k) && equal(aa[k], bb[k]));
}

function shape(schema: ArgumentSchema): string {
  if (Object.hasOwn(schema, "const")) return JSON.stringify(schema.const);
  if (schema.properties) return `{${Object.entries(schema.properties).map(([key, value]) => `${key}${schema.required?.includes(key) ? "" : "?"}: ${shape(value as ArgumentSchema)}`).join(", ")}}`;
  return (Array.isArray(schema.type) ? schema.type.join(" or ") : schema.type) ?? "value";
}

/** Returns only the first error, without reflecting source text or other private arguments. */
function failure(schema: ArgumentSchema, value: unknown, field: string): string | undefined {
  const fail = (message: string) => `${field || "arguments"}: ${message}.`;
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type: string) => type === "null" ? value === null : type === "array" ? Array.isArray(value)
      : type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value)
        : type === "integer" ? Number.isInteger(value) : type === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === type)) return fail(`must be ${types.join(" or ")}`);
  }
  if (Object.hasOwn(schema, "const") && !equal(schema.const, value)) return fail(`must equal ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((entry: unknown) => equal(entry, value))) return fail(`must be one of ${schema.enum.map((entry: unknown) => JSON.stringify(entry)).join(", ")}`);
  if (schema.oneOf && schema.oneOf.filter((child: ArgumentSchema) => !failure(child, value, field)).length !== 1) return fail(`must match exactly one accepted shape: ${schema.oneOf.map(shape).join("; ")}`);
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) return fail(`minimum is ${schema.minimum} (received ${value})`);
    if (schema.maximum !== undefined && value > schema.maximum) return fail(`maximum is ${schema.maximum} (received ${value})`);
  }
  if (typeof value === "string") {
    const length = Array.from(value).length;
    if (schema.minLength !== undefined && length < schema.minLength) return fail(`minimum length is ${schema.minLength}`);
    if (schema.maxLength !== undefined && length > schema.maxLength) return fail(`maximum length is ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) return fail(schema.pattern === "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$"
      ? "use 1-128 ASCII letters, digits, underscores or hyphens, starting with a letter or digit; dots are not allowed"
      : `must match ${schema.pattern}`);
    if (schema.format === "uuid" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return fail("must be a UUID");
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return fail(`minimum item count is ${schema.minItems}`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return fail(`maximum item count is ${schema.maxItems}`);
    if (schema.uniqueItems && value.some((entry, i) => value.slice(0, i).some(previous => equal(previous, entry)))) return fail("items must be unique");
    if (schema.items) for (let i = 0; i < value.length; i++) { const error = failure(schema.items, value[i], `${field}[${i}]`); if (error) return error; }
  } else if (value && typeof value === "object") {
    const object = value as Record<string, unknown>, keys = Object.keys(object);
    for (const key of schema.required ?? []) if (!Object.hasOwn(object, key)) return `${field ? `${field}.` : ""}${key}: is required.`;
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) return fail(`minimum property count is ${schema.minProperties}`);
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) return fail(`maximum property count is ${schema.maxProperties}`);
    for (const key of keys) {
      const child = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties[key] : undefined;
      // Unknown property names are supplied by the caller and can themselves contain private text.
      if (!child && schema.additionalProperties === false) return fail(`contains an unsupported property; allowed properties: ${Object.keys(schema.properties ?? {}).join(", ") || "none"}`);
      const childSchema = child ?? (typeof schema.additionalProperties === "object" ? schema.additionalProperties : undefined);
      if (childSchema) { const error = failure(childSchema, object[key], child ? `${field ? `${field}.` : ""}${key}` : `${field}[*]`); if (error) return error; }
    }
  }
  return undefined;
}

export function validateToolArguments(schema: ArgumentSchema, value: unknown): void {
  const message = failure(schema, value, "");
  if (message) throw Object.assign(new Error(message), { code: "invalid_tool_arguments", publicMessage: true });
}
