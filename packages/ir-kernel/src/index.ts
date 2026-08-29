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
 * - `json-schema` — the fail-closed JSON Schema subset the registry enforces
 * - `registry` — namespaces, exact schema versions and explicit migration
 *   edges as an immutable value (P3-C-002)
 * - `compiler` — the normalized compiler contract and the compatibility
 *   outcome of a package against a registry (P3-C-002)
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
  ensureValidated,
  findObject,
  isBlockingRef,
  normalizePackage,
  objectValue,
  packageSemanticHash,
  packageSourceHash,
  packageValue,
  parseCanonicalYaml,
  parseKernelPackage,
  resolveReferences,
  toKernelPackage,
  validateReferences,
  type ExtensionEnvelope,
  type KernelLifecycle,
  type KernelObject,
  type KernelPackage,
  type KernelRef,
  type PackageHeader,
  type RefStatus,
  type ResolvedRef,
  type ValidatedKernelPackage,
} from "./graph.js";
export { loadSourceTree } from "./source-tree.js";
export { assertSupportedSchema, schemaErrors } from "./json-schema.js";
export {
  buildDefaultRegistry,
  claimNamespace,
  currentExtensionVersion,
  currentKindVersion,
  emptyRegistry,
  hasExtension,
  hasKind,
  isRegistryError,
  migrateExtension,
  migrateKind,
  namespaceForKind,
  registerExtension,
  registerKind,
  registerMigration,
  validateExtension,
  validateKind,
  withoutNamespace,
  type ExtensionRegistry,
  type Migration,
  type MigrationRegistration,
  type MigrationResult,
  type NamespaceClaim,
  type RegisteredMigration,
  type RegisteredSchema,
  type SchemaLoader,
  type SchemaOwner,
  type SchemaRegistration,
} from "./registry.js";
export {
  CANONICAL_PROFILE,
  COMPILER_CONTRACT_VERSION,
  CompileBlockedError,
  buildCompileInput,
  compileInputValue,
  type CompileInput,
  type CompiledObject,
  type CompiledPackageHeader,
  type CompiledRef,
  type Diagnostic,
  type DiagnosticCode,
  type DiagnosticSeverity,
  type OpaqueExtension,
} from "./compiler.js";
