/**
 * P28-A golden-vector parity for the graph-normalization layer.
 *
 * These are the executable closure cases T01, T03–T07 of Phase 3 run P28-A
 * (Less_Code_Research_Phase_03_P28A_IR_Kernel_Closure_2026-08-17.xlsx),
 * re-run against the recorded evidence in `test/fixtures/p28a/`.
 *
 * Every expected hash is *loaded* from the recorded evidence rather than
 * written into this file, and every case runs against the real fixture files.
 * Fixtures are immutable acceptance criteria: if a case fails, the kernel is
 * wrong, not the vector.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import {
  canonicalPackageYaml,
  findObject,
  loadSourceTree,
  normalizePackage,
  packageSemanticHash,
  packageSourceHash,
  parseKernelPackage,
  resolveReferences,
  type KernelObject,
  type KernelPackage,
} from "../src/index.ts";

const P28A = fileURLToPath(new URL("./fixtures/p28a/", import.meta.url));
const SOURCE_TREE = join(P28A, "fixtures/source");
const FULL_PACKAGE = join(P28A, "fixtures/purchase-approval.full.yaml");

const readJson = <T>(relative: string): T =>
  JSON.parse(readFileSync(join(P28A, relative), "utf8")) as T;

/** raw/canonical_hashes.json — the recorded canonical vectors. */
const hashes = readJson<{
  canonicalProfile: string;
  packageSemanticHash: string;
  packageSourceHash: string;
  reorderStable: boolean;
  reorderedSemanticHash: string;
  reorderedSourceHash: string;
  roundTripSemanticHash: string;
  roundTripSourceHash: string;
  roundTripStable: boolean;
}>("raw/canonical_hashes.json");

/** raw/operation_results.json — the recorded rename/reparent/reorder/move vectors. */
const operations = readJson<{
  fileMove: {
    beforePath: string;
    afterPath: string;
    objectId: string;
    identityPreserved: boolean;
    semanticHashBefore: string;
    semanticHashAfter: string;
    semanticHashStable: boolean;
  };
  rename: {
    before: { hash: string; id: string; name: string };
    after: { hash: string; id: string; name: string };
    identityPreserved: boolean;
    semanticChangeObserved: boolean;
  };
  reorder: {
    semanticHashBefore: string;
    semanticHashAfter: string;
    sourceHashBefore: string;
    sourceHashAfter: string;
    stable: boolean;
  };
  reparent: {
    before: { hash: string; id: string; module: string };
    after: { hash: string; id: string; module: string };
    identityPreserved: boolean;
    semanticChangeObserved: boolean;
  };
}>("raw/operation_results.json");

/** raw/fixture_inventory.json — the recorded object inventory of the shared fixture. */
const inventory = readJson<{
  objectCount: number;
  objects: { id: string; kind: string; module: string; name: string }[];
  packageId: string;
  semanticHash: string;
  sourceHash: string;
}>("raw/fixture_inventory.json");

/** fixtures/stable-ids.json — the recorded stable IDs of the shared fixture. */
const stableIds = readJson<Record<string, string>>("fixtures/stable-ids.json");

const VENDOR_REF_ROLE = "io.lesscode.procurement:vendor";

/** Rewrite one object by stable ID; identity is never part of the patch. */
const withObject = (
  pkg: KernelPackage,
  id: string,
  patch: (object: KernelObject) => KernelObject,
): KernelPackage => ({
  ...pkg,
  objects: pkg.objects.map((object) => (object.id === id ? patch(object) : object)),
});

const temporaryRoots: string[] = [];
const temporaryTree = (): string => {
  const root = mkdtempSync(join(tmpdir(), "lc-ir-kernel-"));
  temporaryRoots.push(root);
  return root;
};

afterAll(() => {
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
});

