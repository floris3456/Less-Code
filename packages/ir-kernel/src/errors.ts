/**
 * Typed failure modes of the IR kernel (P3-C-001..004).
 *
 * Every rejection carries a stable machine-readable code so that callers
 * (editor, compiler, plugin host) can branch on the failure without parsing
 * message text. Codes are additive: existing codes never change meaning.
 *
 * The compatibility layer (P3-C-002) adds two codes, each mirroring a
 * distinct failure mode of the P28-A reference implementation:
 *
 * - `LC_REF_MISSING` — a *required* typed reference whose stable ID is not in
 *   the package. The reference has a dedicated `LC-REF-MISSING` diagnostic,
 *   separate from `LC-REF-KIND-MISMATCH`, and collapsing the two would make
 *   "target absent" indistinguishable from "target has the wrong type".
 * - `LC_REGISTRY_INVALID` — an invalid registry operation (bad namespace or
 *   version, conflicting registration, unavailable schema, unreachable or
 *   ambiguous migration path, schema validation failure). This mirrors the
 *   reference `RegistryError`; the compatibility layer translates it into the
 *   required/optional-aware outcome codes
 *   (`LC_UNKNOWN_REQUIRED_EXTENSION`, `LC_UNAVAILABLE_KIND_VERSION`) at the
 *   compile boundary, which is the only place required-ness is known.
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
  | "LC_REF_MISSING"
  | "LC_UNAVAILABLE_KIND_VERSION"
  | "LC_REGISTRY_INVALID"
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
