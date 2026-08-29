/**
 * Shared access to the immutable P28-A evidence bundle.
 *
 * Everything under `test/fixtures/p28a/` is accepted Phase 3 release evidence
 * and is read-only acceptance criteria: fixtures are loaded, never written,
 * and every expected value in a spec comes from a recorded artefact rather
 * than from a number typed into the test.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildDefaultRegistry,
  parseKernelPackage,
  type ExtensionRegistry,
  type KernelObject,
  type KernelPackage,
  type LcRecord,
  type SchemaLoader,
  type ValidatedKernelPackage,
} from "../../src/index.ts";

/** Root of the P28-A evidence bundle. */
export const P28A = fileURLToPath(new URL("../fixtures/p28a/", import.meta.url));

/** The multi-file canonical source tree of the shared fixture. */
export const SOURCE_TREE = join(P28A, "fixtures/source");

/** The single-document canonical form of the shared fixture. */
export const FULL_PACKAGE = join(P28A, "fixtures/purchase-approval.full.yaml");

/** Read a recorded evidence file as text. */
export const readEvidence = (relative: string): string =>
  readFileSync(join(P28A, relative), "utf8");

/** Read a recorded evidence file as JSON. */
export const readJson = <T>(relative: string): T =>
  JSON.parse(readEvidence(relative)) as T;

/**
 * The governed schema documents of the registry
 * (`schemas/kinds/*.json`, `schemas/extensions/*.json`).
 */
export const loadSchema: SchemaLoader = (relative) =>
  readJson<LcRecord>(join("schemas", relative));

/**
 * The reference registry of the accepted evidence: the same namespaces,
 * exact versions, current-version choices and migration edges as
 * `lc_ir.registry.build_default_registry`.
 */
export const referenceRegistry = (): ExtensionRegistry => buildDefaultRegistry(loadSchema);

/** The shared fixture package, parsed from its canonical single-document form. */
export const fullPackage = (): ValidatedKernelPackage =>
  parseKernelPackage(readEvidence("fixtures/purchase-approval.full.yaml"), FULL_PACKAGE);

/** One `fixtures/compatibility/<name>.yaml` document, parsed. */
export const compatibilityPackage = (name: string): ValidatedKernelPackage =>
  parseKernelPackage(
    readEvidence(join("fixtures/compatibility", `${name}.yaml`)),
    join(P28A, "fixtures/compatibility", `${name}.yaml`),
  );

/** The neutral build target used by the recorded reference runs. */
export const REFERENCE_TARGET: LcRecord = { name: "reference-neutral", dialect: "neutral" };

/** The generic build target the reference test suite compiles against. */
export const TEST_TARGET: LcRecord = { name: "test", dialect: "neutral" };

/** Rewrite one object by stable ID; identity is never part of the patch. */
export const withObject = (
  pkg: KernelPackage,
  id: string,
  patch: (object: KernelObject) => KernelObject,
): KernelPackage => ({
  ...pkg,
  objects: pkg.objects.map((object) => (object.id === id ? patch(object) : object)),
});

/** The object with this stable ID, or a test failure if it is absent. */
export const objectById = (pkg: KernelPackage, id: string): KernelObject => {
  const found = pkg.objects.find((object) => object.id === id);
  if (found === undefined) throw new Error(`fixture is missing object ${id}`);
  return found;
};

/** Every key name occurring anywhere in a value (for "no raw source" checks). */
export function walkKeys(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) walkKeys(item, out);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      out.add(key);
      walkKeys(child, out);
    }
  }
  return out;
}