describe("P28-A closure cases — graph normalization (P3-C-003, P3-C-004)", () => {
  // T01
  it("T01 deterministic parse serialize round trip", () => {
    const pkg = loadSourceTree(SOURCE_TREE);

    // The multi-file source tree assembles to the recorded package.
    expect(pkg.package.id).toBe(inventory.packageId);
    expect(pkg.objects).toHaveLength(inventory.objectCount);
    expect(packageSemanticHash(pkg)).toBe(hashes.packageSemanticHash);
    expect(packageSourceHash(pkg)).toBe(hashes.packageSourceHash);

    // The canonical re-emission is byte-identical to the recorded canonical
    // document, which is exactly what packageSourceHash is taken over.
    const emitted = canonicalPackageYaml(pkg);
    expect(emitted).toBe(readFileSync(FULL_PACKAGE, "utf8"));

    // Re-parsing the re-emission is a fixed point.
    const reparsed = parseKernelPackage(emitted);
    expect(canonicalPackageYaml(reparsed)).toBe(emitted);
    expect(normalizePackage(reparsed)).toEqual(normalizePackage(pkg));
    expect(hashes.roundTripStable).toBe(true);
    expect(packageSemanticHash(reparsed)).toBe(hashes.roundTripSemanticHash);
    expect(packageSourceHash(reparsed)).toBe(hashes.roundTripSourceHash);
  });

  // T03
  it("T03 object and ref source reorder is hash stable", () => {
    const pkg = loadSourceTree(SOURCE_TREE);
    const reordered: KernelPackage = {
      ...pkg,
      objects: [...pkg.objects]
        .reverse()
        .map((object) => ({ ...object, refs: [...object.refs].reverse() })),
    };

    // The authored order really did change...
    expect(reordered.objects.map((o) => o.id)).not.toEqual(pkg.objects.map((o) => o.id));

    // ...and none of it is semantic.
    expect(hashes.reorderStable).toBe(true);
    expect(packageSemanticHash(pkg)).toBe(operations.reorder.semanticHashBefore);
    expect(packageSemanticHash(reordered)).toBe(hashes.reorderedSemanticHash);
    expect(packageSourceHash(reordered)).toBe(hashes.reorderedSourceHash);
    expect(packageSemanticHash(reordered)).toBe(operations.reorder.semanticHashAfter);
    expect(packageSourceHash(reordered)).toBe(operations.reorder.sourceHashAfter);

    // Normalization is the reason: objects by stable ID, refs by typed tuple.
    const normalized = normalizePackage(reordered);
    expect(normalized.objects.map((o) => o.id)).toEqual(inventory.objects.map((o) => o.id));
    const request = findObject(normalized, stableIds["request"]!)!;
    expect(request.refs.map((ref) => ref.role)).toEqual(
      [...request.refs.map((ref) => ref.role)].sort(),
    );
  });

  // T04
  it("T04 rename preserves id and changes semantic hash", () => {
    const pkg = loadSourceTree(SOURCE_TREE);
    const vendorId = stableIds["vendor"]!;
    expect(vendorId).toBe(operations.rename.before.id);
    expect(findObject(pkg, vendorId)?.name).toBe(operations.rename.before.name);
    expect(packageSemanticHash(pkg)).toBe(operations.rename.before.hash);

    const renamed = withObject(pkg, vendorId, (object) => ({
      ...object,
      name: operations.rename.after.name,
    }));
    const vendor = findObject(renamed, vendorId);

    // Identity survives the rename; the display name is not identity.
    expect(operations.rename.identityPreserved).toBe(true);
    expect(vendor?.id).toBe(operations.rename.after.id);
    expect(vendor?.name).toBe("Supplier");

    // The rename is semantic content, so the hash moves — to the recorded value.
    expect(operations.rename.semanticChangeObserved).toBe(true);
    expect(packageSemanticHash(renamed)).toBe(operations.rename.after.hash);
    expect(packageSemanticHash(renamed)).not.toBe(packageSemanticHash(pkg));
  });

  // T05
  it("T05 reparent preserves id", () => {
    const pkg = loadSourceTree(SOURCE_TREE);
    const requestId = stableIds["request"]!;
    expect(requestId).toBe(operations.reparent.before.id);
    expect(findObject(pkg, requestId)?.module).toBe(operations.reparent.before.module);

    const reparented = withObject(pkg, requestId, (object) => ({
      ...object,
      module: operations.reparent.after.module,
    }));
    const request = findObject(reparented, requestId);

    // Moving between modules re-homes the object without re-identifying it.
    expect(operations.reparent.identityPreserved).toBe(true);
    expect(request?.id).toBe(operations.reparent.after.id);
    expect(request?.module).toBe("lc:module:purchasing-v2");

    expect(operations.reparent.semanticChangeObserved).toBe(true);
    expect(packageSemanticHash(reparented)).toBe(operations.reparent.after.hash);

    // The reparented package is still a structurally valid envelope.
    expect(parseKernelPackage(canonicalPackageYaml(reparented))).toEqual(
      normalizePackage(reparented),
    );
  });

  // T06
  it("T06 file move preserves identity and semantic hash", () => {
    const before = loadSourceTree(SOURCE_TREE);
    expect(packageSemanticHash(before)).toBe(operations.fileMove.semanticHashBefore);

    const root = join(temporaryTree(), "source");
    cpSync(SOURCE_TREE, root, { recursive: true });
    const from = join(root, operations.fileMove.beforePath);
    const to = join(root, operations.fileMove.afterPath);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);

    const after = loadSourceTree(root);

    // File paths are presentation: the shard moved, the object did not.
    expect(operations.fileMove.identityPreserved).toBe(true);
    expect(operations.fileMove.semanticHashStable).toBe(true);
    expect(findObject(after, operations.fileMove.objectId)?.id).toBe(
      operations.fileMove.objectId,
    );
    expect(packageSemanticHash(after)).toBe(operations.fileMove.semanticHashAfter);
    expect(packageSourceHash(after)).toBe(hashes.packageSourceHash);
    expect(normalizePackage(after)).toEqual(normalizePackage(before));
  });

  // T07
  it("T07 typed references resolve by id after rename", () => {
    const pkg = loadSourceTree(SOURCE_TREE);
    const vendorId = stableIds["vendor"]!;
    const requestId = stableIds["request"]!;
    const renamed = withObject(pkg, vendorId, (object) => ({ ...object, name: "Supplier" }));

    const vendorRefs = resolveReferences(renamed)
      .get(requestId)!
      .filter((ref) => ref.role === VENDOR_REF_ROLE);

    // Exactly one vendor reference, still bound to the stable ID.
    expect(vendorRefs).toHaveLength(1);
    expect(vendorRefs[0]!.targetId).toBe(vendorId);
    expect(vendorRefs[0]!.targetKind).toBe("io.lesscode.domain/Vendor");
    expect(vendorRefs[0]!.required).toBe(true);

    // The reference resolves to the renamed object: bound by ID, not by name.
    expect(findObject(renamed, vendorRefs[0]!.targetId)?.name).toBe("Supplier");

    // Every reference in the package resolves; none dangle after the rename.
    for (const refs of resolveReferences(renamed).values()) {
      for (const ref of refs) expect(ref.targetKind).not.toBeNull();
    }
  });
});
