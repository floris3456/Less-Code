/**
 * Deterministic JSON Schema *subset* validator for registered kind and
 * extension schemas (P3-C-002).
 *
 * The P28-A reference validates bodies and extension payloads with
 * `jsonschema.Draft202012Validator`. Draft 2020-12 as a whole is far larger
 * than anything the accepted schemas use, and a validator that silently
 * ignores a keyword it does not implement is the opposite of deny-by-default:
 * it would accept data the schema author intended to reject.
 *
 * So this module implements exactly the keyword subset the accepted schemas
 * exercise and *fails closed everywhere else*:
 *
 * - {@link assertSupportedSchema} runs at registration time and rejects a
 *   schema document carrying any keyword outside {@link SUPPORTED_KEYWORDS},
 *   an `additionalProperties` schema (only the boolean form is implemented)
 *   or an unknown `type`. A registry can therefore never hold a schema whose
 *   constraints it cannot fully enforce.
 * - {@link schemaErrors} evaluates the supported keywords over the LC-C14N-1
 *   value domain: an integer is a `bigint` or a safe-integer `number`, and
 *   `const`/`enum` equality is canonical-form equality, so the two accepted
 *   spellings of an integer compare equal.
 *
 * Errors are returned sorted by instance path (the reference sorts
 * `iter_errors` by `absolute_path` before rendering), so a validation failure
 * message is deterministic.
 */
import { KernelError } from "./errors.js";
import { canonicalize, compareCodePoints, isLcRecord, type LcRecord, type LcValue } from "./value.js";

/** Keywords this validator implements or may safely ignore as annotations. */
const SUPPORTED_KEYWORDS: ReadonlySet<string> = new Set([
  // annotations, no constraint
  "$schema",
  "$id",
  "title",
  "description",
  // constraints
  "type",
  "properties",
  "additionalProperties",
  "required",
  "items",
  "minItems",
  "minLength",
  "minimum",
  "const",
  "enum",
  "pattern",
]);

/** Instance types this validator understands. */
const SUPPORTED_TYPES: ReadonlySet<string> = new Set([
  "object",
  "array",
  "string",
  "integer",
  "boolean",
  "null",
]);

function unsupported(at: string, message: string): never {
  throw new KernelError("LC_REGISTRY_INVALID", `${at}: ${message}`);
}

/**
 * Reject a schema document this validator cannot fully enforce (P3-C-002,
 * deny-by-default). Called by the registry before a schema is ever stored.
 */
export function assertSupportedSchema(schema: LcValue, at = "$"): void {
  if (!isLcRecord(schema)) unsupported(at, "a schema must be a mapping");
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(keyword)) {
      unsupported(at, `unsupported JSON Schema keyword "${keyword}"`);
    }
  }
  const type = schema["type"];
  if (type !== undefined) {
    if (typeof type !== "string" || !SUPPORTED_TYPES.has(type)) {
      unsupported(`${at}.type`, `unsupported schema type ${canonicalize(type)}`);
    }
  }
  const properties = schema["properties"];
  if (properties !== undefined) {
    if (!isLcRecord(properties)) unsupported(`${at}.properties`, "expected a mapping");
    for (const [name, child] of Object.entries(properties)) {
      assertSupportedSchema(child, `${at}.properties.${name}`);
    }
  }
  const items = schema["items"];
  if (items !== undefined) assertSupportedSchema(items, `${at}.items`);
  const additional = schema["additionalProperties"];
  if (additional !== undefined && typeof additional !== "boolean") {
    unsupported(
      `${at}.additionalProperties`,
      "only the boolean form of additionalProperties is supported",
    );
  }
  const required = schema["required"];
  if (required !== undefined) {
    if (!Array.isArray(required) || required.some((name) => typeof name !== "string")) {
      unsupported(`${at}.required`, "expected an array of property names");
    }
  }
  const enumeration = schema["enum"];
  if (enumeration !== undefined && !Array.isArray(enumeration)) {
    unsupported(`${at}.enum`, "expected an array");
  }
  const pattern = schema["pattern"];
  if (pattern !== undefined) {
    if (typeof pattern !== "string") unsupported(`${at}.pattern`, "expected a string");
    try {
      new RegExp(pattern);
    } catch {
      unsupported(`${at}.pattern`, `not a usable regular expression: ${pattern}`);
    }
  }
}

