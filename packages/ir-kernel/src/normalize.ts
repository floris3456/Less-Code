/**
 * Graph normalization of canonical values (P3-C-003).
 *
 * Source discovery order, file layout and authoring order are presentation,
 * not identity (P3-C-004). Before a package is hashed or re-emitted it is
 * put into a single canonical shape:
 *
 * - map keys are ordered lexicographically by Unicode code point;
 * - the top-level `objects` list is ordered by stable object ID;
 * - every `refs` list is ordered by the typed-reference tuple
 *   (role, target, expectedKind, required);
 * - all other (domain-owned) arrays keep their authored order, because for
 *   those the order *is* the meaning;
 * - integers are normalized to arbitrary-precision `bigint`;
 * - typed scaled decimals are atomic: exactly `$type`, `coefficient`,
 *   `scale`, with `scale` in the canonical `bigint` spelling.
 *
 * This is a behaviour-for-behaviour port of `lc_ir.canonical.canonicalize`
 * from the accepted P28-A reference implementation.
 */
import { KernelError } from "./errors.js";
import {
  DECIMAL_TYPE,
  canonicalize,
  compareCodePoints,
  integerFromNumber,
  isLcRecord,
  sha256Utf8,
  validateCanonicalValue,
  validateDecimal,
  type LcRecord,
  type LcValue,
} from "./value.js";

/** Python truthiness, used by the recorded reference reference-ordering key. */
function truthy(value: LcValue | undefined): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return true;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return Object.keys(value).length > 0;
}

function refField(value: LcValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function objectSortKey(item: LcValue): string {
  if (!isLcRecord(item)) return "";
  const id = item["id"];
  return typeof id === "string" ? id : "";
}

/**
 * Typed-reference ordering key: (role, target, expectedKind, required) with
 * the canonical JSON of the reference as a total-order tiebreak.
 */
function refSortKey(item: LcValue): readonly [string, string, string, number, string] {
  if (!isLcRecord(item)) return ["", "", "", 0, canonicalize(item)];
  return [
    refField(item["role"]),
    refField(item["target"]),
    refField(item["expectedKind"]),
    truthy(item["required"]) ? 1 : 0,
    canonicalize(item),
  ];
}

function compareRefs(a: LcValue, b: LcValue): number {
  const left = refSortKey(a);
  const right = refSortKey(b);
  for (let i = 0; i < 3; i += 1) {
    const cmp = compareCodePoints(left[i] as string, right[i] as string);
    if (cmp !== 0) return cmp;
  }
  if (left[3] !== right[3]) return left[3] - right[3];
  return compareCodePoints(left[4], right[4]);
}

function pathText(path: readonly string[]): string {
  return path.length === 0 ? "$" : `$.${path.join(".")}`;
}

/**
 * Return the graph-normalized form of a canonical value (P3-C-003).
 *
 * The value is first run through the strict LC-C14N-1 value-domain validator
 * (see `value.ts`), so normalization only ever sees values the reference can
 * also represent.
 *
 * `path` is the location of `value` inside the package; callers normalizing a
 * whole package pass the default (root), which is what makes the top-level
 * `objects` list — and only that list — order by stable ID.
 */
export function normalizeValue(value: LcValue, path: readonly string[] = []): LcValue {
  validateCanonicalValue(value, pathText(path));
  return normalizeInner(value, path);
}

function normalizeInner(value: LcValue, path: readonly string[]): LcValue {
  if (value === null) return null;
  switch (typeof value) {
    case "boolean":
    case "bigint":
    case "string":
      return value;
    case "number":
      // Validated above: a raw number is canonical only as a safe integer.
      return integerFromNumber(value, pathText(path));
    case "object":
      break;
    default:
      throw new KernelError(
        "LC_ENVELOPE_INVALID",
        `unsupported value type at ${pathText(path)}: ${typeof value}`,
      );
  }

  if (Array.isArray(value)) {
    const itemPath = [...path, "[]"];
    const items = value.map((item) => normalizeInner(item, itemPath));
    if (path.length === 1 && path[0] === "objects") {
      return [...items].sort((a, b) => compareCodePoints(objectSortKey(a), objectSortKey(b)));
    }
    if (path.length > 0 && path[path.length - 1] === "refs") {
      return [...items].sort(compareRefs);
    }
    return items;
  }
  const record = value as LcRecord;
  if (record["$type"] === DECIMAL_TYPE) {
    const { coefficient, scale } = validateDecimal(record, pathText(path));
    return { $type: DECIMAL_TYPE, coefficient, scale };
  }
  const out: Record<string, LcValue> = {};
  for (const key of Object.keys(record).sort(compareCodePoints)) {
    out[key] = normalizeInner(record[key]!, [...path, key]);
  }
  return out;
}

/**
 * The LC-C14N-1 semantic hash: SHA-256 over the canonical compact JSON of the
 * *graph-normalized* value, "sha256:"-prefixed (P3-C-001, P3-C-003).
 *
 * Normalization is part of the definition, not a step callers must remember:
 * this mirrors the reference, whose `semantic_hash` hashes
 * `canonical_json_bytes`, which canonicalizes (and therefore graph-normalizes)
 * its input. Because {@link normalizeValue} is idempotent, this makes
 * `semanticHash(v) === semanticHash(normalizeValue(v))` hold for *every* value
 * in the domain — including the two accepted decimal `scale` spellings and
 * the order-normalized `objects` and `refs` lists.
 *
 * {@link canonicalize} remains the pure serializer of an already-normalized
 * value; use it when the normalization step has already happened.
 */
export function semanticHash(value: LcValue): string {
  return sha256Utf8(canonicalize(normalizeValue(value)));
}
