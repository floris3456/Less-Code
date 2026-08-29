/**
 * P28-A closure cases for the extension registry and compatibility layer
 * (P3-C-002), plus the normalized compiler contract (T19) and the shared
 * fixture's coverage obligation (T20).
 *
 * These are cases T08–T16, T19 and T20 of Phase 3 run P28-A
 * (Less_Code_Research_Phase_03_P28A_IR_Kernel_Closure_2026-08-17.xlsx),
 * re-run against the recorded evidence in `test/fixtures/p28a/`.
 *
 * Every expected outcome is *loaded* from a recorded artefact —
 * `raw/compatibility_results.json` for the compatibility matrix,
 * `raw/compiler_input.json` for the compiler contract,
 * `raw/fixture_inventory.json` and `fixtures/stable-ids.json` for the shared
 * fixture — rather than re-derived here. Fixtures are immutable acceptance
 * criteria: if a case fails, the kernel is wrong, not the vector.
 */
import { describe, expect, it } from "vitest";

import {
  CompileBlockedError,
  buildCompileInput,
  canonicalPackageYaml,
  claimNamespace,
  compileInputValue,
  currentExtensionVersion,
  currentKindVersion,
  emptyRegistry,
  hasExtension,
  hasKind,
  loadSourceTree,
  migrateExtension,
  packageSourceHash,
  parseKernelPackage,
  registerExtension,
  registerMigration,
  resolveReferences,
  schemaErrors,
  sha256Bytes,
  validateReferences,
  withoutNamespace,
  type Diagnostic,
  type ExtensionRegistry,
  type KernelPackage,
  type LcRecord,
} from "../src/index.ts";
import {
  REFERENCE_TARGET,
  SOURCE_TREE,
  TEST_TARGET,
  compatibilityPackage,
  fullPackage,
  objectById,
  readEvidence,
  readJson,
  referenceRegistry,
  walkKeys,
  withObject,
} from "./support/p28a.ts";
import { pythonJson } from "./support/python-json.ts";

/** One recorded diagnostic from `raw/compatibility_results.json`. */
type RecordedDiagnostic = {
  code: string;
  message: string;
  severity: string;
  objectId?: string;
  namespace?: string;
};

/** raw/compatibility_results.json — the recorded compatibility matrix. */
const compatibility = readJson<{
  newReaderOldWriter: {
    appliedMigrations: string[];
    authentication: string;
    compileStatus: string;
    normalizedKindVersion: string;
  };
  oldReaderNewWriterKind: {
    compileStatus: string;
    diagnostics: RecordedDiagnostic[];
    sourcePreserved: boolean;
  };
  oldReaderNewWriterOptional: {
    compileStatus: string;
    diagnostics: RecordedDiagnostic[];
    sourcePreserved: boolean;
  };
  oldReaderNewWriterRequired: {
    compileStatus: string;
    diagnostics: RecordedDiagnostic[];
    sourcePreserved: boolean;
  };
  pluginUninstall: {
    canonicalIrUnchanged: boolean;
    compileStatus: string;
    optionalWarnings: number;
    requiredErrors: number;
  };
}>("raw/compatibility_results.json");

/** raw/compiler_input.json — the recorded normalized compiler contract. */
const recordedCompilerInput = readJson<{
  diagnostics: RecordedDiagnostic[];
  objects: {
    id: string;
    schemaVersion: string;
    appliedMigrations: string[];
    opaqueOptionalExtensions: { namespace: string; version: string; semanticHash: string }[];
  }[];
  packageSemanticHash: string;
  packageSourceHash: string;
}>("raw/compiler_input.json");

/** raw/canonical_hashes.json — the recorded canonical vectors. */
const hashes = readJson<{ packageSourceHash: string }>("raw/canonical_hashes.json");

/** raw/fixture_inventory.json — the recorded object inventory of the fixture. */
const inventory = readJson<{
  objectCount: number;
  objects: { id: string; kind: string; module: string; name: string }[];
}>("raw/fixture_inventory.json");

/** fixtures/stable-ids.json — the recorded stable IDs of the shared fixture. */
const stableIds = readJson<Record<string, string>>("fixtures/stable-ids.json");

const REQUEST = stableIds["request"]!;
const VENDOR = stableIds["vendor"]!;
const USER = stableIds["user"]!;
const NOTE = stableIds["note"]!;
const CONNECTOR = stableIds["connector"]!;
const VENDOR_ROLE = "io.lesscode.procurement:vendor";
const AUDIT = "io.lesscode.audit";