/** One constraint violation, with the instance path it was found at. */
type SchemaViolation = { readonly path: string; readonly message: string };

/** The integer this value denotes, or null when it is not an integer. */
function asInteger(value: LcValue | undefined): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  return null;
}

function isInteger(value: LcValue): boolean {
  return asInteger(value) !== null;
}

function matchesType(value: LcValue, type: string): boolean {
  switch (type) {
    case "object":
      return isLcRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

/** Canonical-form equality, so `2` and `2n` are the same instance value. */
function sameValue(a: LcValue, b: LcValue): boolean {
  return canonicalize(a) === canonicalize(b);
}

function check(
  schema: LcRecord,
  value: LcValue,
  path: string,
  out: SchemaViolation[],
): void {
  const type = schema["type"];
  if (typeof type === "string" && !matchesType(value, type)) {
    out.push({ path, message: `${canonicalize(value)} is not of type "${type}"` });
    return;
  }

  const constant = schema["const"];
  if (constant !== undefined && !sameValue(value, constant)) {
    out.push({ path, message: `${canonicalize(value)} was expected to be ${canonicalize(constant)}` });
  }

  const enumeration = schema["enum"];
  if (Array.isArray(enumeration) && !enumeration.some((option) => sameValue(value, option))) {
    out.push({ path, message: `${canonicalize(value)} is not one of ${canonicalize(enumeration)}` });
  }

  if (typeof value === "string") {
    const minLength = asInteger(schema["minLength"]);
    if (minLength !== null && BigInt(Array.from(value).length) < minLength) {
      out.push({ path, message: `${canonicalize(value)} is shorter than ${minLength}` });
    }
    const pattern = schema["pattern"];
    if (typeof pattern === "string" && !new RegExp(pattern).test(value)) {
      out.push({ path, message: `${canonicalize(value)} does not match "${pattern}"` });
    }
  }

  const integer = asInteger(value);
  if (integer !== null) {
    const minimum = asInteger(schema["minimum"]);
    if (minimum !== null && integer < minimum) {
      out.push({ path, message: `${canonicalize(value)} is less than the minimum of ${minimum}` });
    }
  }

  if (Array.isArray(value)) {
    const minItems = asInteger(schema["minItems"]);
    if (minItems !== null && BigInt(value.length) < minItems) {
      out.push({ path, message: `${canonicalize(value)} is too short` });
    }
    const items = schema["items"];
    if (isLcRecord(items)) {
      value.forEach((item, index) => check(items, item, `${path}[${index}]`, out));
    }
    return;
  }

  if (isLcRecord(value)) {
    const properties = isLcRecord(schema["properties"]) ? schema["properties"] : {};
    const required = schema["required"];
    if (Array.isArray(required)) {
      for (const name of required) {
        if (typeof name === "string" && !(name in value)) {
          out.push({ path, message: `"${name}" is a required property` });
        }
      }
    }
    if (schema["additionalProperties"] === false) {
      for (const name of Object.keys(value).sort(compareCodePoints)) {
        if (!(name in properties)) {
          out.push({
            path,
            message: `additional property "${name}" is not allowed`,
          });
        }
      }
    }
    for (const name of Object.keys(value).sort(compareCodePoints)) {
      const child = properties[name];
      if (isLcRecord(child)) check(child, value[name]!, `${path}.${name}`, out);
    }
  }
}

/**
 * Validate `value` against a supported schema document and return the
 * violation messages, sorted by instance path and prefixed with `label`
 * (`"<subject>@<version>"` in the registry). An empty array means valid.
 */
export function schemaErrors(schema: LcRecord, value: LcValue, label: string): string[] {
  const violations: SchemaViolation[] = [];
  check(schema, value, "", violations);
  return violations
    .map((violation, index) => ({ ...violation, index }))
    .sort((a, b) => compareCodePoints(a.path, b.path) || a.index - b.index)
    .map((violation) => `${label}${violation.path}: ${violation.message}`);
}
