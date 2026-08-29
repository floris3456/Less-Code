/**
 * LC-C14N-1 value domain and canonical JSON serialization (P3-C-001).
 *
 * LC-C14N-1 profile (P28-A canonical_profile, evidence-pinned):
 * - allowed scalars: null, boolean, arbitrary-precision integer, Unicode
 *   string; raw floats are rejected
 * - business decimals: {"$type":"lc.decimal","coefficient":"<int>","scale":n}
 * - map ordering: lexicographic by key (Unicode code-point order)
 * - semantic hash: SHA-256 over canonical compact JSON, "sha256:" prefixed
 * - presentation metadata (comments, formatting, aliases, file paths) is
 *   non-semantic
 */
import { createHash } from "node:crypto";

import { KernelError } from "./errors.js";

/** Canonical scalar values under LC-C14N-1. Raw floats are rejected. */
export type LcScalar = null | boolean | bigint | string | LcDecimal;

/**
 * Typed scaled decimal — the only representation of fractional business
 * numbers. {"$type":"lc.decimal","coefficient":"100000","scale":2}
 * represents exactly 1000.00 and preserves declared scale.
 *
 * `scale` is declared as a plain JS number for ergonomics; graph
 * normalization emits it as an arbitrary-precision integer (bigint). Both
 * spellings canonicalize to the same bare integer.
 */
export interface LcDecimal {
  readonly $type: "lc.decimal";
  /** Arbitrary-precision integer coefficient as a decimal string. */
  readonly coefficient: string;
  /** Non-negative declared scale. */
  readonly scale: number;
}

export type LcValue = LcScalar | LcValue[] | { readonly [key: string]: LcValue };

/** A canonical string-keyed map. */
export type LcRecord = { readonly [key: string]: LcValue };

/** True for a canonical map (not null, not an array, not a scalar). */
export function isLcRecord(value: unknown): value is LcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isLcDecimal(v: unknown): v is LcDecimal {
  return (
    isLcRecord(v) &&
    (v as Record<string, unknown>)["$type"] === "lc.decimal" &&
    typeof (v as Record<string, unknown>)["coefficient"] === "string" &&
    /^-?\d+$/.test((v as Record<string, unknown>)["coefficient"] as string) &&
    typeof (v as Record<string, unknown>)["scale"] === "number" &&
    Number.isInteger((v as Record<string, unknown>)["scale"]) &&
    ((v as Record<string, unknown>)["scale"] as number) >= 0
  );
}

/**
 * Lexicographic comparison by Unicode code point.
 *
 * JavaScript's default string comparison orders by UTF-16 code unit, which
 * disagrees with code-point order for astral characters. LC-C14N-1 map key
 * ordering is code-point order (matching the P28-A reference implementation),
 * so canonical ordering never depends on the host encoding.
 */
export function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i += 1) {
    const x = left[i]!.codePointAt(0)!;
    const y = right[i]!.codePointAt(0)!;
    if (x !== y) return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

/** JSON string escaping per JSON.stringify (sufficient for compact canonical JSON). */
function canonString(s: string): string {
  return JSON.stringify(s);
}

/**
 * LC-C14N-1 canonical compact JSON of a semantic value:
 * lexicographic map keys, arbitrary-precision integers emitted as bare
 * digits, typed scaled decimals as ordinary maps (their keys sort
 * lexicographically like any map), list order preserved, no whitespace.
 *
 * Object-by-stable-ID and reference ordering (P3-C-003) are graph
 * normalization concerns applied before canonicalization; this function
 * canonicalizes an already-normalized value.
 */
export function canonicalize(value: LcValue): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return value.toString(10);
    case "string":
      return canonString(value);
    case "number":
      // Numbers never appear in a well-formed LcValue: integers are bigint,
      // fractional values are typed decimals. Reject rather than guess.
      throw new KernelError(
        "LC_RAW_FLOAT_REJECTED",
        `raw number ${value} is not a canonical scalar; use integer (bigint) or lc.decimal`,
      );
    case "object":
      break;
    default:
      throw new KernelError("LC_PARSE_ERROR", `unsupported value type: ${typeof value}`);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalize(v)).join(",")}]`;
  }
  const record = value as LcRecord;
  const keys = Object.keys(record).sort(compareCodePoints);
  const parts: string[] = [];
  for (const key of keys) {
    const v = record[key];
    if (v === undefined) continue;
    // LcDecimal scale is a plain JS number by construction; emit it as an
    // integer without routing through the raw-number rejection.
    const encoded =
      isLcDecimal(record) && key === "scale" && typeof v === "number"
        ? String(v)
        : canonicalize(v);
    parts.push(`${canonString(key)}:${encoded}`);
  }
  return `{${parts.join(",")}}`;
}

/** SHA-256 over LC-C14N-1 canonical compact JSON, "sha256:"-prefixed. */
export function semanticHash(value: LcValue): string {
  return `sha256:${createHash("sha256").update(canonicalize(value), "utf8").digest("hex")}`;
}