const kernelError = (code: string) => expect.objectContaining({ code });

/** The SHA-256 digest PROVENANCE.md records for one evidence artefact. */
function recordedDigest(relative: string): string {
  const line = new RegExp(
    `\`([0-9a-f]{64})\`\\s+\`${relative.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\``,
  ).exec(readEvidence("PROVENANCE.md"));
  if (line === null) throw new Error(`PROVENANCE.md records no digest for ${relative}`);
  return line[1]!;
}

/** The compile input, or the CompileBlockedError it raised. */
function blocked(pkg: KernelPackage, registry: ExtensionRegistry): CompileBlockedError {
  try {
    buildCompileInput(pkg, registry, TEST_TARGET);
  } catch (error) {
    if (error instanceof CompileBlockedError) return error;
    throw error;
  }
  return expect.unreachable("compilation was expected to be blocked");
}

/** Assert a recorded diagnostic is reproduced exactly once, field for field. */
function expectRecorded(
  diagnostics: readonly Diagnostic[],
  recorded: RecordedDiagnostic,
): void {
  const matches = diagnostics.filter(
    (item) =>
      item.code === recorded.code &&
      item.objectId === recorded.objectId &&
      item.namespace === recorded.namespace,
  );
  expect(matches, JSON.stringify(recorded)).toHaveLength(1);
  expect(matches[0]!.severity).toBe(recorded.severity);
  expect(matches[0]!.message).toBe(recorded.message);
}

