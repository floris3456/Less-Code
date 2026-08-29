/**
 * Typed failure modes of the IR kernel (P3-C-001..004).
 *
 * Every rejection carries a stable machine-readable code so that callers
 * (editor, compiler, plugin host) can branch on the failure without parsing
 * message text. Codes are additive: existing codes never change meaning.
 */

export type KernelErrorCode =
  | "LC_PARSE_ERROR"
  | "LC_DUPLICATE_KEY"
  | "LC_RAW_FLOAT_REJECTED"
  | "LC_ENVELOPE_INVALID"
  | "LC_SOURCE_NOT_FOUND"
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
