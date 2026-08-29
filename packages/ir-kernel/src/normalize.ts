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
 * - typed scaled decimals are atomic: exactly `$type`, `coefficient`, `scale`.
 *
 * This is a behaviour-for-behaviour port of `lc_ir.canonical.canonicalize`
 * from the accepted P28-A reference implementation.
 */
import { KernelError } from "./errors.js";
import {
  canonicalize,
  compareCodePoints,
  isLcRecord,
  type LcRecord,
  type LcValue,
} from "./value.js";

const DECIMAL_KEYS = ["$type", "coefficient", "scale"] as const;
const CANONICAL_COEFFICIENT = /^(?:0|-?[1-9][0-9]*)$/;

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

function normalizeDecimal(value: LcRecord, path: readonly string[]): LcValue {
  const at = pathText(path);
  const keys = Object.keys(value);
  if (keys.length !== DECIMAL_KEYS.length || !DECIMAL_KEYS.every((k) => k in value)) {
    throw new KernelError(
      "LC_ENVELOPE_INVALID",
      `decimal at ${at} must contain exactly $type, coefficient and scale`,
    );
  }
  const coefficient = value["coefficient"];
  if (typeof coefficient !== "string" || !CANONICAL_COEFFICIENT.test(coefficient)) {
    throw new KernelError(
      "LC_ENVELOPE_INVALID",
      `non-canonical decimal coefficient at ${at}: ${String(coefficient)}`,
    );
  }
  const scale = value["scale"];
  const scaleInt = toInteger(scale, at);
  if (scaleInt === null || scaleInt < 0n) {
    throw new KernelError(
      "LC_ENVELOPE_INVALID",
      `decimal scale at ${at} must be a non-negative integer`,
    );
  }
  return { $type: "lc.decimal", coefficient, scale: scaleInt };
}

function toInteger(value: LcValue | undefined, at: string): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new KernelError(
        "LC_RAW_FLOAT_REJECTED",
        `raw float forbidden at ${at}; use lc.decimal`,
      );
    }
    return BigInt(value);
  }
  return null;
}

function pathText(path: readonly string[]): string {
  return path.length === 0 ? "$" : `$.${path.join(".")}`;
}

/**
 * Return the graph-normalized form of a canonical value (P3-C-003).
 *
 * `path` is the location of `value` inside the package; callers normalizing a
 * whole package pass the default (root), which is what makes the top-level
 * `objects` list — and only that list — order by stable ID.
 */
export function normalizeValue(value: LcValue, path: readonly string[] = []): LcValue {
  return normalizeInner(value, path, new Set<object>());
}

function normalizeInner(
  value: LcValue,
  path: readonly string[],
  active: Set<object>,
): LcValue {
  if (value === null) return null;
  switch (typeof value) {
    case "boolean":
    case "bigint":
    case "string":
      return value;
    case "number": {
      const integer = toInteger(value, pathText(path));
      if (integer === null) {
        throw new KernelError(
          "LC_RAW_FLOAT_REJECTED",
          `raw float forbidden at ${pathText(path)}; use lc.decimal`,
        );
      }
      return integer;
    }
    case "object":
      break;
    default:
      throw new KernelError(
        "LC_ENVELOPE_INVALID",
        `unsupported value type at ${pathText(path)}: ${typeof value}`,
      );
  }

  const container = value as object;
  if (active.has(container)) {
    throw new KernelError("LC_ENVELOPE_INVALID", `cyclic value forbidden at ${pathText(path)}`);
  }
  active.add(container);
  try {
    if (Array.isArray(value)) {
      const itemPath = [...path, "[]"];
      const items = value.map((item) => normalizeInner(item, itemPath, active));
      if (path.length === 1 && path[0] === "objects") {
        return [...items].sort((a, b) => compareCodePoints(objectSortKey(a), objectSortKey(b)));
      }
      if (path.length > 0 && path[path.length - 1] === "refs") {
        return [...items].sort(compareRefs);
      }
      return items;
    }
    const record = value as LcRecord;
    if (record["$type"] === "lc.decimal") {
      return normalizeDecimal(record, path);
    }
    const out: Record<string, LcValue> = {};
    for (const key of Object.keys(record).sort(compareCodePoints)) {
      const child = record[key];
      if (child === undefined) continue;
      out[key] = normalizeInner(child, [...path, key], active);
    }
    return out;
  } finally {
    active.delete(container);
  }
}
