/**
 * The normalized compiler-facing contract over a validated package graph
 * (P3-C-002 compatibility outcome, P3-C-003 normalization).
 *
 * A compiler never sees raw YAML, editor state or source paths. It sees
 * semantic objects whose bodies and extension payloads have been normalized
 * to the exact schema versions the registry supplies, with typed references
 * already resolved to stable IDs, plus the hashes and the diagnostics that
 * explain how the input was reached.
 *
 * The compatibility rules are the executable form of P3-C-002:
 *
 * - an extension the registry can normalize is *validated* and carried in
 *   `extensions`, with an `LC-EXT-MIGRATED` info diagnostic when a migration
 *   chain ran;
 * - an extension the registry cannot supply becomes *opaque*: it is dropped
 *   from the compiler's view and recorded as a namespace, version and payload
 *   hash. Optional → `LC-EXT-OPTIONAL-OPAQUE` warning and the compile
 *   proceeds; required → `LC-EXT-REQUIRED-UNAVAILABLE` error and the compile
 *   is blocked;
 * - an object whose kind version cannot be reached is dropped entirely with
 *   an `LC-KIND-SCHEMA-UNAVAILABLE` error. Its body is never forwarded
 *   unvalidated;
 * - a typed reference whose target is missing (`LC-REF-MISSING`) or of the
 *   wrong kind (`LC-REF-KIND-MISMATCH`) is dropped from `resolvedRefs`, and
 *   blocks unless it is an optional missing target.
 *
 * Blocking is deny-by-default and non-destructive: {@link CompileBlockedError}
 * is raised *after* all diagnostics are collected, and nothing in this module
 * mutates the package, so the canonical source of a package that cannot
 * compile is bit-for-bit preserved (T12, T14, T16).
 *
 * Behaviour-for-behaviour port of `lc_ir.compiler.compile_input` from the
 * accepted P28-A evidence; `raw/compiler_input.json` is the recorded output
 * this module reproduces.
 */
import { canonicalSourceHash } from "./canonical-yaml.js";
import { KernelError, type KernelErrorCode } from "./errors.js";
import {
  ensureValidated,
  objectValue,
  packageValue,
  resolveReferences,
  type ExtensionEnvelope,
  type KernelLifecycle,
  type KernelPackage,
} from "./graph.js";
import { semanticHash } from "./normalize.js";
import {
  isRegistryError,
  migrateExtension,
  migrateKind,
  type ExtensionRegistry,
  type MigrationResult,
} from "./registry.js";
import { compareCodePoints, validateCanonicalValue, type LcRecord, type LcValue } from "./value.js";

/** Version of the compiler input contract this module emits. */
export const COMPILER_CONTRACT_VERSION = "1.0.0";

/** The canonical profile every value in the contract is expressed in. */
export const CANONICAL_PROFILE = "LC-C14N-1";

/** Diagnostic severities, ordered by how much they constrain the outcome. */
export type DiagnosticSeverity = "error" | "warning" | "info";

/** Stable diagnostic identifiers of the compatibility layer (P3-C-002). */
export type DiagnosticCode =
  | "LC-EXT-MIGRATED"
  | "LC-EXT-OPTIONAL-OPAQUE"
  | "LC-EXT-REQUIRED-UNAVAILABLE"
  | "LC-KIND-SCHEMA-UNAVAILABLE"
  | "LC-REF-MISSING"
  | "LC-REF-KIND-MISMATCH";

/** One machine-readable outcome record. Message text is for humans only. */
export type Diagnostic = {
  readonly severity: DiagnosticSeverity;
  readonly code: DiagnosticCode;
  readonly message: string;
  /** Stable ID of the object the diagnostic is about; absent for package-level. */
  readonly objectId?: string;
  /** Extension namespace the diagnostic is about, when there is one. */
  readonly namespace?: string;
  readonly details?: LcRecord;
};

/**
 * An extension the registry could not supply, preserved by identity only.
 *
 * The payload itself is *not* forwarded — an unvalidated payload must never
 * reach a compiler — but its semantic hash is, so a later reader with the
 * plugin installed can prove the data it re-reads is the data that was here.
 */
export type OpaqueExtension = {
  readonly namespace: string;
  readonly version: string;
  readonly required: boolean;
  readonly semanticHash: string;
};

/** A typed reference that resolved cleanly (P3-C-004). */
export type CompiledRef = {
  readonly role: string;
  readonly targetId: string;
  readonly targetKind: string;
  readonly required: boolean;
};

