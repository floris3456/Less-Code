/**
 * @lesscode/ir-kernel — canonical IR envelope, extensions, LC-C14N-1.
 *
 * Implements contracts P3-C-001..004 of the accepted Phase 3 executable
 * architecture (release Phase_03_2026-08-19). The test suite encodes the
 * P28-A closure cases; nothing here may weaken a case to pass it.
 */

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

export class KernelError extends Error {
  constructor(
    readonly code:
      | "LC_PARSE_ERROR"
      | "LC_DUPLICATE_KEY"
      | "LC_RAW_FLOAT_REJECTED"
      | "LC_UNKNOWN_REQUIRED_EXTENSION"
      | "LC_NAMESPACE_COLLISION"
      | "LC_REF_KIND_MISMATCH"
      | "LC_UNAVAILABLE_KIND_VERSION"
      | "LC_NOT_IMPLEMENTED",
    message: string,
  ) {
    super(message);
    this.name = "KernelError";
  }
}

/**
 * Parse canonical YAML source into a validated envelope graph.
 * Must reject duplicate YAML keys (P40-B mutation case) and raw floats.
 */
export function parsePackage(_source: string): ObjectEnvelope[] {
  throw new KernelError("LC_NOT_IMPLEMENTED", "parsePackage not implemented");
}

/**
 * LC-C14N-1 canonical compact JSON of a semantic value:
 * lexicographic map keys, objects ordered by stable ID, references ordered by
 * (role, target, expectedKind, required), other lists preserved, presentation
 * metadata excluded.
 */
export function canonicalize(_value: LcValue): string {
  throw new KernelError("LC_NOT_IMPLEMENTED", "canonicalize not implemented");
}

/** SHA-256 over LC-C14N-1 canonical compact JSON. */
export function semanticHash(_value: LcValue): string {
  throw new KernelError("LC_NOT_IMPLEMENTED", "semanticHash not implemented");
}

/** SHA-256 over deterministically re-emitted canonical YAML bytes. */
export function sourceHash(_envelopes: ObjectEnvelope[]): string {
  throw new KernelError("LC_NOT_IMPLEMENTED", "sourceHash not implemented");
}
