/**
 * @lesscode/ir-kernel — canonical IR envelope, extensions, LC-C14N-1.
 *
 * Implements contracts P3-C-001..004 of the accepted Phase 3 executable
 * architecture (release Phase_03_2026-08-19). The test suite encodes the
 * P28-A closure cases; nothing here may weaken a case to pass it.
 *
 * Layering:
 * - `value` — the LC-C14N-1 value domain, its single strict validator, and
 *   canonical JSON / semantic hash
 * - `normalize` — graph normalization of canonical values (P3-C-003)
 * - `yaml-profile` — the strict canonical-YAML reader profile (fail-closed
 *   divergence-by-rejection against the more permissive PyYAML reference)
 * - `canonical-yaml` — deterministic canonical re-emission and source hash
 * - `graph` — the stable kernel envelope and the package graph
 * - `source-tree` — layout-independent multi-file assembly (P3-C-004)
 *
 * Every public entry point that hashes, canonicalizes, normalizes, emits or
 * validates runs the strict value-domain validator first, and every package
 * hash runs full kernel validation first, so no unvalidated graph can reach a
 * recorded hash.
 */
export { KernelError, type KernelErrorCode } from "./errors.js";
export {
  canonicalize,
  compareCodePoints,
  isLcDecimal,
  isLcRecord,
  validateCanonicalValue,
  type LcDecimal,
  type LcRecord,
  type LcScalar,
  type LcValue,
} from "./value.js";
export { normalizeValue, semanticHash } from "./normalize.js";
export {
  canonicalSourceHash,
  canonicalYaml,
  canonicalYamlBytes,
  sha256Bytes,
} from "./canonical-yaml.js";
export {
  IR_VERSION,
  LIFECYCLES,
  canonicalPackageYaml,
  findObject,
  normalizePackage,
  packageSemanticHash,
  packageSourceHash,
  packageValue,
  parseCanonicalYaml,
  parseKernelPackage,
  resolveReferences,
  toKernelPackage,
  type ExtensionEnvelope,
  type KernelLifecycle,
  type KernelObject,
  type KernelPackage,
  type KernelRef,
  type PackageHeader,
  type ResolvedRef,
  type ValidatedKernelPackage,
} from "./graph.js";
export { loadSourceTree } from "./source-tree.js";
