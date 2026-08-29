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
 *
 * ## Strict value domain (single validator)
 *
 * The JavaScript object graph is far larger than the LC-C14N-1 value domain,
 * and every host-specific shape that reaches a hash is a silent divergence
 * from the P28-A reference. {@link validateCanonicalValue} is the *one*
 * gate: it is run by every public entry point that canonicalizes, hashes,
 * normalizes, emits or validates a value, and it rejects
 *
 * - `Map`, `Set`, `Date`, typed arrays, class instances and `Array`
 *   subclasses (a canonical map's prototype must be `Object.prototype` or
 *   `null`; a canonical list's prototype must be `Array.prototype`);
 * - sparse array holes and explicitly-`undefined` entries or properties —
 *   these are never silently skipped, because "skip" and "absent" hash
 *   differently in the reference;
 * - own symbol keys on maps and lists (invisible to `Object.keys`, so they
 *   would be dropped without a trace);
 * - raw numbers that are not safe integers (`Number.isSafeInteger`), i.e.
 *   every IEEE-754 fraction and every magnitude that cannot round-trip;
 * - reference cycles — as a {@link KernelError} (`LC_ENVELOPE_INVALID`),
 *   never as a host `RangeError`.
 *
 * The reference accepts a JS-free Python value domain, so these rules are
 * additive fail-closed strictness, not a behavioural difference on any value
 * both implementations accept.
 */
import { createHash } from "node:crypto";

import { KernelError } from "./errors.js";

/**
 * Canonical scalar values under LC-C14N-1. Raw floats are rejected.
 *
 * A plain JS `number` is deliberately *not* in this type: `bigint` is the
 * canonical spelling of an integer, and every fractional value is an
 * {@link LcDecimal}. At runtime a safe-integer `number` is still accepted
 * everywhere (it denotes exactly the same integer and canonicalizes to the
 * same digits), so hand-written values and parsed values agree; anything that
 * is not a safe integer is `LC_RAW_FLOAT_REJECTED`.
 */
export type LcScalar = null | boolean | bigint | string | LcDecimal;

/**
 * Typed scaled decimal — the only representation of fractional business
 * numbers. {"$type":"lc.decimal","coefficient":"100000","scale":2}
 * represents exactly 1000.00 and preserves declared scale exactly.
 *
 * `scale` accepts either spelling at the API boundary (a plain JS number is
 * ergonomic for hand-written values, a `bigint` is what the YAML reader and
 * graph normalization produce). Both spellings canonicalize to the same bare
 * integer digits, so they hash identically; `bigint` is the canonical
 * internal spelling emitted by {@link normalizeValue}.
 */
export interface LcDecimal {
  readonly $type: "lc.decimal";
  /** Arbitrary-precision integer coefficient as a decimal string. */
  readonly coefficient: string;
  /** Non-negative declared scale, bounded by `Number.MAX_SAFE_INTEGER`. */
  readonly scale: number | bigint;
}

export type LcValue = LcScalar | LcValue[] | { readonly [key: string]: LcValue };

/** A canonical string-keyed map. */
export type LcRecord = { readonly [key: string]: LcValue };

/** The distinguished `$type` of a typed scaled decimal. */
export const DECIMAL_TYPE = "lc.decimal";

/** Canonical decimal coefficient: no "+", no "-0", no leading zeros. */
const CANONICAL_COEFFICIENT = /^(?:0|-?[1-9][0-9]*)$/;

const DECIMAL_KEYS = ["$type", "coefficient", "scale"] as const;
const MAX_SAFE_SCALE = BigInt(Number.MAX_SAFE_INTEGER);

function invalid(at: string, message: string): never {
  throw new KernelError("LC_ENVELOPE_INVALID", `${at}: ${message}`);
}

/** True for a canonical map: a plain object, not a class instance or array. */
export function isLcRecord(value: unknown): value is LcRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** True for a canonical list: a plain array, not an `Array` subclass. */
function isLcList(value: unknown): value is LcValue[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}

/** Best-effort description of a rejected host value, for the error message. */
function describe(value: object): string {
  const name: unknown = (value as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === "string" && name.length > 0 ? name : "object";
}

/**
 * Render a rejected scalar for an error message. `JSON.stringify` throws on
 * a bigint, and an error path must never fail while reporting a failure.
 */
function show(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

/**
 * Validated parts of a typed scaled decimal.
 *
 * Both accepted `scale` spellings collapse to `bigint` here, which is the
 * canonical internal spelling.
 */
export type DecimalParts = { readonly coefficient: string; readonly scale: bigint };

/**
 * The single strict decimal validator (P3-C-001).
 *
 * A map carrying `"$type": "lc.decimal"` is a decimal *claim*: it is either a
 * well-formed decimal or a rejection, never an ordinary map. Enforced:
 * exactly the three keys `$type`, `coefficient` and `scale`; a coefficient
 * matching {@link CANONICAL_COEFFICIENT}; a non-negative safe-integer scale.
 */
export function validateDecimal(value: LcRecord, at: string): DecimalParts {
  const keys = Object.keys(value);
  if (keys.length !== DECIMAL_KEYS.length || !DECIMAL_KEYS.every((key) => key in value)) {
    invalid(at, "decimal must contain exactly $type, coefficient and scale");
  }
  if (value["$type"] !== DECIMAL_TYPE) {
    invalid(at, `decimal $type must be "${DECIMAL_TYPE}"`);
  }
  const coefficient = value["coefficient"];
  if (typeof coefficient !== "string" || !CANONICAL_COEFFICIENT.test(coefficient)) {
    invalid(at, `non-canonical decimal coefficient: ${show(coefficient)}`);
  }
  const scale = value["scale"];
  let scaleInt: bigint;
  if (typeof scale === "bigint") {
    scaleInt = scale;
  } else if (typeof scale === "number") {
    if (!Number.isSafeInteger(scale)) {
      invalid(at, `decimal scale must be a safe integer, got ${scale}`);
    }
    scaleInt = BigInt(scale);
  } else {
    invalid(at, `decimal scale must be an integer, got ${typeof scale}`);
  }
  if (scaleInt < 0n || scaleInt > MAX_SAFE_SCALE) {
    invalid(at, `decimal scale must be in [0, ${MAX_SAFE_SCALE}], got ${scaleInt}`);
  }
  return { coefficient, scale: scaleInt };
}

/** True only for a fully valid typed scaled decimal. */
export function isLcDecimal(v: unknown): v is LcDecimal {
  if (!isLcRecord(v) || v["$type"] !== DECIMAL_TYPE) return false;
  try {
    validateDecimal(v, "$");
    return true;
  } catch {
    return false;
  }
}

/**
 * A raw JS number is canonical only when it is a safe integer; every other
 * number is an IEEE-754 value the reference cannot represent losslessly.
 */
export function integerFromNumber(value: number, at: string): bigint {
  if (!Number.isSafeInteger(value)) {
    throw new KernelError(
      "LC_RAW_FLOAT_REJECTED",
      `${at}: raw number ${value} is not a canonical scalar; use an integer (bigint) or lc.decimal`,
    );
  }
  return BigInt(value);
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

/**
 * Enforce the strict LC-C14N-1 value domain over a whole value (P3-C-001).
 *
 * This is the one validator behind `canonicalize`, `semanticHash`,
 * `normalizeValue`, canonical YAML emission and kernel package validation.
 * See the module doc comment for the rejection list.
 */
export function validateCanonicalValue(value: unknown, at = "$"): void {
  validateInner(value, at, new Set<object>());
}

function validateInner(value: unknown, at: string, active: Set<object>): void {
  if (value === null) return;
  const kind = typeof value;
  if (kind === "string") {
    // Lone UTF-16 surrogates are rejected (M34): the Python reference cannot
    // UTF-8-encode them (it raises), while JS would silently hash a
    // well-formed-JSON escape — an acceptance divergence between
    // implementations. A YAML "\ud800" escape can produce one, so this is
    // reachable from parsing. Divergence-by-rejection, per the strict profile.
    if (!(value as string).isWellFormed()) {
      invalid(at, "lone surrogate in string is not a canonical value");
    }
    return;
  }
  if (kind === "boolean" || kind === "bigint") return;
  if (kind === "number") {
    integerFromNumber(value as number, at);
    return;
  }
  if (kind !== "object") {
    invalid(at, `${kind} is not a canonical value`);
  }

  const container = value as object;
  if (active.has(container)) invalid(at, "cyclic value forbidden");
  active.add(container);
  try {
    if (Array.isArray(value)) {
      if (!isLcList(value)) invalid(at, `${describe(container)} is not a canonical list`);
      if (Object.getOwnPropertySymbols(container).length > 0) {
        invalid(at, "symbol-keyed properties are not canonical");
      }
      for (let i = 0; i < value.length; i += 1) {
        const item: unknown = value[i];
        if (!(i in value)) invalid(`${at}[${i}]`, "sparse array hole is not a canonical value");
        if (item === undefined) invalid(`${at}[${i}]`, "undefined is not a canonical value");
        validateInner(item, `${at}[${i}]`, active);
      }
      return;
    }
    if (!isLcRecord(value)) invalid(at, `${describe(container)} is not a canonical map`);
    if (Object.getOwnPropertySymbols(container).length > 0) {
      invalid(at, "symbol-keyed properties are not canonical");
    }
    const record = value as { readonly [key: string]: unknown };
    if (record["$type"] === DECIMAL_TYPE) {
      validateDecimal(value, at);
      return;
    }
    for (const key of Object.keys(record)) {
      if (!key.isWellFormed()) {
        invalid(`${at}.${key}`, "lone surrogate in map key is not a canonical value");
      }
      const child: unknown = record[key];
      if (child === undefined) {
        invalid(`${at}.${key}`, "undefined is not a canonical value");
      }
      validateInner(child, `${at}.${key}`, active);
    }
  } finally {
    active.delete(container);
  }
}

/** JSON string escaping per JSON.stringify (sufficient for compact canonical JSON). */
function canonString(s: string): string {
  return JSON.stringify(s);
}

/**
 * LC-C14N-1 canonical compact JSON of an already-validated value.
 *
 * Both accepted decimal `scale` spellings — plain safe-integer number and
 * `bigint` — render to the same bare digits, which is what makes
 * `semanticHash(v) === semanticHash(normalizeValue(v))` hold for every value
 * in the domain.
 */
function emit(value: LcValue): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return value.toString(10);
    case "number":
      // Validated as a safe integer; rendered exactly like a bigint.
      return BigInt(value).toString(10);
    case "string":
      return canonString(value);
    default:
      break;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => emit(item)).join(",")}]`;
  }
  const record = value as LcRecord;
  const keys = Object.keys(record).sort(compareCodePoints);
  const parts: string[] = [];
  for (const key of keys) {
    parts.push(`${canonString(key)}:${emit(record[key]!)}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * LC-C14N-1 canonical compact JSON of a semantic value:
 * lexicographic map keys, arbitrary-precision integers emitted as bare
 * digits, typed scaled decimals as ordinary maps (their keys sort
 * lexicographically like any map), list order preserved, no whitespace.
 *
 * The value is validated against the strict value domain first, so a cycle,
 * a `Map`, a sparse array or a malformed decimal is a {@link KernelError} and
 * never a host exception or a silently different hash.
 *
 * Object-by-stable-ID and reference ordering (P3-C-003) are graph
 * normalization concerns applied before canonicalization; this function
 * canonicalizes an already-normalized value.
 */
export function canonicalize(value: LcValue): string {
  validateCanonicalValue(value);
  return emit(value);
}

/** SHA-256 over a canonical UTF-8 serialization, "sha256:"-prefixed. */
export function sha256Utf8(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}
