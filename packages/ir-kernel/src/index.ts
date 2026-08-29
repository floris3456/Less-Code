/**
 * @lesscode/ir-kernel — canonical IR envelope, extensions, LC-C14N-1.
 *
 * Implements contracts P3-C-001..004 of the accepted Phase 3 executable
 * architecture (release Phase_03_2026-08-19). The test suite encodes the
 * P28-A closure cases; nothing here may weaken a case to pass it.
 *
 * LC-C14N-1 profile (P28-A canonical_profile, evidence-pinned):
 * - allowed scalars: null, boolean, arbitrary-precision integer, Unicode
 *   string; raw floats are rejected
 * - business decimals: {"$type":"lc.decimal","coefficient":"<int>","scale":n}
 * - map ordering: lexicographic by key (code-unit order)
 * - semantic hash: SHA-256 over canonical compact JSON, "sha256:" prefixed
 * - presentation metadata (comments, formatting, aliases, file paths) is
 *   non-semantic
 */
import { createHash } from "node:crypto";
import { parseAllDocuments } from "yaml";

/** Canonical scalar values under LC-C14N-1. Raw floats are rejected. */
export type LcScalar = null | boolean | bigint | string | LcDecimal;

/**
 * Typed scaled decimal — the only representation of fractional business
 * numbers. {"$type":"lc.decimal","coefficient":"100000","scale":2}
 * represents exactly 1000.00 and preserves declared scale.
 */
export interface LcDecimal {
  readonly $type: "lc.decimal";
  /** Arbitrary-precision integer coefficient as a decimal string. */
  readonly coefficient: string;
  /** Non-negative declared scale. */
  readonly scale: number;
}

export type LcValue = LcScalar | LcValue[] | { readonly [key: string]: LcValue };

/** Minimal stable envelope carried by every package and semantic object (P3-C-001). */
export interface ObjectEnvelope {
  readonly apiVersion: string;
  /** Namespaced kind, e.g. "lesscode.dev/DomainType". */
  readonly kind: string;
  readonly metadata: {
    /** Immutable stable object ID (UUIDv7). Never derived from paths or names. */
    readonly id: string;
    readonly name?: string;
    readonly namespace?: string;
  };
  readonly spec: LcValue;
}

/** Registered extension declaration (P3-C-002). */
export interface ExtensionDeclaration {
  /** Reverse-DNS namespace of the owning extension. */
  readonly namespace: string;
  /** Exact semantic version of the extension schema. */
  readonly schemaVersion: string;
  readonly required: boolean;
}

export type KernelErrorCode =
  | "LC_PARSE_ERROR"
  | "LC_DUPLICATE_KEY"
  | "LC_RAW_FLOAT_REJECTED"
  | "LC_ENVELOPE_INVALID"
  | "LC_UNKNOWN_REQUIRED_EXTENSION"
  | "LC_NAMESPACE_COLLISION"
  | "LC_REF_KIND_MISMATCH"
  | "LC_UNAVAILABLE_KIND_VERSION"
  | "LC_NOT_IMPLEMENTED";

