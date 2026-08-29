/**
 * The exact JSON presentation the recorded compiler-input evidence was
 * written in.
 *
 * `raw/compiler_input.json` and `raw/reproduced_compiler_input.json` are the
 * output of `lc_ir.cli compile-input`, i.e.
 * `json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2)` plus a
 * trailing newline. Rendering the TypeScript compile input in that same
 * presentation turns T19 from "the structures look alike" into a byte
 * comparison against accepted evidence.
 *
 * This lives in the test support layer on purpose: it is a property of the
 * evidence artefact, not of the kernel. The kernel's own canonical
 * serializations are `canonicalize` (compact JSON) and `canonicalYaml`.
 */
import type { LcValue } from "../../src/index.ts";

const INDENT = "  ";

function render(value: LcValue, indent: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return value.toString(10);
    case "number":
      // Safe integers only; the value domain rejects everything else.
      return BigInt(value).toString(10);
    case "string":
      return JSON.stringify(value);
    default:
      break;
  }
  const inner = indent + INDENT;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) => `${inner}${render(item, inner)}`);
    return `[\n${items.join(",\n")}\n${indent}]`;
  }
  const record = value as { readonly [key: string]: LcValue };
  // Python's sort_keys orders by code point, which for the ASCII keys of the
  // compiler contract is plain lexicographic order.
  const keys = Object.keys(record).sort();
  if (keys.length === 0) return "{}";
  const entries = keys.map(
    (key) => `${inner}${JSON.stringify(key)}: ${render(record[key]!, inner)}`,
  );
  return `{\n${entries.join(",\n")}\n${indent}}`;
}

/** Render a canonical value exactly as the recorded evidence was written. */
export function pythonJson(value: LcValue): string {
  return `${render(value, "")}\n`;
}