describe("P28-A closure cases — extension registry and compatibility (P3-C-002)", () => {
  // T08
  it("T08 typed reference kind mismatch blocks compile", () => {
    const pkg = fullPackage();
    const before = canonicalPackageYaml(pkg);
    const mismatched = withObject(pkg, REQUEST, (object) => ({
      ...object,
      refs: object.refs.map((ref) =>
        ref.role === VENDOR_ROLE ? { ...ref, expectedKind: "io.lesscode.domain/User" } : ref,
      ),
    }));

    // The resolution surface itself expresses the mismatch (F8): the edge
    // still resolves by stable ID, and the declared kind travels with it.
    const ref = resolveReferences(mismatched)
      .get(REQUEST)!
      .find((item) => item.role === VENDOR_ROLE)!;
    expect(ref.targetId).toBe(VENDOR);
    expect(ref.expectedKind).toBe("io.lesscode.domain/User");
    expect(ref.targetKind).toBe("io.lesscode.domain/Vendor");
    expect(ref.status).toBe("kind-mismatch");

    // The fail-closed form refuses to hand that graph on...
    expect(() => validateReferences(mismatched)).toThrowError(
      kernelError("LC_REF_KIND_MISMATCH"),
    );

    // ...and so does the compiler contract, with the reference's diagnostic.
    const error = blocked(mismatched, referenceRegistry());
    expect(error.blockingCodes).toContain("LC-REF-KIND-MISMATCH");
    expect(error.code).toBe("LC_REF_KIND_MISMATCH");
    const mismatch = error.diagnostics.find((item) => item.code === "LC-REF-KIND-MISMATCH")!;
    expect(mismatch).toMatchObject({
      severity: "error",
      objectId: REQUEST,
      details: { targetId: VENDOR },
    });
    expect(mismatch.message).toBe(
      `Reference ${VENDOR_ROLE} expected io.lesscode.domain/User but resolved ` +
        "io.lesscode.domain/Vendor",
    );

    // Blocking is non-destructive: the unmutated package still compiles and
    // the mutated one is still readable and re-emittable.
    expect(canonicalPackageYaml(pkg)).toBe(before);
    expect(() => canonicalPackageYaml(mismatched)).not.toThrow();
  });

  // T09
  it("T09 unknown extension is preserved losslessly", () => {
    const pkg = fullPackage();
    const before = objectById(pkg, NOTE).extensions["com.acme.future"]!;

    // The unknown optional extension is opaque to this reader: no schema, no
    // migration edge, nothing but bytes it must not lose.
    const registry = referenceRegistry();
    expect(currentExtensionVersion(registry, "com.acme.future")).toBeUndefined();

    // parse -> normalize -> emit -> parse is lossless, including the declared
    // scale of a decimal nested inside the unknown payload.
    const roundTripped = parseKernelPackage(canonicalPackageYaml(pkg));
    const after = objectById(roundTripped, NOTE).extensions["com.acme.future"]!;
    expect(after).toEqual(before);
    expect(after.version).toBe("9.4.0");
    expect(after.required).toBe(false);
    expect((after.data["nested"] as LcRecord)["threshold"]).toEqual({
      $type: "lc.decimal",
      coefficient: "1250",
      scale: 4n,
    });
    expect((after.data["nested"] as LcRecord)["labels"]).toEqual(["alpha", "βeta"]);

    // A package carrying an unknown optional extension still has a stable
    // canonical hash — the recorded one.
    expect(packageSourceHash(pkg)).toBe(hashes.packageSourceHash);
    expect(packageSourceHash(roundTripped)).toBe(hashes.packageSourceHash);

    // Compilation proceeds, and the payload survives by identity: the
    // recorded semantic hash of the opaque data is reproduced exactly.
    const input = buildCompileInput(pkg, registry, REFERENCE_TARGET);
    const note = input.objects.find((object) => object.id === NOTE)!;
    const recorded = recordedCompilerInput.objects.find((object) => object.id === NOTE)!;
    expect(note.opaqueOptionalExtensions).toEqual(
      recorded.opaqueOptionalExtensions.map((item) => ({ ...item, required: false })),
    );
    expect(note.extensions["com.acme.future"]).toBeUndefined();
  });

  // T10
  it("T10 namespace collision is rejected", () => {
    const registry = referenceRegistry();

    // A namespace already claimed by the reference owner cannot be re-claimed
    // by anyone else, whatever they call themselves.
    expect(() =>
      claimNamespace(registry, AUDIT, {
        uri: "https://evil.example/plugin",
        key: "sha256:different-owner",
      }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));

    // A partial match is still a collision: both fields identify the owner.
    const owner = registry.claims.get(AUDIT)!.owner;
    expect(() =>
      claimNamespace(registry, AUDIT, { uri: owner.uri, key: "sha256:different-owner" }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));

    // Re-claiming with the identical owner is idempotent, not a collision.
    expect(claimNamespace(registry, AUDIT, owner)).toBe(registry);

    // A malformed namespace is refused before ownership is even considered.
    expect(() => claimNamespace(registry, "NotReverseDns", owner)).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );
  });

  // T11
  it("T11 old reader / new writer: optional extension is opaque", () => {
    const recorded = compatibility.oldReaderNewWriterOptional;
    const pkg = compatibilityPackage("old-reader_new-writer_optional-extension");
    const before = canonicalPackageYaml(pkg);

    expect(recorded.compileStatus).toBe("SUCCESS_WITH_WARNING");
    const input = buildCompileInput(pkg, referenceRegistry(), TEST_TARGET);
    for (const diagnostic of recorded.diagnostics) expectRecorded(input.diagnostics, diagnostic);
    expect(input.diagnostics.some((item) => item.severity === "error")).toBe(false);

    // The unknown optional payload is dropped from the compiler's view and
    // preserved by identity on the object that carried it.
    const request = input.objects.find((object) => object.id === REQUEST)!;
    expect(request.opaqueOptionalExtensions.map((item) => item.namespace)).toContain(
      "org.example.newfeature",
    );
    expect(request.extensions["org.example.newfeature"]).toBeUndefined();

    // The source is untouched by a compile that only warned.
    expect(recorded.sourcePreserved).toBe(true);
    expect(canonicalPackageYaml(pkg)).toBe(before);
  });

  // T12
  it("T12 old reader / new writer: required extension blocks", () => {
    const recorded = compatibility.oldReaderNewWriterRequired;
    const pkg = compatibilityPackage("old-reader_new-writer_required-extension");
    const before = canonicalPackageYaml(pkg);

    expect(recorded.compileStatus).toBe("BLOCKED_SAFE");
    const error = blocked(pkg, referenceRegistry());
    for (const diagnostic of recorded.diagnostics) expectRecorded(error.diagnostics, diagnostic);
    expect(error.code).toBe("LC_UNKNOWN_REQUIRED_EXTENSION");

    // Blocked, not damaged: the canonical source is byte-identical after the
    // refusal, and the package still parses.
    expect(recorded.sourcePreserved).toBe(true);
    expect(canonicalPackageYaml(pkg)).toBe(before);
    expect(canonicalPackageYaml(parseKernelPackage(before))).toBe(before);
  });

  // T13
  it("T13 new reader / old writer: kind is migrated", () => {
    const recorded = compatibility.newReaderOldWriter;

    // The recorded old-writer input is `fixtures/compatibility/
    // new-reader_old-writer_kind-v1.yaml`, which is byte-identical to the
    // shared fixture (see PROVENANCE.md and the report): the shared fixture
    // already writes `lc:object:user-001` at the v1 kind version, so it *is*
    // the old-writer document. Both are asserted, so the case does not depend
    // on which of the two files is read.
    const compatibilityForm = compatibilityPackage("new-reader_old-writer_kind-v1");
    expect(readEvidence("fixtures/compatibility/new-reader_old-writer_kind-v1.yaml")).toBe(
      readEvidence("fixtures/purchase-approval.full.yaml"),
    );
    expect(objectById(compatibilityForm, USER).schemaVersion).toBe("1.0.0");

    const registry = referenceRegistry();
    expect(currentKindVersion(registry, "io.lesscode.domain/User")).toBe(
      recorded.normalizedKindVersion,
    );
    expect(hasKind(registry, "io.lesscode.domain/User", "1.0.0")).toBe(true);

    expect(recorded.compileStatus).toBe("SUCCESS_AFTER_MIGRATION");
    for (const pkg of [compatibilityForm, fullPackage()]) {
      const input = buildCompileInput(pkg, registry, TEST_TARGET);
      const user = input.objects.find((object) => object.id === USER)!;
      expect(user.schemaVersion).toBe(recorded.normalizedKindVersion);
      expect(user.body["authentication"]).toBe(recorded.authentication);
      expect(user.appliedMigrations).toEqual(recorded.appliedMigrations);
    }

    // The migration is a reader-side normalization: the authored source still
    // says 1.0.0 and still hashes to the recorded vector.
    expect(objectById(compatibilityForm, USER).schemaVersion).toBe("1.0.0");
    expect(packageSourceHash(compatibilityForm)).toBe(hashes.packageSourceHash);
  });

  // T14
  it("T14 plugin uninstall fails safely and keeps IR", () => {
    const recorded = compatibility.pluginUninstall;
    const pkg = fullPackage();
    const before = canonicalPackageYaml(pkg);
    const registry = referenceRegistry();

    // Uninstalling is a registry value operation: the installed registry the
    // caller still holds is unaffected.
    const uninstalled = withoutNamespace(registry, AUDIT);
    expect(hasExtension(registry, AUDIT, "1.1.0")).toBe(true);
    expect(hasExtension(uninstalled, AUDIT, "1.1.0")).toBe(false);
    expect(currentExtensionVersion(uninstalled, AUDIT)).toBeUndefined();

    // The namespace claim survives the uninstall, so nobody else can take it.
    expect(uninstalled.claims.get(AUDIT)).toEqual(registry.claims.get(AUDIT));

    expect(recorded.compileStatus).toBe("BLOCKED_WHERE_REQUIRED");
    const error = blocked(pkg, uninstalled);
    const required = error.diagnostics.filter(
      (item) => item.code === "LC-EXT-REQUIRED-UNAVAILABLE",
    );
    const optional = error.diagnostics.filter(
      (item) => item.code === "LC-EXT-OPTIONAL-OPAQUE",
    );
    expect(required).toHaveLength(recorded.requiredErrors);
    expect(optional).toHaveLength(recorded.optionalWarnings);
    expect(required.every((item) => item.severity === "error")).toBe(true);
    expect(optional.every((item) => item.severity === "warning")).toBe(true);
    expect(error.code).toBe("LC_UNKNOWN_REQUIRED_EXTENSION");

    // The IR is unchanged by the failed compile, and the same package still
    // compiles cleanly against the registry that still has the plugin.
    expect(recorded.canonicalIrUnchanged).toBe(true);
    expect(canonicalPackageYaml(pkg)).toBe(before);
    expect(packageSourceHash(pkg)).toBe(hashes.packageSourceHash);
    expect(() => buildCompileInput(pkg, registry, TEST_TARGET)).not.toThrow();
  });

  // T15
  it("T15 extension migration is versioned and idempotent", () => {
    const registry = referenceRegistry();
    const edge = recordedCompilerInput.diagnostics.find(
      (item) => item.code === "LC-EXT-MIGRATED",
    )!;
    const migrationId = "io.lesscode.audit/1.0.0-to-1.1.0";
    expect(edge.message).toBe(`Extension ${AUDIT} migrated 1.0.0->1.1.0`);

    const first = migrateExtension(registry, AUDIT, "1.0.0", { retentionDays: 365n });
    expect(first.version).toBe("1.1.0");
    expect(first.data).toEqual({ retention: { days: 365n }, eventMode: "changes" });
    expect(first.migrations).toEqual([migrationId]);

    // Idempotent: migrating the result again is a no-op with no edges applied.
    const second = migrateExtension(registry, AUDIT, first.version, first.data);
    expect(second.version).toBe(first.version);
    expect(second.data).toEqual(first.data);
    expect(second.migrations).toEqual([]);

    // ...and running the chain from the start twice gives the same value, so
    // "migrated once" and "migrated twice" are indistinguishable.
    const again = migrateExtension(registry, AUDIT, "1.0.0", { retentionDays: 365n });
    expect(again).toEqual(first);

    // Versioned: the edge is registered for exactly 1.0.0 -> 1.1.0, and an
    // unregistered version is never guessed at.
    expect(hasExtension(registry, AUDIT, "1.0.0")).toBe(true);
    expect(hasExtension(registry, AUDIT, "1.1.0")).toBe(true);
    expect(hasExtension(registry, AUDIT, "2.0.0")).toBe(false);
    expect(() => migrateExtension(registry, AUDIT, "2.0.0", {})).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );

    // A payload that does not satisfy the target schema is a failure, not a
    // silently forwarded value.
    expect(() =>
      migrateExtension(registry, AUDIT, "1.0.0", { retentionDays: "365" }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
  });

  // T16
  it("T16 unavailable kind version is preserved but blocks", () => {
    const recorded = compatibility.oldReaderNewWriterKind;
    const pkg = compatibilityPackage("old-reader_new-writer_kind-v2");
    const before = canonicalPackageYaml(pkg);
    const registry = referenceRegistry();

    // The writer's exact version is simply not something this reader has.
    expect(objectById(pkg, USER).schemaVersion).toBe("2.0.0");
    expect(hasKind(registry, "io.lesscode.domain/User", "2.0.0")).toBe(false);

    expect(recorded.compileStatus).toBe("BLOCKED_SAFE");
    const error = blocked(pkg, registry);
    for (const diagnostic of recorded.diagnostics) expectRecorded(error.diagnostics, diagnostic);
    expect(error.code).toBe("LC_UNAVAILABLE_KIND_VERSION");

    // The unvalidated body never reaches a compiler...
    expect(error.diagnostics.some((item) => item.code === "LC-KIND-SCHEMA-UNAVAILABLE")).toBe(
      true,
    );

    // ...and the source is preserved exactly, futureField and all.
    expect(recorded.sourcePreserved).toBe(true);
    expect(canonicalPackageYaml(pkg)).toBe(before);
    expect(objectById(parseKernelPackage(before), USER).body["futureField"]).toBe("opaque");
  });

  // T19
  it("T19 compiler contract is normalized, not raw source", () => {
    const pkg = loadSourceTree(SOURCE_TREE);
    const input = buildCompileInput(pkg, referenceRegistry(), REFERENCE_TARGET);
    const value = compileInputValue(input);

    // The recorded contract is reproduced byte for byte in the presentation
    // the evidence was written in — and therefore under the SHA-256 digest
    // PROVENANCE.md records for that artefact.
    const recordedText = readEvidence("raw/compiler_input.json");
    expect(readEvidence("raw/reproduced_compiler_input.json")).toBe(recordedText);
    const rendered = pythonJson(value);
    expect(rendered).toBe(recordedText);
    expect(sha256Bytes(new TextEncoder().encode(rendered))).toBe(
      `sha256:${recordedDigest("raw/compiler_input.json")}`,
    );

    // It validates against the governing contract schema.
    const schema = readJson<LcRecord>("schemas/compiler-input.schema.json");
    expect(schemaErrors(schema, value, "compiler-input")).toEqual([]);

    // Normalized, not raw: no YAML, no editor state, no file paths anywhere.
    const keys = walkKeys(JSON.parse(recordedText));
    for (const forbidden of ["rawYaml", "editorState", "sourcePath", "filePath"]) {
      expect(keys.has(forbidden)).toBe(false);
    }

    // References arrive resolved; the authored `refs` shape does not survive.
    const request = input.objects.find((object) => object.id === REQUEST)!;
    expect(request.resolvedRefs.length).toBeGreaterThan(0);
    expect(request).not.toHaveProperty("refs");
    expect(request.extensions[AUDIT]!.version).toBe("1.1.0");
    expect(request.extensions[AUDIT]!.data).toEqual({
      eventMode: "changes",
      retention: { days: 2555n },
    });

    // The hashes are the recorded ones, and the package source hash is the
    // kernel's own — the contract is derived from canonical IR, not re-hashed
    // from some other rendering.
    expect(input.packageSemanticHash).toBe(recordedCompilerInput.packageSemanticHash);
    expect(input.packageSourceHash).toBe(recordedCompilerInput.packageSourceHash);
    expect(input.packageSourceHash).toBe(packageSourceHash(pkg));
  });

  // T20
  it("T20 shared fixture covers required domains and SecretRef", () => {
    const pkg = fullPackage();
    const registry = referenceRegistry();

    // The fixture is exactly the recorded inventory: same objects, same
    // kinds, no duplicates.
    const ids = pkg.objects.map((object) => object.id);
    expect(ids).toHaveLength(inventory.objectCount);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(inventory.objects.map((object) => object.id).sort());
    const kinds = new Set(pkg.objects.map((object) => object.kind));
    expect([...kinds].sort()).toEqual([
      ...new Set(inventory.objects.map((object) => object.kind)),
    ].sort());

    // Every domain the fixture covers is a kind the registry actually owns at
    // the exact version the fixture writes (or can migrate to).
    for (const object of pkg.objects) {
      expect(currentKindVersion(registry, object.kind), object.kind).toBeDefined();
      expect(hasKind(registry, object.kind, object.schemaVersion), object.id).toBe(true);
    }
    expect(kinds).toContain("io.lesscode.integration/SecretRefConnector");

    // Secrets are referenced, never carried: the connector holds a secretref
    // and no secret material of any spelling.
    const connector = objectById(pkg, CONNECTOR);
    expect(connector.kind).toBe("io.lesscode.integration/SecretRefConnector");
    expect(connector.body["secretRef"]).toBe("secretref:vendor-registry-api");
    for (const forbidden of ["secret", "password", "token", "apiKey"]) {
      expect(Object.keys(connector.body)).not.toContain(forbidden);
    }
    // ...and nowhere else in the package either.
    const allKeys = walkKeys(JSON.parse(pythonJson(compileInputValue(
      buildCompileInput(pkg, registry, TEST_TARGET),
    ))));
    for (const forbidden of ["secret", "password", "token", "apiKey"]) {
      expect(allKeys.has(forbidden)).toBe(false);
    }
  });
});