export class KernelError extends Error {
  constructor(
    readonly code: KernelErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "KernelError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLcDecimal(v: unknown): v is LcDecimal {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    (v as Record<string, unknown>)["$type"] === "lc.decimal" &&
    typeof (v as Record<string, unknown>)["coefficient"] === "string" &&
    /^-?\d+$/.test((v as Record<string, unknown>)["coefficient"] as string) &&
    typeof (v as Record<string, unknown>)["scale"] === "number" &&
    Number.isInteger((v as Record<string, unknown>)["scale"]) &&
    ((v as Record<string, unknown>)["scale"] as number) >= 0
  );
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
  const record = value as { readonly [key: string]: LcValue };
  const keys = Object.keys(record).sort();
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

/** SHA-256 over the exact source bytes provided (deterministic re-emission TBD with sharding, P3-C-004). */
export function sourceHash(sourceBytes: Uint8Array | string): string {
  return `sha256:${createHash("sha256").update(sourceBytes).digest("hex")}`;
}

/**
 * Convert a parsed YAML value into an LcValue, enforcing LC-C14N-1 scalar
 * rules: floats are rejected; integers arrive as bigint (parser is
 * configured with intAsBigInt).
 */
function toLcValue(v: unknown, path: string): LcValue {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case "boolean":
    case "bigint":
    case "string":
      return v;
    case "number":
      if (Number.isInteger(v)) return BigInt(v);
      throw new KernelError(
        "LC_RAW_FLOAT_REJECTED",
        `raw floating-point value ${v} at ${path}; use a typed scaled decimal ({"$type":"lc.decimal",...})`,
      );
    case "object":
      break;
    default:
      throw new KernelError("LC_PARSE_ERROR", `unsupported YAML value at ${path}`);
  }
  if (Array.isArray(v)) {
    return v.map((item, i) => toLcValue(item, `${path}[${i}]`));
  }
  const out: Record<string, LcValue> = {};
  for (const [key, val] of Object.entries(v as Record<string, unknown>)) {
    out[key] = toLcValue(val, `${path}.${key}`);
  }
  // Decimal maps keep their scale as a JS number for ergonomic typing.
  if (out["$type"] === "lc.decimal" && typeof (v as Record<string, unknown>)["scale"] === "number") {
    (out as Record<string, unknown>)["scale"] = (v as Record<string, unknown>)["scale"];
  }
  return out;
}

function validateEnvelope(raw: LcValue, docIndex: number): ObjectEnvelope {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex} is not a mapping`);
  }
  const doc = raw as { readonly [key: string]: LcValue };
  const apiVersion = doc["apiVersion"];
  const kind = doc["kind"];
  const metadata = doc["metadata"];
  const spec = doc["spec"];
  if (typeof apiVersion !== "string" || apiVersion.length === 0) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: apiVersion missing`);
  }
  if (typeof kind !== "string" || kind.length === 0) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: kind missing`);
  }
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: metadata missing`);
  }
  const md = metadata as { readonly [key: string]: LcValue };
  const id = md["id"];
  if (typeof id !== "string" || !UUID_RE.test(id)) {
    throw new KernelError(
      "LC_ENVELOPE_INVALID",
      `document ${docIndex}: metadata.id must be a UUID (stable object identity, P3-C-001)`,
    );
  }
  if (spec === undefined) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: spec missing`);
  }
  const name = md["name"];
  const namespace = md["namespace"];
  return {
    apiVersion,
    kind,
    metadata: {
      id,
      ...(typeof name === "string" ? { name } : {}),
      ...(typeof namespace === "string" ? { namespace } : {}),
    },
    spec,
  };
}

/**
 * Parse canonical YAML source into validated envelopes.
 * Rejects duplicate YAML keys (P40-B mutation case), raw floats, and
 * malformed envelopes. Supports multi-document sources.
 */
export function parsePackage(source: string): ObjectEnvelope[] {
  const docs = parseAllDocuments(source, { intAsBigInt: true, uniqueKeys: true });
  if (docs.length === 0) {
    throw new KernelError("LC_PARSE_ERROR", "source contains no YAML documents");
  }
  const envelopes: ObjectEnvelope[] = [];
  docs.forEach((doc, i) => {
    for (const err of doc.errors) {
      if (/unique|duplicate/i.test(err.message)) {
        throw new KernelError("LC_DUPLICATE_KEY", `document ${i}: ${err.message}`);
      }
      throw new KernelError("LC_PARSE_ERROR", `document ${i}: ${err.message}`);
    }
    const js: unknown = doc.toJS();
    if (js === null || js === undefined) return; // empty document — skip
    envelopes.push(validateEnvelope(toLcValue(js, `doc[${i}]`), i));
  });
  if (envelopes.length === 0) {
    throw new KernelError("LC_PARSE_ERROR", "source contains no envelopes");
  }
  return envelopes;
}