/** A semantic object as a compiler sees it: normalized, resolved, hashed. */
export type CompiledObject = {
  readonly id: string;
  readonly kind: string;
  /** The version the body was normalized *to*, not the version authored. */
  readonly schemaVersion: string;
  readonly name: string;
  readonly module: string;
  readonly lifecycle: KernelLifecycle;
  readonly resolvedRefs: readonly CompiledRef[];
  readonly body: LcRecord;
  readonly extensions: Readonly<Record<string, ExtensionEnvelope>>;
  readonly semanticHash: string;
  /** Source hash of the object *as authored*, before registry normalization. */
  readonly sourceHash: string;
  readonly opaqueOptionalExtensions: readonly OpaqueExtension[];
  readonly appliedMigrations: readonly string[];
};

/** The compiler-facing package header, with normalized extensions. */
export type CompiledPackageHeader = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly extensions: Readonly<Record<string, ExtensionEnvelope>>;
};

/** The normalized compiler contract (`schemas/compiler-input.schema.json`). */
export type CompileInput = {
  readonly contractVersion: string;
  readonly canonicalProfile: string;
  readonly package: CompiledPackageHeader;
  readonly objects: readonly CompiledObject[];
  readonly packageSemanticHash: string;
  readonly packageSourceHash: string;
  readonly opaqueOptionalPackageExtensions: readonly OpaqueExtension[];
  readonly target: LcRecord;
  readonly diagnostics: readonly Diagnostic[];
};

/**
 * Diagnostic identifier → {@link KernelErrorCode} for the outcomes that
 * block. This is the bridge between the reference's diagnostic taxonomy and
 * the kernel's error taxonomy; required-ness is only known here, which is why
 * `LC_REGISTRY_INVALID` is translated at this boundary rather than thrown
 * from the registry.
 */
const BLOCKING_CODES: Readonly<Partial<Record<DiagnosticCode, KernelErrorCode>>> = {
  "LC-EXT-REQUIRED-UNAVAILABLE": "LC_UNKNOWN_REQUIRED_EXTENSION",
  "LC-KIND-SCHEMA-UNAVAILABLE": "LC_UNAVAILABLE_KIND_VERSION",
  "LC-REF-KIND-MISMATCH": "LC_REF_KIND_MISMATCH",
  "LC-REF-MISSING": "LC_REF_MISSING",
};

function blockingCode(diagnostics: readonly Diagnostic[]): KernelErrorCode {
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity !== "error") continue;
    const code = BLOCKING_CODES[diagnostic.code];
    if (code !== undefined) return code;
  }
  // Unreachable: this error is only raised when a blocking diagnostic exists.
  return "LC_ENVELOPE_INVALID";
}