describe("registry invariants (P3-C-002)", () => {
  // Not a numbered P28-A case: the shared fixture is the canonical document
  // the parity suite pins, and it must be exactly what the compatibility
  // fixtures are derived from.
  it("the shared fixture and its canonical source form agree", () => {
    // Everything in this file compiles either the source tree or the single
    // canonical document; they must be the same package for that to be sound.
    expect(canonicalPackageYaml(loadSourceTree(SOURCE_TREE))).toBe(
      readEvidence("fixtures/purchase-approval.full.yaml"),
    );
    expect(packageSourceHash(fullPackage())).toBe(
      packageSourceHash(loadSourceTree(SOURCE_TREE)),
    );
  });

  it("a registry mutation never mutates the registry it was given", () => {
    const registry = referenceRegistry();
    const before = {
      kinds: registry.kindSchemas.size,
      extensions: registry.extensionSchemas.size,
      claims: registry.claims.size,
      migrations: registry.migrations.size,
    };
    withoutNamespace(registry, AUDIT);
    withoutNamespace(registry, "io.lesscode.domain");
    expect({
      kinds: registry.kindSchemas.size,
      extensions: registry.extensionSchemas.size,
      claims: registry.claims.size,
      migrations: registry.migrations.size,
    }).toEqual(before);
  });

  it("uninstalling a kind namespace blocks every object of that namespace", () => {
    const pkg = fullPackage();
    const registry = withoutNamespace(referenceRegistry(), "io.lesscode.domain");
    const error = blocked(pkg, registry);
    const unavailable = error.diagnostics.filter(
      (item) => item.code === "LC-KIND-SCHEMA-UNAVAILABLE",
    );
    const domainObjects = pkg.objects.filter((object) =>
      object.kind.startsWith("io.lesscode.domain/"),
    );
    expect(unavailable).toHaveLength(domainObjects.length);
    expect(error.code).toBe("LC_UNAVAILABLE_KIND_VERSION");
  });

  it("migration edges are explicit, ordered and idempotent to register", () => {
    const owner = { uri: "https://plugin.example/chain", key: "sha256:chain" };
    let registry = emptyRegistry();
    const schema = (extra: string): LcRecord => ({
      type: "object",
      additionalProperties: false,
      properties: { value: { type: "string" }, [extra]: { type: "string" } },
      required: ["value", extra],
    });
    for (const [version, extra, current] of [
      ["1.0.0", "one", false],
      ["1.1.0", "two", false],
      ["1.2.0", "three", true],
    ] as const) {
      registry = registerExtension(registry, "org.example.chain", {
        version,
        schema: schema(extra),
        owner,
        current,
      });
    }
    const edge = (from: string, to: string, field: string): ExtensionRegistry =>
      registerMigration(registry, {
        subject: "org.example.chain",
        fromVersion: from,
        toVersion: to,
        migrationId: `org.example.chain/${from}-to-${to}`,
        apply: (data) => {
          const { one, two, ...rest } = data as Record<string, unknown>;
          void one;
          void two;
          return { ...(rest as LcRecord), [field]: "set" };
        },
        owner,
      });

    // Without an edge the reader refuses rather than guessing 1.0.0 ≈ 1.2.0.
    expect(() =>
      migrateExtension(registry, "org.example.chain", "1.0.0", { value: "v", one: "x" }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));

    registry = edge("1.0.0", "1.1.0", "two");
    registry = edge("1.1.0", "1.2.0", "three");

    // A multi-step chain runs in order and reports every identifier it used.
    const migrated = migrateExtension(registry, "org.example.chain", "1.0.0", {
      value: "v",
      one: "x",
    });
    expect(migrated.version).toBe("1.2.0");
    expect(migrated.data).toEqual({ value: "v", three: "set" });
    expect(migrated.migrations).toEqual([
      "org.example.chain/1.0.0-to-1.1.0",
      "org.example.chain/1.1.0-to-1.2.0",
    ]);

    // Registering the identical edge again is a no-op...
    const twice = registerMigration(registry, {
      subject: "org.example.chain",
      fromVersion: "1.0.0",
      toVersion: "1.1.0",
      migrationId: "org.example.chain/1.0.0-to-1.1.0",
      apply: () => ({}),
      owner,
    });
    expect(twice).toBe(registry);

    // ...but a second, differently identified edge for the same endpoints is
    // a conflict: an applied migration must be attributable to one identifier.
    expect(() =>
      registerMigration(registry, {
        subject: "org.example.chain",
        fromVersion: "1.0.0",
        toVersion: "1.1.0",
        migrationId: "org.example.chain/alternative",
        apply: (data) => data,
        owner,
      }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));

    // Degenerate edges are refused outright.
    for (const [from, to] of [
      ["1.0.0", "1.0.0"],
      ["1", "1.1.0"],
      ["1.0.0", "1.1"],
    ]) {
      expect(() =>
        registerMigration(registry, {
          subject: "org.example.chain",
          fromVersion: from!,
          toVersion: to!,
          migrationId: "org.example.chain/bad",
          apply: (data) => data,
          owner,
        }),
      ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    }
  });

  it("a schema the validator cannot fully enforce is refused at registration", () => {
    const registry = referenceRegistry();
    const owner = { uri: "https://plugin.example/x", key: "sha256:plugin" };

    // `allOf` is a real Draft 2020-12 keyword this kernel does not implement.
    // Accepting the schema would silently drop the constraint, so a registry
    // may never hold it (deny by default).
    expect(() =>
      registerExtension(registry, "org.example.plugin", {
        version: "1.0.0",
        schema: { type: "object", allOf: [{ type: "object" }] },
        owner,
      }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));

    // The same schema without the unsupported keyword registers fine, so the
    // rejection is about enforceability and nothing else.
    const installed = registerExtension(registry, "org.example.plugin", {
      version: "1.0.0",
      schema: { type: "object", additionalProperties: false, properties: {} },
      owner,
    });
    expect(hasExtension(installed, "org.example.plugin", "1.0.0")).toBe(true);
    expect(hasExtension(registry, "org.example.plugin", "1.0.0")).toBe(false);
  });
});