function summarize(diagnostics: readonly Diagnostic[]): string {
  const errors = diagnostics
    .filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`);
  return errors.length > 0 ? errors.join("; ") : "Compilation blocked";
}

/**
 * Compilation is blocked while the canonical source stays preservable
 * (P3-C-002, deny-by-default).
 *
 * ### What `code` means
 *
 * A blocked compile generally has *several* reasons. `KernelError.code` is,
 * by design, exactly one of them: the {@link BLOCKING_CODES} mapping of the
 * **first blocking diagnostic** in the deterministic diagnostic order
 * (package extensions, then objects by stable ID, then each object's
 * references and extensions). It is therefore the *primary failure* — stable
 * for a given package and registry, specific enough to branch on, and never
 * a synthetic "something went wrong" code that would tell a caller nothing.
 *
 * It is deliberately **not** exhaustive, and callers must not read it as
 * "this is the only problem":
 *
 * - {@link blockingCodes} lists every blocking diagnostic identifier, in the
 *   same order — use it to decide whether a fix is complete;
 * - {@link diagnostics} carries the complete picture, warnings and info
 *   records included — use it to report to a human.
 *
 * The single-code and the exhaustive views cannot disagree: `code` is always
 * the mapping of `blockingCodes[0]`.
 */
export class CompileBlockedError extends KernelError {
  readonly diagnostics: readonly Diagnostic[];

  constructor(diagnostics: readonly Diagnostic[]) {
    super(blockingCode(diagnostics), summarize(diagnostics));
    this.name = "CompileBlockedError";
    this.diagnostics = diagnostics;
  }

  /** Every blocking diagnostic identifier, in diagnostic order. */
  get blockingCodes(): readonly DiagnosticCode[] {
    return this.diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map((diagnostic) => diagnostic.code);
  }
}

function diagnostic(
  severity: DiagnosticSeverity,
  code: DiagnosticCode,
  message: string,
  extra: { objectId?: string | undefined; namespace?: string; details?: LcRecord } = {},
): Diagnostic {
  return {
    severity,
    code,
    message,
    ...(extra.objectId === undefined ? {} : { objectId: extra.objectId }),
    ...(extra.namespace === undefined ? {} : { namespace: extra.namespace }),
    ...(extra.details === undefined ? {} : { details: extra.details }),
  };
}

type NormalizedExtensions = {
  readonly validated: Readonly<Record<string, ExtensionEnvelope>>;
  readonly opaque: readonly OpaqueExtension[];
  readonly diagnostics: readonly Diagnostic[];
};

/**
 * Normalize one extension map against the registry (P3-C-002).
 *
 * Namespaces are visited in code-point order so the diagnostic stream is a
 * deterministic function of the graph, not of authoring order.
 */
function normalizeExtensions(
  extensions: Readonly<Record<string, ExtensionEnvelope>>,
  registry: ExtensionRegistry,
  objectId: string | undefined,
): NormalizedExtensions {
  const validated: Record<string, ExtensionEnvelope> = {};
  const opaque: OpaqueExtension[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const namespace of Object.keys(extensions).sort(compareCodePoints)) {
    const envelope = extensions[namespace]!;
    try {
      const migrated = migrateExtension(registry, namespace, envelope.version, envelope.data);
      validated[namespace] = {
        version: migrated.version,
        required: envelope.required,
        data: migrated.data,
      };
      if (migrated.migrations.length > 0) {
        diagnostics.push(
          diagnostic(
            "info",
            "LC-EXT-MIGRATED",
            `Extension ${namespace} migrated ${envelope.version}->${migrated.version}`,
            {
              objectId,
              namespace,
              details: { migrations: [...migrated.migrations] },
            },
          ),
        );
      }
    } catch (error) {
      if (!isRegistryError(error)) throw error;
      opaque.push({
        namespace,
        version: envelope.version,
        required: envelope.required,
        semanticHash: semanticHash(envelope.data),
      });
      diagnostics.push(
        diagnostic(
          envelope.required ? "error" : "warning",
          envelope.required ? "LC-EXT-REQUIRED-UNAVAILABLE" : "LC-EXT-OPTIONAL-OPAQUE",
          error.message,
          { objectId, namespace },
        ),
      );
    }
  }
  return { validated, opaque, diagnostics };
}

function extensionsValue(
  extensions: Readonly<Record<string, ExtensionEnvelope>>,
): LcValue {
  const out: Record<string, LcValue> = {};
  for (const [namespace, envelope] of Object.entries(extensions)) {
    out[namespace] = {
      version: envelope.version,
      required: envelope.required,
      data: envelope.data,
    };
  }
  return out;
}

function refValue(ref: CompiledRef): LcValue {
  return {
    role: ref.role,
    targetId: ref.targetId,
    targetKind: ref.targetKind,
    required: ref.required,
  };
}

function opaqueValue(item: OpaqueExtension): LcValue {
  return {
    namespace: item.namespace,
    version: item.version,
    required: item.required,
    semanticHash: item.semanticHash,
  };
}

function diagnosticValue(item: Diagnostic): LcValue {
  return {
    severity: item.severity,
    code: item.code,
    message: item.message,
    ...(item.objectId === undefined ? {} : { objectId: item.objectId }),
    ...(item.namespace === undefined ? {} : { namespace: item.namespace }),
    ...(item.details === undefined ? {} : { details: item.details }),
  };
}

/**
 * The semantic core of a compiled object: everything that is meaning, and
 * nothing that is bookkeeping.
 */
type CompiledCore = Pick<
  CompiledObject,
  | "id"
  | "kind"
  | "schemaVersion"
  | "name"
  | "module"
  | "lifecycle"
  | "resolvedRefs"
  | "body"
  | "extensions"
>;

/**
 * The value a compiled object's `semanticHash` is taken over. Deliberately
 * excludes the hashes themselves and the opaque bookkeeping, so the hash is
 * the identity of the *meaning* handed to the compiler.
 */
function compiledSemanticValue(object: CompiledCore): LcValue {
  return {
    id: object.id,
    kind: object.kind,
    schemaVersion: object.schemaVersion,
    name: object.name,
    module: object.module,
    lifecycle: object.lifecycle,
    resolvedRefs: object.resolvedRefs.map(refValue),
    body: object.body,
    extensions: extensionsValue(object.extensions),
  };
}

/** The canonical value of a compiled object, hashes and all. */
function compiledObjectValue(object: CompiledObject): LcValue {
  const core = compiledSemanticValue(object) as LcRecord;
  return {
    ...core,
    semanticHash: object.semanticHash,
    sourceHash: object.sourceHash,
    opaqueOptionalExtensions: object.opaqueOptionalExtensions.map(opaqueValue),
    appliedMigrations: [...object.appliedMigrations],
  };
}

/**
 * Project a compile input into the LC-C14N-1 value domain, ready for
 * canonical serialization, hashing or transport. Mirrors
 * {@link packageValue} for the kernel graph.
 */
export function compileInputValue(input: CompileInput): LcValue {
  return {
    contractVersion: input.contractVersion,
    canonicalProfile: input.canonicalProfile,
    package: {
      id: input.package.id,
      name: input.package.name,
      version: input.package.version,
      extensions: extensionsValue(input.package.extensions),
    },
    objects: input.objects.map(compiledObjectValue),
    packageSemanticHash: input.packageSemanticHash,
    packageSourceHash: input.packageSourceHash,
    opaqueOptionalPackageExtensions: input.opaqueOptionalPackageExtensions.map(opaqueValue),
    target: input.target,
    diagnostics: input.diagnostics.map(diagnosticValue),
  };
}

const optionalOnly = (items: readonly OpaqueExtension[]): OpaqueExtension[] =>
  items.filter((item) => !item.required);

/**
 * Build the normalized compiler input for a package (P3-C-002, T19).
 *
 * The package is fully kernel-validated first, so an unvalidated graph can
 * never be compiled, and `target` must itself be a canonical value — a build
 * target is data, not an escape hatch for host objects.
 *
 * Throws {@link CompileBlockedError} when any diagnostic is an error. The
 * package is never modified, so its canonical source and hashes are identical
 * before and after a blocked compile.
 */
export function buildCompileInput(
  pkg: KernelPackage,
  registry: ExtensionRegistry,
  target: LcRecord,
): CompileInput {
  const validated = ensureValidated(pkg);
  validateCanonicalValue(target, "$.target");

  const diagnostics: Diagnostic[] = [];
  const packageExtensions = normalizeExtensions(
    validated.package.extensions,
    registry,
    undefined,
  );
  diagnostics.push(...packageExtensions.diagnostics);

  const resolved = resolveReferences(validated);
  const objects: CompiledObject[] = [];
  const ordered = [...validated.objects].sort((a, b) => compareCodePoints(a.id, b.id));

  for (const object of ordered) {
    let migrated: MigrationResult;
    try {
      migrated = migrateKind(registry, object.kind, object.schemaVersion, object.body);
    } catch (error) {
      if (!isRegistryError(error)) throw error;
      diagnostics.push(
        diagnostic("error", "LC-KIND-SCHEMA-UNAVAILABLE", error.message, {
          objectId: object.id,
        }),
      );
      // The source layer retains the body. An unvalidated body is
      // intentionally never passed to a downstream compiler.
      continue;
    }

    const resolvedRefs: CompiledRef[] = [];
    for (const ref of resolved.get(object.id) ?? []) {
      if (ref.status === "missing") {
        diagnostics.push(
          diagnostic(
            ref.required ? "error" : "warning",
            "LC-REF-MISSING",
            `Reference ${ref.role} targets missing stable ID ${ref.targetId}`,
            { objectId: object.id },
          ),
        );
        continue;
      }
      if (ref.status === "kind-mismatch") {
        diagnostics.push(
          diagnostic(
            "error",
            "LC-REF-KIND-MISMATCH",
            `Reference ${ref.role} expected ${ref.expectedKind} but resolved ` +
              `${String(ref.targetKind)}`,
            { objectId: object.id, details: { targetId: ref.targetId } },
          ),
        );
        continue;
      }
      resolvedRefs.push({
        role: ref.role,
        targetId: ref.targetId,
        targetKind: ref.targetKind!,
        required: ref.required,
      });
    }

    const extensions = normalizeExtensions(object.extensions, registry, object.id);
    diagnostics.push(...extensions.diagnostics);

    const core: CompiledCore = {
      id: object.id,
      kind: object.kind,
      schemaVersion: migrated.version,
      name: object.name,
      module: object.module,
      lifecycle: object.lifecycle,
      resolvedRefs,
      body: migrated.data,
      extensions: extensions.validated,
    };
    objects.push({
      ...core,
      semanticHash: semanticHash(compiledSemanticValue(core)),
      sourceHash: canonicalSourceHash(objectValue(object)),
      opaqueOptionalExtensions: optionalOnly(extensions.opaque),
      appliedMigrations: migrated.migrations,
    });
  }

  if (diagnostics.some((item) => item.severity === "error")) {
    throw new CompileBlockedError(diagnostics);
  }

  const header: CompiledPackageHeader = {
    id: validated.package.id,
    name: validated.package.name,
    version: validated.package.version,
    extensions: packageExtensions.validated,
  };
  const packageSemantic: LcValue = {
    irVersion: validated.irVersion,
    package: {
      id: header.id,
      name: header.name,
      version: header.version,
      extensions: extensionsValue(header.extensions),
    },
    objects: objects.map(compiledObjectValue),
  };
  return {
    contractVersion: COMPILER_CONTRACT_VERSION,
    canonicalProfile: CANONICAL_PROFILE,
    package: header,
    objects,
    packageSemanticHash: semanticHash(packageSemantic),
    packageSourceHash: canonicalSourceHash(packageValue(validated)),
    opaqueOptionalPackageExtensions: optionalOnly(packageExtensions.opaque),
    target,
    diagnostics,
  };
}
