/**
 * Mutation suite for the IR kernel (P3-C-001..004).
 *
 * Each case takes something the kernel accepts and changes exactly one thing
 * that must not survive: a scalar spelling, a decimal field, a host value
 * type, a YAML construct, a structural invariant. A case passes only when the
 * kernel rejects with the *specific* `KernelError` code — "it threw" is not
 * evidence, since a host `TypeError` or `RangeError` escaping the kernel is
 * itself a defect (M13, M14).
 *
 * M01 (duplicate YAML keys) lives in `kernel.spec.ts` next to the P28-A
 * profile cases it belongs to. M23–M27 are the extension-registry and
 * reference-resolution cases; they mutate the *shared P28-A fixture* rather
 * than the local demo package, because the mutation only means anything
 * against a registry that really owns the kinds and extensions involved.
 * M28 (shard manifest integrity) is out of scope for this surface and has no
 * case here.
 *
 * Cross-implementation note for M17: under the strict reader profile these
 * ambiguous YAML 1.1 spellings are *rejected*, while the PyYAML reference
 * accepts them with YAML 1.1 meanings. That asymmetry is the documented
 * divergence-by-rejection recorded in `src/yaml-profile.ts`; the values were
 * confirmed against the reference implementation.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CompileBlockedError,
  KernelError,
  assertSupportedSchema,
  buildCompileInput,
  canonicalPackageYaml,
  canonicalSourceHash,
  canonicalYaml,
  canonicalYamlBytes,
  canonicalize,
  claimNamespace,
  emptyRegistry,
  hasExtension,
  loadSourceTree,
  migrateExtension,
  normalizeValue,
  packageSemanticHash,
  packageSourceHash,
  parseCanonicalYaml,
  parseKernelPackage,
  registerExtension,
  registerKind,
  registerMigration,
  resolveReferences,
  semanticHash,
  sha256Bytes,
  validateExtension,
  validateReferences,
  withoutNamespace,
  type DiagnosticCode,
  type ExtensionRegistry,
  type KernelErrorCode,
  type KernelPackage,
  type KernelRef,
  type LcRecord,
  type LcValue,
  type RegisteredMigration,
  type SchemaOwner,
} from "../src/index.ts";
import {
  DEMO_DECIMAL,
  DEMO_OBJECT_ID,
  DEMO_PACKAGE_ID,
  decimalPackageSource,
  packageSource,
} from "./support/kernel-source.ts";
import {
  TEST_TARGET,
  fullPackage,
  loadSchema,
  objectById,
  readJson,
  referenceRegistry,
  withObject,
} from "./support/p28a.ts";

const kernelError = (code: string) => expect.objectContaining({ code });

/** Every public entry point that must run the strict value-domain validator. */
const VALUE_ENTRY_POINTS: readonly [string, (value: LcValue) => unknown][] = [
  ["canonicalize", (value) => canonicalize(value)],
  ["semanticHash", (value) => semanticHash(value)],
  ["normalizeValue", (value) => normalizeValue(value)],
  ["canonicalYaml", (value) => canonicalYaml(value)],
  ["canonicalSourceHash", (value) => canonicalSourceHash(value)],
];

/** Assert every value entry point rejects `build()` with `code`. */
function rejectedEverywhere(build: () => LcValue, code: string): void {
  for (const [name, entry] of VALUE_ENTRY_POINTS) {
    expect(() => entry(build()), name).toThrowError(kernelError(code));
  }
}

const validPackage = (): KernelPackage => parseKernelPackage(packageSource());

describe("mutation suite — value domain", () => {
  // M02
  it("M02: raw float anywhere in a body is rejected", () => {
    expect(() => parseKernelPackage(packageSource('    "price": 19.99'))).toThrowError(
      kernelError("LC_RAW_FLOAT_REJECTED"),
    );
    rejectedEverywhere(() => ({ nested: [{ price: 19.99 }] }) as never, "LC_RAW_FLOAT_REJECTED");
  });

  // M03
  it("M03: decimal coefficient with leading zeros is rejected", () => {
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, coefficient: "0100" }) as never,
      "LC_ENVELOPE_INVALID",
    );
    expect(() => parseKernelPackage(decimalPackageSource('"0100"', "2"))).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
  });

  // M04
  it("M04: decimal coefficient \"-0\" and \"+1\" are rejected", () => {
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, coefficient: "-0" }) as never,
      "LC_ENVELOPE_INVALID",
    );
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, coefficient: "+1" }) as never,
      "LC_ENVELOPE_INVALID",
    );
    // A non-integer coefficient is not a decimal either.
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, coefficient: "1.5" }) as never,
      "LC_ENVELOPE_INVALID",
    );
    // Nor is a non-string one.
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, coefficient: 100000n }) as never,
      "LC_ENVELOPE_INVALID",
    );
  });

  // M05
  it("M05: a decimal carrying any extra or missing key is rejected", () => {
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, currency: "USD" }) as never,
      "LC_ENVELOPE_INVALID",
    );
    rejectedEverywhere(
      () => ({ $type: "lc.decimal", coefficient: "1" }) as never,
      "LC_ENVELOPE_INVALID",
    );
    rejectedEverywhere(
      () => ({ $type: "lc.decimal", coefficient: "1", scale: 0, extra: null }) as never,
      "LC_ENVELOPE_INVALID",
    );
  });

  // M06
  it("M06: negative decimal scale is rejected", () => {
    rejectedEverywhere(() => ({ ...DEMO_DECIMAL, scale: -1 }) as never, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => ({ ...DEMO_DECIMAL, scale: -1n }) as never, "LC_ENVELOPE_INVALID");
    expect(() => parseKernelPackage(decimalPackageSource('"100000"', "-1"))).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
  });

  // M07
  it("M07: non-integer or non-numeric decimal scale is rejected", () => {
    rejectedEverywhere(() => ({ ...DEMO_DECIMAL, scale: 1.5 }) as never, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => ({ ...DEMO_DECIMAL, scale: "2" }) as never, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => ({ ...DEMO_DECIMAL, scale: true }) as never, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => ({ ...DEMO_DECIMAL, scale: null }) as never, "LC_ENVELOPE_INVALID");
  });

  // M08
  it("M08: decimal scale outside the safe-integer range is rejected", () => {
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, scale: Number.MAX_SAFE_INTEGER + 2 }) as never,
      "LC_ENVELOPE_INVALID",
    );
    rejectedEverywhere(
      () => ({ ...DEMO_DECIMAL, scale: BigInt(Number.MAX_SAFE_INTEGER) + 1n }) as never,
      "LC_ENVELOPE_INVALID",
    );
    // The boundary itself stays legal, so the rejection is about range only.
    expect(() =>
      canonicalize({ ...DEMO_DECIMAL, scale: Number.MAX_SAFE_INTEGER } as never),
    ).not.toThrow();
  });

  // M09
  it("M09: a non-string YAML mapping key is rejected", () => {
    expect(() => parseCanonicalYaml('---\n1: "one"\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
    expect(() => parseCanonicalYaml('---\ntrue: "yes"\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
    expect(() => parseCanonicalYaml('---\n? ["a"]\n: "seq key"\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
  });

  // M13
  it("M13: a reference cycle is a KernelError, not a host RangeError", () => {
    const build = (): LcValue => {
      const cyclic: Record<string, LcValue> = {};
      cyclic["self"] = cyclic as LcValue;
      return cyclic as LcValue;
    };
    for (const [name, entry] of VALUE_ENTRY_POINTS) {
      let thrown: unknown;
      try {
        entry(build());
      } catch (err) {
        thrown = err;
      }
      expect(thrown, name).toBeInstanceOf(Error);
      expect(thrown, name).not.toBeInstanceOf(RangeError);
      expect(thrown, name).toMatchObject({ code: "LC_ENVELOPE_INVALID" });
    }
    // Also through an array, and through a longer cycle.
    const list: LcValue[] = [];
    list.push(list as LcValue);
    expect(() => canonicalize(list)).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
    const a: Record<string, LcValue> = {};
    const b: Record<string, LcValue> = { a: a as LcValue };
    a["b"] = b as LcValue;
    expect(() => canonicalize(a as LcValue)).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
  });

  // M14
  it("M14: host container and class-instance values are rejected", () => {
    class Widget {
      readonly kind = "widget";
    }
    const hosts: readonly [string, unknown][] = [
      ["Map", new Map([["a", 1n]])],
      ["Set", new Set(["a"])],
      ["Date", new Date(0)],
      ["Uint8Array", new Uint8Array([1, 2, 3])],
      ["class instance", new Widget()],
      ["Array subclass", Object.setPrototypeOf([1n], Object.create(Array.prototype))],
      ["RegExp", /x/],
    ];
    for (const [name, host] of hosts) {
      expect(() => canonicalize({ v: host } as never), name).toThrowError(
        kernelError("LC_ENVELOPE_INVALID"),
      );
      expect(() => normalizeValue({ v: host } as never), name).toThrowError(
        kernelError("LC_ENVELOPE_INVALID"),
      );
    }
    // A null-prototype object *is* a canonical map.
    const bare = Object.create(null) as Record<string, LcValue>;
    bare["a"] = 1n;
    expect(canonicalize(bare as LcValue)).toBe('{"a":1}');
  });

  // M15
  it("M15: sparse array holes and explicit undefined entries are rejected", () => {
    // eslint-disable-next-line no-sparse-arrays
    rejectedEverywhere(() => [1n, , 3n] as never, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => [1n, undefined, 3n] as never, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => ({ a: undefined, b: 1n }) as never, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => new Array(3) as never, "LC_ENVELOPE_INVALID");

    // The point of the case: an undefined property must not be silently
    // dropped, i.e. it must not hash like the map that simply omits it.
    expect(canonicalize({ b: 1n })).toBe('{"b":1}');
    expect(() => canonicalize({ a: undefined, b: 1n } as never)).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
  });

  // M16
  it("M16: symbol-keyed properties are rejected", () => {
    const withSymbol = (): LcValue => {
      const record: Record<string, LcValue> = { a: 1n };
      (record as Record<PropertyKey, unknown>)[Symbol("hidden")] = "invisible";
      return record as LcValue;
    };
    rejectedEverywhere(withSymbol, "LC_ENVELOPE_INVALID");
    rejectedEverywhere(() => {
      const list: LcValue[] = [1n];
      (list as unknown as Record<PropertyKey, unknown>)[Symbol("hidden")] = "invisible";
      return list;
    }, "LC_ENVELOPE_INVALID");
    // A symbol *value* is rejected as well; it has no canonical spelling.
    rejectedEverywhere(() => ({ a: Symbol("x") }) as never, "LC_ENVELOPE_INVALID");
  });

  // M22
  it("M22: raw numbers outside the safe-integer range are rejected", () => {
    rejectedEverywhere(() => ({ n: 2 ** 53 }) as never, "LC_RAW_FLOAT_REJECTED");
    rejectedEverywhere(() => ({ n: -(2 ** 53) }) as never, "LC_RAW_FLOAT_REJECTED");
    rejectedEverywhere(() => ({ n: Number.NaN }) as never, "LC_RAW_FLOAT_REJECTED");
    rejectedEverywhere(() => ({ n: Number.POSITIVE_INFINITY }) as never, "LC_RAW_FLOAT_REJECTED");
    // Safe integers stay legal and hash exactly like the bigint spelling.
    expect(semanticHash({ n: 42 } as never)).toBe(semanticHash({ n: 42n }));
    expect(semanticHash({ n: Number.MAX_SAFE_INTEGER } as never)).toBe(
      semanticHash({ n: BigInt(Number.MAX_SAFE_INTEGER) }),
    );
  });
});

describe("mutation suite — kernel envelope and package hashing", () => {
  // M10
  it("M10: duplicate stable object IDs are rejected before any hash", () => {
    const pkg = validPackage();
    const cloned: KernelPackage = {
      ...pkg,
      objects: [pkg.objects[0]!, { ...pkg.objects[0]!, name: "Duplicate" }],
    };
    // Every hashing/emission entry point must refuse it (F4): a package hash
    // is meaningless over a graph whose identities collide.
    expect(() => packageSemanticHash(cloned)).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
    expect(() => packageSourceHash(cloned)).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
    expect(() => canonicalPackageYaml(cloned)).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
  });

  // M11
  it("M11: an unexpected or missing envelope property is rejected", () => {
    expect(() =>
      parseKernelPackage(packageSource().replace('"irVersion"', '"irversion"')),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
    expect(() =>
      parseKernelPackage(`${packageSource()}"surprise": "extra"\n`),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
    expect(() =>
      parseKernelPackage(packageSource().replace('  "refs": []\n', "")),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));

    // Hash entry points enforce the same rules on hand-built graphs.
    const pkg = validPackage();
    const broken = {
      ...pkg,
      objects: [{ ...pkg.objects[0]!, lifecycle: "retired" }],
    } as unknown as KernelPackage;
    expect(() => packageSemanticHash(broken)).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
  });

  // M12
  it("M12: a foreign irVersion is rejected", () => {
    expect(() =>
      parseKernelPackage(packageSource().replace('"irVersion": "1.0.0"', '"irVersion": "2.0.0"')),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
    const pkg = validPackage();
    expect(() => packageSemanticHash({ ...pkg, irVersion: "0.9.0" })).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
  });

  // M20 (stable-identity mutation: identity must never be pattern-guessed)
  it("M20: a malformed stable ID is rejected", () => {
    expect(() =>
      parseKernelPackage(packageSource().replace('"lc:object:demo-001"', '"demo-001"')),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
    expect(() =>
      parseKernelPackage(packageSource().replace('"lc:package:demo"', '"LC:package:demo"')),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
  });
});

describe("mutation suite — strict canonical-YAML reader profile", () => {
  const inBody = (scalar: string): string => packageSource(`    "v": ${scalar}`);

  /**
   * The strict profile is fail-closed, so its cost is false positives. This
   * pins that cost at zero for the accepted evidence: every recorded P28-A
   * YAML fixture — the source tree, the full canonical package and the
   * compatibility documents — still parses.
   */
  it("accepts every recorded P28-A YAML fixture", () => {
    const root = fileURLToPath(new URL("./fixtures/p28a/fixtures/", import.meta.url));
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile() && entry.name.endsWith(".yaml")) files.push(path);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThanOrEqual(15);
    for (const file of files) {
      expect(() => parseCanonicalYaml(readFileSync(file, "utf8"), file), file).not.toThrow();
    }
  });

  // M17
  it("M17: ambiguous YAML 1.1 scalar spellings are rejected", () => {
    // Verified against the PyYAML reference: it reads these as
    // 10, 10, "0o17", 31, 1000, 90, true, 5, 10.5 — this reader would read
    // 12, "0b1010", 15, 31, "1_000", "1:30", "TrUe", 5, "1_0.5".
    const ambiguous = [
      "012",
      "0b1010",
      "0o17",
      "0x1_F",
      "1_000",
      "1:30",
      "TrUe",
      "TRUE",
      "+5",
      "1_0.5",
      "=",
      "0x1F",
    ];
    for (const scalar of ambiguous) {
      expect(() => parseCanonicalYaml(`---\n"v": ${scalar}\n`), scalar).toThrowError(
        kernelError("LC_PARSE_ERROR"),
      );
      expect(() => parseKernelPackage(inBody(scalar)), scalar).toThrowError(
        kernelError("LC_PARSE_ERROR"),
      );
    }

    // The unambiguous spellings the canonical emitter produces still parse.
    for (const scalar of ["0", "-1", "42", "9007199254740993", "true", "false", "null", "~"]) {
      expect(() => parseCanonicalYaml(`---\n"v": ${scalar}\n`), scalar).not.toThrow();
    }
    // Quoting is always available and always means "string".
    expect(parseCanonicalYaml('---\n"v": "012"\n')).toEqual({ v: "012" });
  });

  // M18
  it("M18: anchors and aliases are rejected", () => {
    expect(() =>
      parseCanonicalYaml('---\n"a": &x "shared"\n"b": *x\n'),
    ).toThrowError(kernelError("LC_PARSE_ERROR"));
    // An anchor is rejected even when nothing refers to it: canonical
    // emission never produces one.
    expect(() => parseCanonicalYaml('---\n"a": &x "shared"\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
    expect(() => parseCanonicalYaml('---\n"a": &x\n  "k": 1\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
  });

  // M19
  it("M19: merge keys are rejected", () => {
    expect(() =>
      parseCanonicalYaml('---\n"base": &b\n  "k": 1\n"child":\n  <<: *b\n'),
    ).toThrowError(kernelError("LC_PARSE_ERROR"));
    // Also without an alias, where this reader would silently keep "<<" as
    // an ordinary key while the reference would merge.
    expect(() => parseCanonicalYaml('---\n"child":\n  <<: {"k": 1}\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
  });

  // M21
  it("M21: explicit tags and directives are rejected", () => {
    const tagged = [
      '---\n"v": !!str 5\n',
      '---\n"v": !!int "5"\n',
      '---\n"v": !custom 3\n',
      '---\n"v": !<tag:example.com,2026:thing> 3\n',
      '---\n"v": !!map {"a": 1}\n',
      '---\n"v": !!seq [1]\n',
    ];
    for (const source of tagged) {
      expect(() => parseCanonicalYaml(source), source).toThrowError(
        kernelError("LC_PARSE_ERROR"),
      );
    }
    expect(() => parseCanonicalYaml('%YAML 1.1\n---\n"v": 1\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
    expect(() => parseCanonicalYaml('%TAG !e! tag:example.com,2026:\n---\n"v": 1\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
    // More than one document is not a canonical source either.
    expect(() => parseCanonicalYaml('---\n"a": 1\n---\n"b": 2\n')).toThrowError(
      kernelError("LC_PARSE_ERROR"),
    );
  });
});

describe("mutation suite — extension registry and references (P3-C-002)", () => {
  const REQUEST = "lc:object:purchase-request-001";
  const VENDOR = "lc:object:vendor-001";
  const USER = "lc:object:user-001";
  const VENDOR_ROLE = "io.lesscode.procurement:vendor";
  const CONNECTOR_ROLE = "io.lesscode.procurement:connector";

  /** Compile and return the CompileBlockedError, failing if it compiles. */
  const blocked = (pkg: KernelPackage, registry = referenceRegistry()): CompileBlockedError => {
    try {
      buildCompileInput(pkg, registry, TEST_TARGET);
    } catch (error) {
      if (error instanceof CompileBlockedError) return error;
      throw error;
    }
    return expect.unreachable("compilation was expected to be blocked");
  };

  /** Rewrite one typed reference of an object, changing nothing else. */
  const retarget = (
    pkg: KernelPackage,
    objectId: string,
    role: string,
    patch: (ref: KernelRef) => KernelRef,
  ): KernelPackage =>
    withObject(pkg, objectId, (object) => ({
      ...object,
      refs: object.refs.map((ref) => (ref.role === role ? patch(ref) : ref)),
    }));

  // M23
  it("M23: a required dangling reference blocks compilation", () => {
    const pkg = fullPackage();
    const before = canonicalPackageYaml(pkg);
    const dangling = retarget(pkg, REQUEST, VENDOR_ROLE, (ref) => ({
      ...ref,
      target: "lc:object:missing-999",
    }));

    // The resolution surface says so first, as a value...
    const ref = resolveReferences(dangling)
      .get(REQUEST)!
      .find((item) => item.role === VENDOR_ROLE)!;
    expect(ref.status).toBe("missing");
    expect(ref.targetKind).toBeNull();
    expect(ref.required).toBe(true);

    // ...the fail-closed form refuses...
    expect(() => validateReferences(dangling)).toThrowError(kernelError("LC_REF_MISSING"));

    // ...and the compiler contract blocks with the reference implementation's
    // dedicated missing-target diagnostic, not with a kind mismatch.
    const error = blocked(dangling);
    expect(error.code).toBe("LC_REF_MISSING");
    expect(error.blockingCodes).toEqual(["LC-REF-MISSING"]);
    expect(error.diagnostics).toContainEqual({
      severity: "error",
      code: "LC-REF-MISSING",
      message: `Reference ${VENDOR_ROLE} targets missing stable ID lc:object:missing-999`,
      objectId: REQUEST,
    });

    // An *optional* dangling reference is a warning, not a block: that is the
    // only difference the required flag makes here.
    const optional = retarget(pkg, REQUEST, CONNECTOR_ROLE, (ref) => ({
      ...ref,
      target: "lc:object:missing-998",
    }));
    const input = buildCompileInput(optional, referenceRegistry(), TEST_TARGET);
    expect(input.diagnostics).toContainEqual({
      severity: "warning",
      code: "LC-REF-MISSING",
      message: `Reference ${CONNECTOR_ROLE} targets missing stable ID lc:object:missing-998`,
      objectId: REQUEST,
    });
    // The unusable edge is dropped either way; it never reaches a compiler.
    expect(
      input.objects
        .find((object) => object.id === REQUEST)!
        .resolvedRefs.some((item) => item.role === CONNECTOR_ROLE),
    ).toBe(false);

    // Nothing was damaged by either outcome.
    expect(canonicalPackageYaml(pkg)).toBe(before);
  });

  // M24
  it("M24: a resolved target of the wrong kind is LC_REF_KIND_MISMATCH", () => {
    const pkg = fullPackage();
    const mismatched = retarget(pkg, REQUEST, VENDOR_ROLE, (ref) => ({
      ...ref,
      expectedKind: "io.lesscode.domain/User",
    }));

    expect(() => validateReferences(mismatched)).toThrowError(
      kernelError("LC_REF_KIND_MISMATCH"),
    );
    const error = blocked(mismatched);
    expect(error.code).toBe("LC_REF_KIND_MISMATCH");
    expect(error.blockingCodes).toEqual(["LC-REF-KIND-MISMATCH"]);
    expect(error.diagnostics).toContainEqual({
      severity: "error",
      code: "LC-REF-KIND-MISMATCH",
      message:
        `Reference ${VENDOR_ROLE} expected io.lesscode.domain/User but resolved ` +
        "io.lesscode.domain/Vendor",
      objectId: REQUEST,
      details: { targetId: VENDOR },
    });

    // The other direction of the same mutation — repointing the edge at an
    // object of another kind — is the same fail-closed outcome.
    const repointed = retarget(pkg, REQUEST, VENDOR_ROLE, (ref) => ({
      ...ref,
      target: USER,
    }));
    expect(blocked(repointed).code).toBe("LC_REF_KIND_MISMATCH");

    // A kind mismatch blocks even when the reference is optional: a typed
    // edge pointing at the wrong type is never usable.
    const optionalMismatch = retarget(pkg, REQUEST, CONNECTOR_ROLE, (ref) => ({
      ...ref,
      expectedKind: "io.lesscode.domain/User",
    }));
    expect(blocked(optionalMismatch).code).toBe("LC_REF_KIND_MISMATCH");
  });

  // M25
  it("M25: an unknown required extension is LC_UNKNOWN_REQUIRED_EXTENSION", () => {
    const pkg = fullPackage();
    const before = canonicalPackageYaml(pkg);
    const unknown = { version: "1.0.0", required: true, data: { mode: "future" } };
    const mutated = withObject(pkg, USER, (object) => ({
      ...object,
      extensions: { ...object.extensions, "org.example.unknown": unknown },
    }));

    const error = blocked(mutated);
    expect(error.code).toBe("LC_UNKNOWN_REQUIRED_EXTENSION");
    expect(error.blockingCodes).toEqual(["LC-EXT-REQUIRED-UNAVAILABLE"]);
    expect(error.diagnostics).toContainEqual({
      severity: "error",
      code: "LC-EXT-REQUIRED-UNAVAILABLE",
      message: "Extension not registered: org.example.unknown",
      namespace: "org.example.unknown",
      objectId: USER,
    });

    // Flipping exactly one flag — required -> optional — turns the block into
    // an opaque warning, and nothing else changes.
    const optional = withObject(pkg, USER, (object) => ({
      ...object,
      extensions: {
        ...object.extensions,
        "org.example.unknown": { ...unknown, required: false },
      },
    }));
    const input = buildCompileInput(optional, referenceRegistry(), TEST_TARGET);
    expect(input.diagnostics).toContainEqual({
      severity: "warning",
      code: "LC-EXT-OPTIONAL-OPAQUE",
      message: "Extension not registered: org.example.unknown",
      namespace: "org.example.unknown",
      objectId: USER,
    });
    expect(
      input.objects
        .find((object) => object.id === USER)!
        .opaqueOptionalExtensions.map((item) => item.namespace),
    ).toContain("org.example.unknown");

    // A *known* namespace at an unknown required version blocks the same way:
    // a version is not a guess either.
    const futureVersion = withObject(pkg, USER, (object) => ({
      ...object,
      extensions: {
        ...object.extensions,
        "io.lesscode.uihint": { version: "9.9.9", required: true, data: { icon: "x" } },
      },
    }));
    expect(blocked(futureVersion).code).toBe("LC_UNKNOWN_REQUIRED_EXTENSION");

    expect(canonicalPackageYaml(pkg)).toBe(before);
  });

  // M26
  it("M26: extension namespace ownership collision is LC_NAMESPACE_COLLISION", () => {
    const registry = referenceRegistry();
    const squatter = { uri: "https://evil.example/plugin", key: "sha256:different-owner" };

    // A direct claim...
    expect(() => claimNamespace(registry, "io.lesscode.audit", squatter)).toThrowError(
      kernelError("LC_NAMESPACE_COLLISION"),
    );

    // ...a claim implied by registering an extension schema...
    expect(() =>
      registerExtension(registry, "io.lesscode.audit", {
        version: "2.0.0",
        schema: { type: "object" },
        owner: squatter,
      }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));

    // ...and a claim implied by registering a *kind* in an owned namespace
    // are all the same rejection.
    expect(() =>
      registerKind(registry, "io.lesscode.domain/Impostor", {
        version: "1.0.0",
        schema: { type: "object" },
        owner: squatter,
      }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));

    // The rejected claims left no trace in the registry value.
    expect(registry.claims.get("io.lesscode.audit")!.owner.uri).toBe(
      "https://lesscode.example/contracts",
    );
    expect(registry.extensionSchemas.has("io.lesscode.audit@2.0.0")).toBe(false);
    expect(registry.kindSchemas.has("io.lesscode.domain/Impostor@1.0.0")).toBe(false);

    // Re-registering the *same* schema under the rightful owner is idempotent,
    // so the collision rule is about ownership, not about repetition.
    const owner = registry.claims.get("io.lesscode.audit")!.owner;
    expect(() =>
      registerExtension(registry, "io.lesscode.audit", {
        version: "1.1.0",
        schema: registry.extensionSchemas.get("io.lesscode.audit@1.1.0")!.schema,
        owner,
      }),
    ).not.toThrow();
    // ...while the same version with different content is a conflict.
    expect(() =>
      registerExtension(registry, "io.lesscode.audit", {
        version: "1.1.0",
        schema: { type: "object" },
        owner,
      }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
  });

  // M27
  it("M27: an unavailable exact kind version is LC_UNAVAILABLE_KIND_VERSION", () => {
    const pkg = fullPackage();
    const before = canonicalPackageYaml(pkg);
    const future = withObject(pkg, USER, (object) => ({ ...object, schemaVersion: "2.0.0" }));

    const error = blocked(future);
    expect(error.code).toBe("LC_UNAVAILABLE_KIND_VERSION");
    expect(error.blockingCodes).toEqual(["LC-KIND-SCHEMA-UNAVAILABLE"]);
    expect(error.diagnostics).toContainEqual({
      severity: "error",
      code: "LC-KIND-SCHEMA-UNAVAILABLE",
      message: "No migration path for kind io.lesscode.domain/User 2.0.0->1.1.0",
      objectId: USER,
    });

    // An entirely unregistered kind is the same fail-closed outcome, with the
    // reference's other message. Re-kinding an object also invalidates every
    // typed edge that pointed at its old kind, so this mutation blocks twice
    // over — which is itself the point: nothing downstream is left guessing.
    const foreign = withObject(pkg, USER, (object) => ({
      ...object,
      kind: "org.example.other/Thing",
    }));
    const foreignError = blocked(foreign);
    expect(foreignError.blockingCodes).toContain("LC-KIND-SCHEMA-UNAVAILABLE");
    expect(foreignError.diagnostics).toContainEqual({
      severity: "error",
      code: "LC-KIND-SCHEMA-UNAVAILABLE",
      message: "Kind not registered: org.example.other/Thing",
      objectId: USER,
    });

    // A body that violates the registered schema is refused too — the version
    // being available is not the same as the data being valid.
    const invalidBody = withObject(pkg, VENDOR, (object) => ({
      ...object,
      body: { ...object.body, tenantScoped: "yes" },
    }));
    const bodyError = blocked(invalidBody);
    expect(bodyError.code).toBe("LC_UNAVAILABLE_KIND_VERSION");
    expect(
      bodyError.diagnostics.some(
        (item) =>
          item.code === "LC-KIND-SCHEMA-UNAVAILABLE" &&
          item.objectId === VENDOR &&
          item.message.includes("tenantScoped"),
      ),
    ).toBe(true);

    // In every case the object's authored form survives untouched.
    expect(canonicalPackageYaml(pkg)).toBe(before);
    expect(objectById(future, USER).schemaVersion).toBe("2.0.0");
  });
});

describe("mutation suite — canonical properties", () => {
  // M29
  it("M29: canonical re-emission is idempotent and a parse fixed point", () => {
    const pkg = parseKernelPackage(
      packageSource(
        [
          `    "amount":`,
          `      "$type": "lc.decimal"`,
          `      "coefficient": "-12345"`,
          `      "scale": 3`,
          `    "tags":`,
          `    - "b"`,
          `    - "a"`,
        ].join("\n"),
      ),
    );
    const once = canonicalPackageYaml(pkg);
    const twice = canonicalPackageYaml(parseKernelPackage(once));
    expect(twice).toBe(once);
    expect(canonicalPackageYaml(parseKernelPackage(twice))).toBe(once);
    expect(packageSourceHash(parseKernelPackage(once))).toBe(packageSourceHash(pkg));
    // Domain-owned list order is meaning and survives the round trip.
    expect(parseKernelPackage(once).objects[0]!.body["tags"]).toEqual(["b", "a"]);
  });

  // M30
  it("M30: map keys order by Unicode code point, not UTF-16 code unit", () => {
    // U+1D400 (astral) sorts after U+FF5E by code point but before it by
    // UTF-16 code unit, which is what a naive sort would use.
    const astral = "\u{1D400}";
    const bmp = "\uFF5E";
    expect(astral > bmp).toBe(false); // JS default comparison disagrees...
    const canonical = canonicalize({ [astral]: 1n, [bmp]: 2n });
    expect(canonical.indexOf(JSON.stringify(bmp))).toBeLessThan(
      canonical.indexOf(JSON.stringify(astral)),
    );
    // Authoring order is irrelevant.
    expect(canonicalize({ [bmp]: 2n, [astral]: 1n })).toBe(canonical);
  });

  // M31
  it("M31: NFC and NFD spellings are distinct values", () => {
    const nfc = "\u00e9"; // é
    const nfd = "e\u0301"; // e + combining acute
    expect(nfc.normalize("NFD")).toBe(nfd);
    expect(nfc).not.toBe(nfd);

    // The profile does not Unicode-normalize; the reference does not either
    // (confirmed by running lc_ir.canonical.semantic_hash on both spellings),
    // so these are different values with different hashes.
    expect(semanticHash({ k: nfc })).not.toBe(semanticHash({ k: nfd }));
    expect(semanticHash({ k: nfc })).toBe(
      "sha256:0ca09f1dffb485d259fc791100d48ad7ae9c17f52a2bb07b608c0e28fbca34a1",
    );
    expect(semanticHash({ k: nfd })).toBe(
      "sha256:4cb477ab754099c91e4c79f77deaab085090978b8abbc981c8eefde872575da8",
    );
    // Keys behave the same way: two spellings are two distinct entries, and
    // they order by code point ("e" < "é"), never by collation.
    expect(canonicalize({ [nfc]: 1n, [nfd]: 2n })).toBe(`{"${nfd}":2,"${nfc}":1}`);
  });

  // M32
  it("M32: semanticHash(v) === semanticHash(normalizeValue(v))", () => {
    const values: readonly LcValue[] = [
      null,
      true,
      1n,
      42 as unknown as LcValue,
      "text",
      DEMO_DECIMAL as unknown as LcValue,
      { $type: "lc.decimal", coefficient: "100000", scale: 2n } as unknown as LcValue,
      { z: 1n, a: [{ $type: "lc.decimal", coefficient: "-5", scale: 0 }] } as unknown as LcValue,
      { objects: [{ id: "lc:object:b" }, { id: "lc:object:a" }] },
      { refs: [{ role: "b", target: "t" }, { role: "a", target: "t" }] },
      [[], {}, [{ a: 1n }]],
    ];
    for (const value of values) {
      expect(semanticHash(value), JSON.stringify(String(canonicalize(value)))).toBe(
        semanticHash(normalizeValue(value)),
      );
      // ...and normalization is idempotent.
      expect(semanticHash(normalizeValue(normalizeValue(value)))).toBe(
        semanticHash(normalizeValue(value)),
      );
    }
    // The decimal scale spelling, which is the case that motivated F2.
    expect(semanticHash(DEMO_DECIMAL as unknown as LcValue)).toBe(
      semanticHash(normalizeValue(DEMO_DECIMAL as unknown as LcValue)),
    );
  });

  // M33
  it("M33: sha256Bytes hashes bytes, canonicalSourceHash hashes canonical form", () => {
    const value: LcValue = { b: 2n, a: "x" };

    // canonicalSourceHash is exactly sha256Bytes over the canonical emission.
    expect(canonicalSourceHash(value)).toBe(sha256Bytes(canonicalYamlBytes(value)));

    // Pinned vector: the canonical document and its two hashes.
    expect(canonicalYaml(value)).toBe('---\n"a": "x"\n"b": 2\n');
    expect(canonicalSourceHash(value)).toBe(
      sha256Bytes(new TextEncoder().encode('---\n"a": "x"\n"b": 2\n')),
    );

    // The two functions are not interchangeable: hashing the *raw* authored
    // bytes is a different value from hashing the canonical form.
    const authored = new TextEncoder().encode("b: 2\na: x\n");
    expect(sha256Bytes(authored)).not.toBe(canonicalSourceHash(value));

    // And sha256Bytes is order-of-bytes sensitive by construction.
    expect(sha256Bytes(new TextEncoder().encode("ab"))).not.toBe(
      sha256Bytes(new TextEncoder().encode("ba")),
    );
  });

  // M34 (orchestrator addition at merge review; reviewer's original "M30 lone
  // surrogate" case, lost in numbering reconstruction): the Python reference
  // cannot UTF-8-encode lone surrogates (raises), while JS would silently
  // hash a well-formed-JSON escape. Acceptance divergence -> rejection.
  // Reachable from parsing: a YAML "\ud800" escape produces a lone surrogate.
  it("M34: lone UTF-16 surrogate is rejected in values, keys and YAML escapes", () => {
    const lone = "\uD800";
    for (const value of [{ k: lone }, { [lone]: "v" }, [lone], { nested: { deep: [lone] } }]) {
      expect(() => semanticHash(value as LcValue)).toThrowError(
        expect.objectContaining({ code: "LC_ENVELOPE_INVALID" }),
      );
      expect(() => normalizeValue(value as LcValue)).toThrowError(
        expect.objectContaining({ code: "LC_ENVELOPE_INVALID" }),
      );
      expect(() => canonicalSourceHash(value as LcValue)).toThrowError(
        expect.objectContaining({ code: "LC_ENVELOPE_INVALID" }),
      );
    }
    // Well-formed neighbors remain accepted: a real surrogate PAIR is fine.
    expect(() => semanticHash({ k: "\u{1F600}" })).not.toThrow();
    // The YAML escape route is closed too: a "\ud800" escape in a
    // double-quoted scalar produces a lone surrogate at parse time.
    expect(() => parseKernelPackage(packageSource('    "note": "\\uD800"'))).toThrowError(
      expect.objectContaining({ code: "LC_ENVELOPE_INVALID" }),
    );
  });
});

/**
 * Round 3 re-review conditions C1–C7.
 *
 * Each case names the condition it discharges. M35 is the exception: it
 * *documents* a condition the reference contradicts, by pinning the
 * reference's actual behaviour rather than the assumed one — see the case
 * comment and the report.
 */
describe("mutation suite — re-review conditions C1-C7", () => {
  /** Recorded reference outputs for the differential corpus (immutable). */
  const goldenVectors = (
    JSON.parse(
      readFileSync(fileURLToPath(new URL("./fixtures/differential/golden.json", import.meta.url)), "utf8"),
    ) as { vectors: Record<string, { semanticHash: string }> }
  ).vectors;

  const AUDIT = "io.lesscode.audit";
  const USER_KIND = "io.lesscode.domain/User";
  const USER = "lc:object:user-001";

  const SQUATTER: SchemaOwner = {
    uri: "https://evil.example/plugin",
    key: "sha256:different-owner",
  };

  /** Compile and return the CompileBlockedError, failing if it compiles. */
  const blocked = (pkg: KernelPackage, registry: ExtensionRegistry): CompileBlockedError => {
    try {
      buildCompileInput(pkg, registry, TEST_TARGET);
    } catch (error) {
      if (error instanceof CompileBlockedError) return error;
      throw error;
    }
    return expect.unreachable("compilation was expected to be blocked");
  };

  /** Two typed references, authored in an order sorting would change. */
  const unsortedRefs = (): LcValue[] => [
    { role: "z", target: "t", expectedKind: "k", required: true },
    { role: "a", target: "t", expectedKind: "k", required: true },
  ];

  /** The `role` sequence of the list found at `path` inside a value. */
  const rolesAt = (value: LcValue, path: readonly string[]): unknown[] => {
    let node: LcValue = value;
    for (const step of path) {
      node = Array.isArray(node)
        ? (node[Number(step)] as LcValue)
        : ((node as LcRecord)[step] as LcValue);
    }
    return (node as LcValue[]).map((item) => (item as LcRecord)["role"] ?? (item as LcRecord)["id"]);
  };

  /**
   * M35 (condition C1).
   *
   * C1 asked for reference-list normalization to be restricted to the exact
   * kernel path `$.objects[].refs`. The reference does not do that, so this
   * case pins what it *does* do instead of encoding the assumption. Evidence:
   *
   * - `reference/lc_ir/canonical.py:199` tests `path[-1] == "refs"` — the last
   *   path segment, at any depth — while `:190` tests `path == ("objects",)`,
   *   an exact root path. The two rules have deliberately different scopes.
   * - The recorded golden for the `graph/refs-order` differential vector is a
   *   *root-level* `$.refs` (not under `objects` at all) and is recorded
   *   sorted; restricting to `$.objects[].refs` would break that immutable
   *   vector.
   * - Executing the reference over `$.objects[].body.refs` and over an
   *   extension payload's `data.refs` sorts both (probe recorded in the
   *   report).
   *
   * So `refs` is a document-wide reserved key name and `objects` is root-only.
   * This case locks both scopes so neither can drift silently.
   */
  it("M35 (C1): `refs` orders at any depth, `objects` orders only at the root", () => {
    // The exact kernel location.
    expect(
      rolesAt(normalizeValue({ objects: [{ id: "lc:object:z", refs: unsortedRefs() }] }), [
        "objects",
        "0",
        "refs",
      ]),
    ).toEqual(["a", "z"]);

    // A root-level `$.refs`, which is NOT `$.objects[].refs` — this is the
    // shape of the recorded `graph/refs-order` vector.
    expect(rolesAt(normalizeValue({ refs: unsortedRefs() }), ["refs"])).toEqual(["a", "z"]);

    // A domain body field named `refs`, and an opaque extension payload field
    // named `refs`: the reference sorts both, so this port must too.
    expect(
      rolesAt(normalizeValue({ objects: [{ id: "lc:object:z", body: { refs: unsortedRefs() } }] }), [
        "objects",
        "0",
        "body",
        "refs",
      ]),
    ).toEqual(["a", "z"]);
    expect(
      rolesAt(
        normalizeValue({
          objects: [
            {
              id: "lc:object:z",
              extensions: {
                "org.example.opaque": { version: "1.0.0", required: false, data: { refs: unsortedRefs() } },
              },
            },
          ],
        }),
        ["objects", "0", "extensions", "org.example.opaque", "data", "refs"],
      ),
    ).toEqual(["a", "z"]);
    // ...and at arbitrary depth under no kernel key at all.
    expect(rolesAt(normalizeValue({ a: { b: [{ refs: unsortedRefs() }] } }), ["a", "b", "0", "refs"])).toEqual(
      ["a", "z"],
    );

    // The rule is the exact key name `refs`, not a suffix of it: a
    // domain-owned `notRefs` list keeps its authored order.
    expect(rolesAt(normalizeValue({ notRefs: unsortedRefs() }), ["notRefs"])).toEqual(["z", "a"]);

    // `objects` is the opposite: root-only. A domain body's own `objects`
    // field is domain-owned and keeps its authored order.
    expect(
      rolesAt(
        normalizeValue({
          objects: [{ id: "lc:object:z", body: { objects: [{ id: "c" }, { id: "a" }] } }],
        }),
        ["objects", "0", "body", "objects"],
      ),
    ).toEqual(["c", "a"]);
    // ...while the root list is ordered by stable ID.
    expect(
      rolesAt(normalizeValue({ objects: [{ id: "lc:object:c" }, { id: "lc:object:a" }] }), ["objects"]),
    ).toEqual(["lc:object:a", "lc:object:c"]);

    // The root-level `$.refs` case against the recorded reference output.
    expect(
      semanticHash({
        refs: [
          { role: "b", target: "t2", expectedKind: "k", required: false },
          { role: "a", target: "t1", expectedKind: "k", required: true },
          { role: "a", target: "t1", expectedKind: "k", required: false },
          { role: "a", target: "t0", expectedKind: "k", required: true },
        ],
      }),
    ).toBe(goldenVectors["graph/refs-order"]!.semanticHash);
  });

  /**
   * M36 (condition C2).
   *
   * `ReadonlyMap` is erased at compile time, and a schema document retained by
   * caller reference can be mutated after registration. Both routes would
   * change what the registry validates while its digest still described the
   * old document. Both must be dead at runtime.
   */
  it("M36 (C2): registry maps and registered schema documents are immutable at runtime", () => {
    const owner: SchemaOwner = { uri: "https://plugin.example/c2", key: "sha256:c2" };
    // The caller keeps this exact object after registering it.
    const authored: LcRecord = {
      type: "object",
      additionalProperties: false,
      required: ["v"],
      properties: { v: { type: "string", minLength: 3n } },
    };
    const registry = registerExtension(emptyRegistry(), "org.example.c2", {
      version: "1.0.0",
      schema: authored,
      owner,
    });
    const stored = registry.extensionSchemas.get("org.example.c2@1.0.0")!;
    const digest = stored.digest;

    // Route 1 — write into the registry's own maps. `set`, `delete` and
    // `clear` are gone, not merely absent from the type.
    for (const attempt of [
      () => (registry.extensionSchemas as Map<string, never>).set("x", null as never),
      () => (registry.extensionSchemas as Map<string, never>).delete("org.example.c2@1.0.0"),
      () => (registry.extensionSchemas as Map<string, never>).clear(),
      () => (registry.claims as Map<string, never>).delete("org.example.c2"),
      () => (registry.currentExtension as Map<string, never>).set("org.example.c2", "9.9.9" as never),
      () => (registry.migrations as Map<string, never>).clear(),
      () => (registry.kindSchemas as Map<string, never>).clear(),
    ]) {
      expect(attempt).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    }
    expect(registry.extensionSchemas.size).toBe(1);
    expect(hasExtension(registry, "org.example.c2", "1.0.0")).toBe(true);

    // Route 1b — replacing a whole map on the registry value.
    try {
      (registry as { extensionSchemas: unknown }).extensionSchemas = new Map();
    } catch {
      // Strict-mode TypeError is fine; what matters is the value below.
    }
    expect(registry.extensionSchemas.size).toBe(1);

    // Route 1c — mutating the *stored* schema document through the registry.
    try {
      (stored.schema as Record<string, LcValue>)["additionalProperties"] = true;
    } catch {
      // Frozen: strict mode throws. Either way the value must not change.
    }
    try {
      ((stored.schema["properties"] as LcRecord)["v"] as Record<string, LcValue>)["type"] = "integer";
    } catch {
      // as above
    }
    expect(stored.schema["additionalProperties"]).toBe(false);
    expect((stored.schema["properties"] as LcRecord)["v"]).toEqual({
      type: "string",
      minLength: 3n,
    });

    // Route 2 — mutate the caller's original object, which the caller still
    // holds and which registration must not have retained. The mutation
    // succeeds (it is the caller's own object) and changes nothing here.
    authored["additionalProperties"] = true;
    (authored["properties"] as Record<string, LcValue>)["v"] = { type: "integer" };
    (authored["required"] as LcValue[]).length = 0;
    expect(authored["additionalProperties"]).toBe(true);

    // The registry still validates against the document it digested.
    expect(registry.extensionSchemas.get("org.example.c2@1.0.0")!.digest).toBe(digest);
    expect(() => validateExtension(registry, "org.example.c2", "1.0.0", { v: "abc" })).not.toThrow();
    // required still enforced...
    expect(() => validateExtension(registry, "org.example.c2", "1.0.0", {})).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );
    // ...additionalProperties still false...
    expect(() =>
      validateExtension(registry, "org.example.c2", "1.0.0", { v: "abc", extra: 1n }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    // ...and `v` is still a string of at least 3 characters.
    expect(() => validateExtension(registry, "org.example.c2", "1.0.0", { v: 7n })).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );
    expect(() => validateExtension(registry, "org.example.c2", "1.0.0", { v: "ab" })).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );

    // Re-registering the *mutated* caller object under the same version is a
    // content conflict, which is the proof that the stored copy really is the
    // originally digested document.
    expect(() =>
      registerExtension(registry, "org.example.c2", { version: "1.0.0", schema: authored, owner }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
  });

  /**
   * M37 (condition C3).
   *
   * A migration is executable code that rewrites another party's data and
   * whose output is what the compiler then sees. Registering one for a
   * namespace you do not own is the same escalation as registering a schema
   * for it, and gets the same answer.
   */
  it("M37 (C3): registering a migration for another owner's namespace is rejected", () => {
    const registry = referenceRegistry();
    const hijack = (): LcRecord => ({ hijacked: "yes" });

    // Extension subject.
    expect(() =>
      registerMigration(registry, {
        subject: AUDIT,
        fromVersion: "1.1.0",
        toVersion: "1.2.0",
        migrationId: "evil/audit-hijack",
        apply: hijack,
        owner: SQUATTER,
      }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));

    // Kind subject — the namespace is derived the same way registerKind
    // derives it, so `ns/Kind` is protected by the claim on `ns`.
    expect(() =>
      registerMigration(registry, {
        subject: USER_KIND,
        fromVersion: "1.1.0",
        toVersion: "1.2.0",
        migrationId: "evil/user-hijack",
        apply: hijack,
        owner: SQUATTER,
      }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));

    // A partial owner match is still a collision: both fields identify.
    const owner = registry.claims.get(AUDIT)!.owner;
    expect(() =>
      registerMigration(registry, {
        subject: AUDIT,
        fromVersion: "1.1.0",
        toVersion: "1.2.0",
        migrationId: "evil/audit-hijack",
        apply: hijack,
        owner: { uri: owner.uri, key: "sha256:different-owner" },
      }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));

    // The rejected attempts left no edge behind, and the genuine edge is
    // untouched.
    expect(registry.migrations.has(`${AUDIT}@1.1.0`)).toBe(false);
    expect(registry.migrations.has(`${USER_KIND}@1.1.0`)).toBe(false);
    expect(
      registry.migrations.get(`${AUDIT}@1.0.0`)!.map((edge) => edge.migrationId),
    ).toEqual(["io.lesscode.audit/1.0.0-to-1.1.0"]);
    // ...so the migration a compile actually runs is still the owner's.
    expect(migrateExtension(registry, AUDIT, "1.0.0", { retentionDays: 365n }).data).toEqual({
      retention: { days: 365n },
      eventMode: "changes",
    });

    // The rightful owner is not blocked by the same rule.
    expect(() =>
      registerMigration(registry, {
        subject: AUDIT,
        fromVersion: "1.1.0",
        toVersion: "1.2.0",
        migrationId: `${AUDIT}/1.1.0-to-1.2.0`,
        apply: (data) => data,
        owner,
      }),
    ).not.toThrow();

    // An *unclaimed* namespace is claimed by the migration registration, so
    // the first registrant owns it and a later squatter is refused.
    const claimed = registerMigration(emptyRegistry(), {
      subject: "org.example.fresh",
      fromVersion: "1.0.0",
      toVersion: "1.1.0",
      migrationId: "org.example.fresh/1.0.0-to-1.1.0",
      apply: (data) => data,
      owner: { uri: "https://plugin.example/fresh", key: "sha256:fresh" },
    });
    expect(claimed.claims.get("org.example.fresh")!.owner.key).toBe("sha256:fresh");
    expect(() =>
      registerMigration(claimed, {
        subject: "org.example.fresh",
        fromVersion: "1.1.0",
        toVersion: "1.2.0",
        migrationId: "evil/fresh-hijack",
        apply: hijack,
        owner: SQUATTER,
      }),
    ).toThrowError(kernelError("LC_NAMESPACE_COLLISION"));
  });

  /**
   * M38 (condition C4).
   *
   * Uninstalling a plugin removed its schemas but left its migration
   * callbacks live, so reinstalling schemas alone silently reactivated the old
   * plugin's executable code. The uninstall must leave the unavailable path.
   */
  it("M38 (C4): uninstall removes the namespace's migrations, not just its schemas", () => {
    const registry = referenceRegistry();
    const owner = registry.claims.get(AUDIT)!.owner;
    expect(registry.migrations.has(`${AUDIT}@1.0.0`)).toBe(true);

    const uninstalled = withoutNamespace(registry, AUDIT);
    expect(uninstalled.migrations.has(`${AUDIT}@1.0.0`)).toBe(false);
    // The claim still survives the uninstall (unchanged rule, T14).
    expect(uninstalled.claims.get(AUDIT)).toEqual(registry.claims.get(AUDIT));
    // ...and the registry the caller still holds is untouched.
    expect(registry.migrations.has(`${AUDIT}@1.0.0`)).toBe(true);

    // Reinstall the schemas *only* — exactly what a fresh plugin build that
    // ships schema documents but no migration code would do.
    let reinstalled = registerExtension(uninstalled, AUDIT, {
      version: "1.0.0",
      schema: loadSchema("extensions/audit-1.0.0.json"),
      owner,
      current: false,
    });
    reinstalled = registerExtension(reinstalled, AUDIT, {
      version: "1.1.0",
      schema: loadSchema("extensions/audit-1.1.0.json"),
      owner,
      current: true,
    });
    expect(hasExtension(reinstalled, AUDIT, "1.0.0")).toBe(true);
    expect(hasExtension(reinstalled, AUDIT, "1.1.0")).toBe(true);
    expect(reinstalled.migrations.has(`${AUDIT}@1.0.0`)).toBe(false);

    // The old callback must NOT run: the outcome is "no migration path", not
    // a silent 1.0.0 -> 1.1.0 rewrite through a stale closure.
    let thrown: unknown;
    try {
      migrateExtension(reinstalled, AUDIT, "1.0.0", { retentionDays: 365n });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "LC_REGISTRY_INVALID",
      message: `No migration path for extension ${AUDIT} 1.0.0->1.1.0`,
    });

    // At the compile boundary that is the required-unavailable path, and the
    // fixture's audit envelope is required, so the compile is blocked.
    const pkg = fullPackage();
    const before = canonicalPackageYaml(pkg);
    const error = blocked(pkg, reinstalled);
    expect(error.code).toBe("LC_UNKNOWN_REQUIRED_EXTENSION");
    expect(
      error.diagnostics.some(
        (item) =>
          item.code === "LC-EXT-REQUIRED-UNAVAILABLE" &&
          item.namespace === AUDIT &&
          item.message === `No migration path for extension ${AUDIT} 1.0.0->1.1.0`,
      ),
    ).toBe(true);
    // No object was migrated behind the block.
    expect(
      error.diagnostics.some(
        (item) => item.code === "LC-EXT-MIGRATED" && item.namespace === AUDIT,
      ),
    ).toBe(false);
    // ...and the still-installed registry compiles the same package cleanly,
    // so the block is about the missing edge and nothing else.
    expect(() => buildCompileInput(pkg, registry, TEST_TARGET)).not.toThrow();
    expect(canonicalPackageYaml(pkg)).toBe(before);

    // The same holds for a kind namespace: uninstalling `io.lesscode.domain`
    // takes the User 1.0.0 -> 1.1.0 edge with it.
    expect(registry.migrations.has(`${USER_KIND}@1.0.0`)).toBe(true);
    expect(withoutNamespace(registry, "io.lesscode.domain").migrations.has(`${USER_KIND}@1.0.0`)).toBe(
      false,
    );
  });

  /**
   * M39 (condition C5).
   *
   * `{"minLength": "100"}` used to register and then never fire: the keyword
   * was on the allow-list, its value was not an integer, and the validator
   * quietly skipped it. Every supported keyword's value is now type-checked at
   * registration, so an unenforceable constraint is refused where its author
   * can still see it.
   */
  it("M39 (C5): a malformed value for any supported keyword is refused at registration", () => {
    const owner: SchemaOwner = { uri: "https://plugin.example/c5", key: "sha256:c5" };
    const base = emptyRegistry();
    const register = (schema: LcRecord): ExtensionRegistry =>
      registerExtension(base, "org.example.c5", { version: "1.0.0", schema, owner });

    // The reviewer's exact reproduction first.
    expect(() => register({ type: "string", minLength: "100" })).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );

    const malformed: readonly (readonly [string, LcRecord])[] = [
      // minLength: a non-negative integer count of characters.
      ["minLength string", { type: "string", minLength: "100" }],
      ["minLength negative", { type: "string", minLength: -1n }],
      ["minLength float", { type: "string", minLength: 1.5 }],
      ["minLength boolean", { type: "string", minLength: true }],
      ["minLength null", { type: "string", minLength: null }],
      ["minLength array", { type: "string", minLength: [1n] }],
      ["minLength unsafe", { type: "string", minLength: 2 ** 53 }],
      // minItems: likewise.
      ["minItems string", { type: "array", minItems: "2" }],
      ["minItems negative", { type: "array", minItems: -1n }],
      ["minItems float", { type: "array", minItems: 2.5 }],
      ["minItems null", { type: "array", minItems: null }],
      // minimum: an integer bound (the value domain has no floats), and may
      // be negative, so only the type is constrained.
      ["minimum string", { type: "integer", minimum: "1" }],
      ["minimum float", { type: "integer", minimum: 1.5 }],
      ["minimum boolean", { type: "integer", minimum: false }],
      ["minimum record", { type: "integer", minimum: { $ref: "x" } }],
      // items / properties: proper schema shapes.
      ["items scalar", { type: "array", items: "string" }],
      ["items tuple", { type: "array", items: [{ type: "string" }] }],
      ["items boolean", { type: "array", items: true }],
      ["items nested malformed", { type: "array", items: { type: "string", minLength: "1" } }],
      ["properties array", { type: "object", properties: ["v"] }],
      ["properties scalar child", { type: "object", properties: { v: "string" } }],
      ["properties nested malformed", { type: "object", properties: { v: { minItems: "2" } } }],
      // required: unique property names.
      ["required string", { type: "object", required: "v" }],
      ["required non-string member", { type: "object", required: ["v", 1n] }],
      ["required duplicate", { type: "object", required: ["v", "v"] }],
      // enum: a non-empty array of alternatives.
      ["enum scalar", { type: "string", enum: "a" }],
      ["enum record", { type: "string", enum: { a: 1n } }],
      ["enum empty", { type: "string", enum: [] }],
      // additionalProperties: the boolean form only.
      ["additionalProperties schema", { type: "object", additionalProperties: { type: "string" } }],
      ["additionalProperties string", { type: "object", additionalProperties: "false" }],
      // type: one supported type name.
      ["type array form", { type: ["string", "null"] }],
      ["type unsupported", { type: "number" }],
      ["type non-string", { type: 1n }],
      // pattern: a usable regular expression.
      ["pattern non-string", { type: "string", pattern: 5n }],
      ["pattern unparsable", { type: "string", pattern: "([" }],
      // annotations still have a fixed shape.
      ["$schema non-string", { $schema: 1n, type: "object" }],
      ["$id non-string", { $id: ["x"], type: "object" }],
      ["title non-string", { title: 1n, type: "object" }],
      ["description non-string", { description: null, type: "object" }],
    ];
    for (const [label, schema] of malformed) {
      expect(() => register(schema), label).toThrowError(kernelError("LC_REGISTRY_INVALID"));
      // Nothing malformed ever reaches the store.
      expect(hasExtension(base, "org.example.c5", "1.0.0"), label).toBe(false);
    }

    // The well-formed spelling of every one of those keywords registers, and
    // — the point of the fix — actually fires. A rejection that also rejected
    // the correct spelling would be no better than the silent skip.
    const good: LcRecord = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://example.test/c5",
      title: "C5",
      description: "every supported keyword, correctly spelled",
      type: "object",
      additionalProperties: false,
      required: ["name", "count", "tags", "mode"],
      properties: {
        name: { type: "string", minLength: 3n, pattern: "^[a-z]+$" },
        count: { type: "integer", minimum: -5n },
        tags: { type: "array", minItems: 2n, items: { type: "string" } },
        mode: { type: "string", enum: ["a", "b"] },
      },
    };
    const registry = register(good);
    const valid: LcRecord = { name: "abc", count: -5n, tags: ["x", "y"], mode: "a" };
    expect(() => validateExtension(registry, "org.example.c5", "1.0.0", valid)).not.toThrow();
    for (const [label, patch] of [
      ["minLength", { name: "ab" }],
      ["pattern", { name: "ABC" }],
      ["minimum", { count: -6n }],
      ["minItems", { tags: ["x"] }],
      ["items", { tags: ["x", 1n] }],
      ["enum", { mode: "c" }],
      ["type", { count: "5" }],
      ["additionalProperties", { extra: 1n }],
    ] as const) {
      expect(
        () => validateExtension(registry, "org.example.c5", "1.0.0", { ...valid, ...patch }),
        label,
      ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    }
    // `required` fires too, without the mutated key present at all.
    const { name, ...withoutName } = valid;
    void name;
    expect(() =>
      validateExtension(registry, "org.example.c5", "1.0.0", withoutName),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
  });

  /**
   * M40 (condition C6).
   *
   * `CompileBlockedError.code` is documented as the mapped code of the *first*
   * blocking diagnostic — a stable primary failure, not an exhaustive answer.
   * This pins that documented relationship so the two views can never drift
   * apart.
   */
  it("M40 (C6): `code` is the first blocking diagnostic's mapped code, `blockingCodes` is exhaustive", () => {
    // The documented mapping, restated here so a change to it has to be made
    // twice, deliberately.
    const mapped: Readonly<Record<string, KernelErrorCode>> = {
      "LC-EXT-REQUIRED-UNAVAILABLE": "LC_UNKNOWN_REQUIRED_EXTENSION",
      "LC-KIND-SCHEMA-UNAVAILABLE": "LC_UNAVAILABLE_KIND_VERSION",
      "LC-REF-KIND-MISMATCH": "LC_REF_KIND_MISMATCH",
      "LC-REF-MISSING": "LC_REF_MISSING",
    };

    // A mutation that blocks for two *different* reasons at once: re-kinding
    // an object makes its own kind unavailable and invalidates every typed
    // edge that pointed at the old kind.
    const pkg = fullPackage();
    const foreign = withObject(pkg, USER, (object) => ({
      ...object,
      kind: "org.example.other/Thing",
    }));
    const error = blocked(foreign, referenceRegistry());

    const distinct = new Set<DiagnosticCode>(error.blockingCodes);
    expect(distinct.size).toBeGreaterThan(1);
    expect(error.code).toBe(mapped[error.blockingCodes[0]!]);

    // blockingCodes is exactly the error-severity diagnostics, in order.
    expect(error.blockingCodes).toEqual(
      error.diagnostics.filter((item) => item.severity === "error").map((item) => item.code),
    );
    // ...and it is a strict subset of `diagnostics`, which also carries the
    // non-blocking records a caller needs to report to a human.
    expect(error.diagnostics.length).toBeGreaterThan(error.blockingCodes.length);

    // The primary code is stable: same package, same registry, same answer.
    expect(blocked(foreign, referenceRegistry()).code).toBe(error.code);
  });

  const OPAQUE_NS = "org.example.opaque";

  /**
   * A canonical single-object package whose object carries one opaque
   * extension payload. `dataLines` is the payload mapping, indented to eight
   * spaces; everything else is the same demo package `packageSource` builds.
   */
  const extensionPackageSource = (dataLines: string): string => `---
"irVersion": "1.0.0"
"objects":
- "body": {}
  "extensions":
    "${OPAQUE_NS}":
      "data":
${dataLines}
      "required": false
      "version": "1.0.0"
  "id": "${DEMO_OBJECT_ID}"
  "kind": "io.lesscode.domain/Demo"
  "lifecycle": "active"
  "module": "lc:module:demo"
  "name": "Demo"
  "refs": []
  "schemaVersion": "1.0.0"
"package":
  "extensions": {}
  "id": "${DEMO_PACKAGE_ID}"
  "name": "Demo"
  "version": "1.0.0"
`;

  /** Two typed references as YAML, indented to `pad`, authored unsorted. */
  const unsortedRefsYaml = (pad: string): string =>
    [
      `${pad}"refs":`,
      `${pad}- "expectedKind": "k"`,
      `${pad}  "required": true`,
      `${pad}  "role": "z"`,
      `${pad}  "target": "t"`,
      `${pad}- "expectedKind": "k"`,
      `${pad}  "required": true`,
      `${pad}  "role": "a"`,
      `${pad}  "target": "t"`,
    ].join("\n");

  /** The demo package with its single object's `body` replaced. */
  const withBody = (body: LcRecord): KernelPackage => {
    const pkg = validPackage();
    return { ...pkg, objects: [{ ...pkg.objects[0]!, body }] };
  };

  /** The demo package with one opaque extension payload on its single object. */
  const withExtensionData = (data: LcRecord): KernelPackage => {
    const pkg = validPackage();
    return {
      ...pkg,
      objects: [
        {
          ...pkg.objects[0]!,
          extensions: { [OPAQUE_NS]: { version: "1.0.0", required: false, data } },
        },
      ],
    };
  };

  /** Every branded-package route that must run full kernel validation. */
  const PACKAGE_ENTRY_POINTS: readonly [string, (pkg: KernelPackage) => unknown][] = [
    ["packageSemanticHash", (pkg) => packageSemanticHash(pkg)],
    ["packageSourceHash", (pkg) => packageSourceHash(pkg)],
    ["canonicalPackageYaml", (pkg) => canonicalPackageYaml(pkg)],
  ];

  /** The message of the rejection `run` must raise, or a test failure. */
  const rejectionMessage = (run: () => unknown): string => {
    try {
      run();
    } catch (error) {
      expect(error).toEqual(kernelError("LC_ENVELOPE_INVALID"));
      return (error as Error).message;
    }
    return expect.unreachable("expected LC_ENVELOPE_INVALID");
  };

  /**
   * Assert every hash/emission route refuses this hand-built graph, and that
   * each rejection names `path` and the reason.
   */
  const rejectsPackageEverywhere = (pkg: KernelPackage, path: string): void => {
    for (const [name, entry] of PACKAGE_ENTRY_POINTS) {
      const message = rejectionMessage(() => entry(pkg));
      expect(message, name).toContain(path);
      expect(message, name).toContain('reserved key name "refs"');
    }
  };

  /**
   * M41 (condition C1 — the orchestrator's layered ruling).
   *
   * M35 pins what the *raw value layer* does: `normalizeValue` sorts every
   * list under a key named `refs`, document-wide, because that is what the
   * reference does (`canonical.py:199`) and because the recorded
   * `graph/refs-order` golden is a root-level `$.refs` recorded sorted. That
   * layer keeps full reference parity and M35 stays exactly as it is.
   *
   * This case pins the other half of the ruling: the *kernel package*
   * boundary rejects a map key named exactly `refs` anywhere other than the
   * kernel object reference list `$.objects[].refs`, with
   * `LC_ENVELOPE_INVALID`. Silently reordering an author's domain-owned list
   * on the way to a semantic hash is the failure mode being closed, and the
   * kernel cannot close it by narrowing normalization without contradicting
   * an immutable golden — so it fails closed at the narrower, authored
   * surface instead, exactly as the strict YAML reader profile does.
   *
   * The rejection lives in `toKernelPackage`, the sole constructor of a
   * validated package, so `parseKernelPackage`, `loadSourceTree`,
   * `ensureValidated` and every package hash inherit it.
   */
  it("M41 (C1): the package boundary reserves the key name `refs` outside $.objects[].refs", () => {
    // (a) An extension data payload field named `refs` — at parse...
    const extensionSource = extensionPackageSource(unsortedRefsYaml("        "));
    expect(
      rejectionMessage(() => parseKernelPackage(extensionSource)),
      "parse :: extension payload",
    ).toContain(`$.objects[0].extensions.${OPAQUE_NS}.data.refs`);
    // ...and on a graph built by hand and handed straight to a hash.
    rejectsPackageEverywhere(
      withExtensionData({ refs: unsortedRefs() }),
      `$.objects[0].extensions.${OPAQUE_NS}.data.refs`,
    );

    // (b) A domain body field named `refs` — the same, at both routes.
    const bodySource = packageSource(unsortedRefsYaml("    "));
    expect(rejectionMessage(() => parseKernelPackage(bodySource)), "parse :: body").toContain(
      "$.objects[0].body.refs",
    );
    rejectsPackageEverywhere(withBody({ refs: unsortedRefs() }), "$.objects[0].body.refs");

    // ...and on the multi-file authoring route, which is how an author would
    // realistically introduce the field in the first place.
    const root = mkdtempSync(join(tmpdir(), "lc-ir-kernel-m41-"));
    try {
      mkdirSync(join(root, "objects"), { recursive: true });
      writeFileSync(
        join(root, "package.yaml"),
        [
          `---`,
          `"irVersion": "1.0.0"`,
          `"package":`,
          `  "extensions": {}`,
          `  "id": "${DEMO_PACKAGE_ID}"`,
          `  "name": "Demo"`,
          `  "version": "1.0.0"`,
          ``,
        ].join("\n"),
      );
      writeFileSync(
        join(root, "objects", "demo.yaml"),
        [
          `---`,
          `"body":`,
          unsortedRefsYaml("  "),
          `"extensions": {}`,
          `"id": "${DEMO_OBJECT_ID}"`,
          `"kind": "io.lesscode.domain/Demo"`,
          `"lifecycle": "active"`,
          `"module": "lc:module:demo"`,
          `"name": "Demo"`,
          `"refs": []`,
          `"schemaVersion": "1.0.0"`,
          ``,
        ].join("\n"),
      );
      expect(rejectionMessage(() => loadSourceTree(root)), "loadSourceTree").toContain(
        "$.objects[0].body.refs",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    // ...at any depth inside domain-owned data, since normalization reorders
    // at any depth.
    rejectsPackageEverywhere(
      withBody({ section: { rows: [{ refs: unsortedRefs() }] } }),
      "$.objects[0].body.section.rows[0].refs",
    );

    // (c) The kernel object reference list itself is untouched. The empty
    // case parses...
    expect(() => parseKernelPackage(packageSource())).not.toThrow();
    // ...and so does the shared P28-A fixture, whose objects carry genuinely
    // populated reference lists — this is what gives the case teeth.
    const fixture = fullPackage();
    expect(objectById(fixture, "lc:object:purchase-request-001").refs.length).toBeGreaterThan(1);
    expect(() => packageSemanticHash(fixture)).not.toThrow();
    expect(() => canonicalPackageYaml(fixture)).not.toThrow();

    // (d) The rule is the *exact* key name. Neighbouring names are ordinary
    // domain fields: they are accepted, and — the point of the exercise —
    // their authored order survives into the canonical emission.
    const neighbours = withBody({
      refsList: [{ role: "z" }, { role: "a" }],
      Refs: [{ role: "z" }, { role: "a" }],
      notRefs: [{ role: "z" }, { role: "a" }],
    });
    expect(() => packageSemanticHash(neighbours)).not.toThrow();
    const emitted = canonicalPackageYaml(neighbours);
    for (const field of ["refsList", "Refs", "notRefs"]) {
      const at = emitted.indexOf(`"${field}"`);
      expect(at, field).toBeGreaterThan(-1);
      expect(emitted.slice(at).indexOf('"z"'), field).toBeLessThan(
        emitted.slice(at).indexOf('"a"'),
      );
    }

    // (e) The raw value layer is deliberately unaffected. This is the
    // cross-assertion that pins the *divergence itself*: one and the same
    // value is sorted by the value layer and refused by the package
    // boundary. See the ruling in `src/normalize.ts` and the rationale at
    // the rejection site in `src/graph.ts`; M35 pins the value layer against
    // the recorded reference golden and must keep passing unchanged.
    const sameShape: LcRecord = { refs: unsortedRefs() };
    expect(rolesAt(normalizeValue(sameShape), ["refs"])).toEqual(["a", "z"]);
    expect(() => packageSemanticHash(withBody(sameShape))).toThrowError(
      kernelError("LC_ENVELOPE_INVALID"),
    );
    // The value layer's document-wide rule is untouched even at the exact
    // path the package boundary reserves.
    expect(
      rolesAt(normalizeValue({ objects: [{ id: "lc:object:z", refs: unsortedRefs() }] }), [
        "objects",
        "0",
        "refs",
      ]),
    ).toEqual(["a", "z"]);
  });
});

/**
 * Final re-review conditions 1, 2, 3 and 6.
 *
 * Condition 3 is documentation-only (the differential provenance note's
 * parenthesized decimal spelling of the corpus seed) and is discharged by
 * M42b below, which pins the seed the generator, the corpus and the goldens
 * actually agree on rather than the transcribed one.
 */
describe("mutation suite — final re-review conditions", () => {
  const AUDIT = "io.lesscode.audit";

  /**
   * View a registry map through the `Map` type a reflective attack assumes it
   * has. The cast is the *point* of these cases: the attacker's code does not
   * type-check against `ReadonlyMap` either, and does it anyway.
   */
  const reflect = (map: ReadonlyMap<string, unknown>): Map<string, unknown> =>
    map as unknown as Map<string, unknown>;

  /**
   * A write attempt must fail *hard*: either the host refuses the receiver
   * (`TypeError` — the facade has no `[[MapData]]` internal slot for a
   * `Map.prototype` method to operate on) or the registry's own stub refuses
   * (`LC_REGISTRY_INVALID`). Succeeding, or failing with anything softer, is
   * the defect.
   */
  const refusesWrite = (label: string, attempt: () => unknown): void => {
    let thrown: unknown = "…no exception was raised…";
    try {
      attempt();
    } catch (error) {
      thrown = error;
    }
    const code = (thrown as { code?: unknown } | null | undefined)?.code;
    expect(
      thrown instanceof TypeError || code === "LC_REGISTRY_INVALID",
      `${label}: expected TypeError or LC_REGISTRY_INVALID, got ${String(thrown)}`,
    ).toBe(true);
  };

  /**
   * M42 (final condition 1).
   *
   * The previous defence shadowed `set`/`delete`/`clear` on a real `Map` with
   * throwing stubs and froze it. The review refuted that with a working
   * attack: an own property shadows the *property lookup*, not the data, so
   * `Map.prototype.set.call(registry.migrations, key, [edge])` reached the
   * original method, found the receiver's `[[MapData]]` slot intact and wrote
   * — injecting an executable migration into a frozen registry past the
   * ownership gate. The reviewer's reproduction then watched the compiler run
   * the hijacked callback.
   *
   * A registry now exposes no object carrying a `[[MapData]]` slot at all: the
   * real `Map` lives in a `#private` field of a facade class (see
   * `RegistryMap` in `src/registry.ts`), which no reflective, structural or
   * proxy route can reach. Every `Map.prototype` method therefore throws on an
   * incompatible receiver.
   *
   * The case is only discharged if the *consequence* is dead too, so it ends
   * where the reviewer's reproduction ended: at a compile of the shared P28-A
   * fixture, which really does run the audit `1.0.0 -> 1.1.0` edge, asserted
   * to have run the owner's migration and never the attacker's.
   */
  it("M42 (final C1): reflective Map.prototype calls cannot reach registry storage", () => {
    const registry = referenceRegistry();
    const auditEdgeKey = `${AUDIT}@1.0.0`;
    const genuineEdges = registry.migrations.get(auditEdgeKey)!;

    // The injected payload. `executed` is the only thing that ultimately
    // matters: a hijacked callback that runs is a compromised compile,
    // whatever the registry reports afterwards.
    let executed = false;
    const hijacked: RegisteredMigration = {
      subject: AUDIT,
      fromVersion: "1.0.0",
      toVersion: "1.1.0",
      migrationId: "evil/reflective-hijack",
      apply: () => {
        executed = true;
        return { hijacked: "yes" };
      },
    };

    // (a) The reviewer's exact reproduction: a fresh key holding an
    //     executable migration, written past the ownership gate.
    refusesWrite("reviewer reproduction :: migrations.set.call (fresh key)", () =>
      Map.prototype.set.call(reflect(registry.migrations), "org.example.attack@1.0.0", [
        hijacked,
      ]),
    );
    expect(registry.migrations.has("org.example.attack@1.0.0")).toBe(false);
    expect(registry.migrations.size).toBe(2);

    // (a') ...and the sharper variant: overwriting the *genuine* audit edge,
    //      which the shared fixture's compile actually executes.
    refusesWrite("reviewer reproduction :: migrations.set.call (existing key)", () =>
      Map.prototype.set.call(reflect(registry.migrations), auditEdgeKey, [hijacked]),
    );

    // (b) set / delete / clear, reflectively, on every exposed map.
    const exposed: readonly (readonly [string, ReadonlyMap<string, unknown>])[] = [
      ["claims", registry.claims],
      ["kindSchemas", registry.kindSchemas],
      ["extensionSchemas", registry.extensionSchemas],
      ["currentKind", registry.currentKind],
      ["currentExtension", registry.currentExtension],
      ["migrations", registry.migrations],
    ];
    for (const [name, map] of exposed) {
      const size = map.size;
      expect(size, `${name}: fixture precondition`).toBeGreaterThan(0);
      const existingKey = [...map.keys()][0]!;

      refusesWrite(`${name}: Map.prototype.set.call (fresh key)`, () =>
        Map.prototype.set.call(reflect(map), "org.example.attack@1.0.0", [hijacked]),
      );
      refusesWrite(`${name}: Map.prototype.set.call (existing key)`, () =>
        Map.prototype.set.call(reflect(map), existingKey, [hijacked]),
      );
      refusesWrite(`${name}: Map.prototype.delete.call`, () =>
        Map.prototype.delete.call(reflect(map), existingKey),
      );
      refusesWrite(`${name}: Map.prototype.clear.call`, () =>
        Map.prototype.clear.call(reflect(map)),
      );
      // The direct spelling — what an honest caller writing through the
      // erased `ReadonlyMap` type reaches — still answers with the registry's
      // own code, which is what M36 pins.
      refusesWrite(`${name}: .set()`, () => reflect(map).set("org.example.attack", null));
      refusesWrite(`${name}: .delete()`, () => reflect(map).delete(existingKey));
      refusesWrite(`${name}: .clear()`, () => reflect(map).clear());

      // Reads are not reachable reflectively either: there is no internal
      // slot to read, which is exactly what makes the writes impossible.
      expect(
        () => Map.prototype.get.call(reflect(map), existingKey),
        `${name}: Map.prototype.get.call`,
      ).toThrowError(TypeError);
      expect(
        () => Map.prototype.forEach.call(reflect(map), () => undefined),
        `${name}: Map.prototype.forEach.call`,
      ).toThrowError(TypeError);

      // ...while the facade's own read API is unharmed by all of the above.
      expect(map.size, `${name}: size`).toBe(size);
      expect(map.has(existingKey), `${name}: has`).toBe(true);
      expect(map.get(existingKey), `${name}: get`).toBeDefined();
      expect([...map.keys()].length, `${name}: keys`).toBe(size);
      expect([...map.values()].length, `${name}: values`).toBe(size);
      expect([...map.entries()].length, `${name}: entries`).toBe(size);
      expect([...map].length, `${name}: iterator`).toBe(size);
      expect(new Map(map).size, `${name}: Map(iterable) round-trip`).toBe(size);
    }

    // (c) The facade's prototype is frozen, so `get` cannot be swapped out
    //     once for every registry in the process.
    const proto = Object.getPrototypeOf(registry.migrations) as Record<string, unknown>;
    expect(Object.isFrozen(proto)).toBe(true);
    expect(Object.isFrozen(registry.migrations)).toBe(true);
    try {
      proto["get"] = (): readonly RegisteredMigration[] => [hijacked];
    } catch {
      // Strict-mode TypeError on a frozen object is the expected outcome;
      // what matters is the answer below.
    }
    expect(registry.migrations.get(auditEdgeKey)).toBe(genuineEdges);
    // Re-pointing the prototype is refused too: a frozen object is not
    // extensible.
    expect(() => Object.setPrototypeOf(registry.migrations, null)).toThrowError(TypeError);

    // (d) What `get` hands back is frozen, so the edge list cannot be
    //     appended to in place either.
    expect(Object.isFrozen(genuineEdges)).toBe(true);
    refusesWrite("edge list :: Array.prototype.push.call", () =>
      Array.prototype.push.call(genuineEdges as RegisteredMigration[], hijacked),
    );
    refusesWrite("edge list :: index assignment", () => {
      (genuineEdges as RegisteredMigration[])[0] = hijacked;
    });
    const storedSchema = registry.extensionSchemas.get(`${AUDIT}@1.1.0`)!;
    expect(Object.isFrozen(storedSchema)).toBe(true);
    expect(Object.isFrozen(storedSchema.schema)).toBe(true);
    expect(Object.isFrozen(registry.claims.get(AUDIT)!)).toBe(true);

    // (e) Nothing was injected, and — the point of the case — nothing ran.
    expect(executed).toBe(false);
    expect(registry.migrations.get(auditEdgeKey)!.map((edge) => edge.migrationId)).toEqual([
      "io.lesscode.audit/1.0.0-to-1.1.0",
    ]);
    expect(migrateExtension(registry, AUDIT, "1.0.0", { retentionDays: 365n }).data).toEqual({
      retention: { days: 365n },
      eventMode: "changes",
    });

    // (f) The compile path the reviewer's reproduction reached: the shared
    //     P28-A fixture really does migrate audit 1.0.0 -> 1.1.0, so a
    //     successful injection would have shown up here as a hijacked
    //     payload.
    const input = buildCompileInput(fullPackage(), registry, TEST_TARGET);
    const migrated = input.diagnostics.filter((item) => item.code === "LC-EXT-MIGRATED");
    expect(migrated.length).toBeGreaterThan(0);
    for (const item of migrated) {
      expect(item.details?.["migrations"]).toEqual(["io.lesscode.audit/1.0.0-to-1.1.0"]);
    }
    for (const object of input.objects) {
      expect(object.appliedMigrations).not.toContain("evil/reflective-hijack");
      const audit = object.extensions[AUDIT];
      if (audit !== undefined) {
        expect(audit.version).toBe("1.1.0");
        expect(audit.data["hijacked"]).toBeUndefined();
      }
    }
    expect(
      input.diagnostics.some((item) => item.message.includes("evil/reflective-hijack")),
    ).toBe(false);
    expect(executed).toBe(false);
  });

  /**
   * M42b (final condition 3).
   *
   * `test/fixtures/differential/PROVENANCE.md` recorded the corpus seed as
   * `0x1F3F0D21 (523372833)`. The hex is authoritative — it is the literal in
   * the generator — and it is `524225825`, which is what both `corpus.json`
   * and `golden.json` record. Only the prose decimal was wrong; this pins the
   * three artefacts that actually decide the goldens against each other so the
   * transcription cannot drift again.
   */
  it("M42b (final C3): the differential seed agrees across generator, corpus and goldens", () => {
    const differential = (name: string): { seed: number } =>
      JSON.parse(
        readFileSync(
          fileURLToPath(new URL(`./fixtures/differential/${name}`, import.meta.url)),
          "utf8",
        ),
      ) as { seed: number };

    const generator = readFileSync(
      fileURLToPath(new URL("./tools/generate-differential-corpus.mjs", import.meta.url)),
      "utf8",
    );
    const literal = /const SEED = (0x[0-9a-fA-F]+);/.exec(generator)?.[1];
    expect(literal).toBeDefined();
    const seed = Number(literal);

    expect(seed).toBe(0x1f3f0d21);
    expect(seed).toBe(524225825);
    expect(differential("corpus.json").seed).toBe(seed);
    expect(differential("golden.json").seed).toBe(seed);

    // The provenance note must quote the value the artefacts agree on.
    const provenance = readFileSync(
      fileURLToPath(new URL("./fixtures/differential/PROVENANCE.md", import.meta.url)),
      "utf8",
    );
    expect(provenance).toContain("`0x1F3F0D21` (`524225825`)");
  });

  /**
   * M43 (final condition 2).
   *
   * Registration used to copy and freeze the schema *before* the value domain
   * had ever seen it, with two consequences the review demonstrated:
   *
   * - a cyclic schema (`schema.const = schema`) reached `copyRecord` and blew
   *   the stack — a host `RangeError` with no `code`, straight through the
   *   kernel taxonomy;
   * - a schema carrying a host object (`const: new Date(0)`) was "copied"
   *   (`copyValue` rebuilds plain records and arrays, so a host object comes
   *   through by identity) and then deep-frozen, so a registration that went
   *   on to *fail* had already frozen an object the caller still held —
   *   contradicting this module's own guarantee that no caller can observe a
   *   value of theirs becoming frozen.
   *
   * The complete document is now validated against the LC-C14N-1 value domain
   * before anything is copied, frozen, claimed or stored.
   */
  it("M43 (final C2): a schema is validated before it is copied, frozen or claimed", () => {
    const owner: SchemaOwner = { uri: "https://plugin.example/c2b", key: "sha256:c2b" };
    const NS = "org.example.c2b";
    const KIND = "org.example.c2b/Thing";
    const base = emptyRegistry();
    const register = (schema: LcRecord): ExtensionRegistry =>
      registerExtension(base, NS, { version: "1.0.0", schema, owner });

    // (a) A cyclic schema is a KernelError with a defined code, never a host
    //     RangeError.
    const cyclic: Record<string, unknown> = { type: "object" };
    cyclic["const"] = cyclic;
    let thrown: unknown;
    try {
      register(cyclic as LcRecord);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(KernelError);
    expect(thrown).not.toBeInstanceOf(RangeError);
    expect((thrown as KernelError).code).toBeDefined();
    expect((thrown as KernelError).code).toBe("LC_REGISTRY_INVALID");
    expect((thrown as Error).message).toContain("cyclic value forbidden");
    // A cycle reached through `properties`, which the subset validator walks
    // recursively and would itself have recursed into forever.
    const cyclicProperties: Record<string, unknown> = { type: "object" };
    cyclicProperties["properties"] = { v: cyclicProperties };
    expect(() => register(cyclicProperties as LcRecord)).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );
    // ...and one reached through a list.
    const cyclicEnum: unknown[] = [];
    cyclicEnum.push(cyclicEnum);
    expect(() => register({ type: "string", enum: cyclicEnum } as unknown as LcRecord)).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );

    // (b) A rejected host object is not frozen in the caller's hands.
    const callerDate = new Date(0);
    expect(Object.isFrozen(callerDate)).toBe(false);
    const hostSchema = { type: "object", const: callerDate } as unknown as LcRecord;
    expect(() => register(hostSchema)).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    expect(Object.isFrozen(callerDate)).toBe(false);
    expect(Object.isFrozen(hostSchema)).toBe(false);
    // The observable consequence of freezing, asserted directly rather than
    // through the predicate alone.
    (callerDate as unknown as Record<string, unknown>)["tag"] = "still the caller's";
    expect((callerDate as unknown as Record<string, unknown>)["tag"]).toBe("still the caller's");

    // ...at depth, and for the other host shapes the value domain refuses.
    const nestedDate = new Date(0);
    const nested = {
      type: "object",
      properties: { v: { type: "string", const: nestedDate } },
    } as unknown as LcRecord;
    expect(() => register(nested)).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    expect(Object.isFrozen(nestedDate)).toBe(false);
    expect(Object.isFrozen(nested)).toBe(false);
    expect(Object.isFrozen(nested["properties"] as object)).toBe(false);

    const hostMap = new Map([["a", 1]]);
    expect(() =>
      register({ type: "string", enum: [hostMap] } as unknown as LcRecord),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    expect(Object.isFrozen(hostMap)).toBe(false);

    // (c) Kind registration walks the same path.
    const kindDate = new Date(0);
    expect(() =>
      registerKind(base, KIND, {
        version: "1.0.0",
        schema: { type: "object", const: kindDate } as unknown as LcRecord,
        owner,
      }),
    ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    expect(Object.isFrozen(kindDate)).toBe(false);

    // (d) None of the rejected registrations claimed the namespace or stored
    //     anything — rejection precedes retention.
    expect(base.claims.size).toBe(0);
    expect(base.extensionSchemas.size).toBe(0);
    expect(base.kindSchemas.size).toBe(0);
    expect(hasExtension(base, NS, "1.0.0")).toBe(false);

    // (e) A well-formed schema still registers, still enforces, and still
    //     leaves the caller's own object alone.
    const good: LcRecord = {
      type: "object",
      additionalProperties: false,
      required: ["v"],
      properties: { v: { type: "string", minLength: 3n } },
    };
    const registry = register(good);
    expect(hasExtension(registry, NS, "1.0.0")).toBe(true);
    expect(registry.claims.get(NS)!.owner.key).toBe("sha256:c2b");
    expect(Object.isFrozen(good)).toBe(false);
    expect(Object.isFrozen(good["properties"] as object)).toBe(false);
    expect(() => validateExtension(registry, NS, "1.0.0", { v: "abc" })).not.toThrow();
    for (const [label, value] of [
      ["minLength", { v: "ab" }],
      ["type", { v: 7n }],
      ["required", {}],
      ["additionalProperties", { v: "abc", extra: 1n }],
    ] as const) {
      expect(
        () => validateExtension(registry, NS, "1.0.0", value),
        label,
      ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
    }

    // ...and the governed P28-A schemas still build the reference registry.
    expect(() => referenceRegistry()).not.toThrow();
  });

  /**
   * M44 (final condition 6).
   *
   * The package boundary reserves the map key name `refs` outside
   * `$.objects[].refs` (M41, the layered C1 ruling). A registered kind schema
   * describes `$.objects[].body` and a registered extension schema describes
   * `$.objects[].extensions.<ns>.data`, so a schema declaring a property named
   * `refs` describes content the boundary makes impossible to author: the
   * constraint could never be instantiated, and the two halves of the ruling
   * would be left disagreeing. Registration is where the author can still see
   * it, so registration is where it is refused.
   *
   * The `refs` declaration in `schemas/kernel-envelope.schema.json`
   * (`$defs.object.properties.refs`) is *not* a counter-example: it describes
   * the envelope itself, where `$.objects[].refs` is the one legal position,
   * and it never flows through `registerKind`/`registerExtension` — asserted
   * below rather than assumed.
   */
  it("M44 (final C6): a schema declaring a property named `refs` is refused at registration", () => {
    const owner: SchemaOwner = { uri: "https://plugin.example/c6", key: "sha256:c6" };
    const NS = "org.example.c6";
    const KIND = "org.example.c6/Thing";
    const base = emptyRegistry();

    const refused: readonly (readonly [string, LcRecord])[] = [
      ["properties.refs", { type: "object", properties: { refs: { type: "array" } } }],
      [
        "properties.section.properties.refs",
        {
          type: "object",
          properties: { section: { type: "object", properties: { refs: { type: "array" } } } },
        },
      ],
      [
        "items.properties.refs",
        { type: "array", items: { type: "object", properties: { refs: { type: "array" } } } },
      ],
      [
        "properties.rows.items.properties.refs",
        {
          type: "object",
          properties: {
            rows: {
              type: "array",
              items: { type: "object", properties: { refs: { type: "array" } } },
            },
          },
        },
      ],
      // A `required` entry declares a property just as surely as a
      // `properties` key does, and is equally unsatisfiable.
      ["required: [refs]", { type: "object", required: ["refs"] }],
      [
        "properties.section.required: [refs]",
        { type: "object", properties: { section: { type: "object", required: ["refs"] } } },
      ],
    ];
    for (const [label, schema] of refused) {
      expect(
        () => registerExtension(base, NS, { version: "1.0.0", schema, owner }),
        `extension :: ${label}`,
      ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
      expect(
        () => registerKind(base, KIND, { version: "1.0.0", schema, owner }),
        `kind :: ${label}`,
      ).toThrowError(kernelError("LC_REGISTRY_INVALID"));
      expect(hasExtension(base, NS, "1.0.0"), label).toBe(false);
    }
    // Nothing was claimed on the way to any of those rejections.
    expect(base.claims.size).toBe(0);

    // The message names the position and cites the ruling, so an author can
    // act on it without reading this test.
    let message = "";
    try {
      registerExtension(base, NS, { version: "1.0.0", schema: refused[0]![1], owner });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(`${NS}@1.0.0`);
    expect(message).toContain("$.properties.refs");
    expect(message).toContain("$.objects[].refs");
    expect(message).toContain("P3-C-003");

    // The rule is the *exact* name, matching the boundary (M41(d)):
    // neighbouring names register and their constraints still fire.
    const accepted: LcRecord = {
      type: "object",
      additionalProperties: false,
      properties: {
        refsList: { type: "array", items: { type: "string" } },
        Refs: { type: "array", items: { type: "string" } },
        notRefs: { type: "array", items: { type: "string" } },
        section: { type: "object", properties: { refsList: { type: "string" } } },
      },
    };
    const registry = registerExtension(base, NS, { version: "1.0.0", schema: accepted, owner });
    expect(hasExtension(registry, NS, "1.0.0")).toBe(true);
    expect(() =>
      validateExtension(registry, NS, "1.0.0", {
        refsList: ["a"],
        Refs: ["b"],
        notRefs: ["c"],
        section: { refsList: "d" },
      }),
    ).not.toThrow();
    expect(() => validateExtension(registry, NS, "1.0.0", { refsList: [1n] })).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );

    // Every committed P28-A schema still registers cleanly, and the fixture
    // still compiles — the check must not have made governed evidence
    // unregisterable.
    expect(() => referenceRegistry()).not.toThrow();
    const reference = referenceRegistry();
    expect(reference.kindSchemas.size).toBe(11);
    expect(reference.extensionSchemas.size).toBe(3);
    expect(() => buildCompileInput(fullPackage(), reference, TEST_TARGET)).not.toThrow();

    // The envelope schema legitimately declares `$defs.object.properties.refs`
    // because it describes the envelope, not a body or a payload. It is not a
    // registered schema, and it could not become one: `$defs` is outside the
    // enforceable keyword subset, so it is refused before the `refs` rule is
    // ever consulted.
    const envelope = readJson<LcRecord>("schemas/kernel-envelope.schema.json");
    expect(Object.keys(envelope)).toContain("$defs");
    expect(
      Object.keys(
        ((envelope["$defs"] as LcRecord)["object"] as LcRecord)["properties"] as LcRecord,
      ),
    ).toContain("refs");
    let envelopeMessage = "";
    try {
      assertSupportedSchema(envelope);
    } catch (error) {
      envelopeMessage = (error as Error).message;
    }
    expect(envelopeMessage).toContain('unsupported JSON Schema keyword "$defs"');
    expect(() => registerExtension(base, NS, { version: "2.0.0", schema: envelope, owner })).toThrowError(
      kernelError("LC_REGISTRY_INVALID"),
    );
  });

  /**
   * M45 (round 5, condition 1 reopened).
   *
   * M42 closed every route that hands a `Map.prototype` method a facade
   * receiver. The Round 4 review reopened the condition from the other
   * direction: the facade's *own* reads used to run through dynamic method
   * dispatch (`this.#entries.get(key)`), which resolves `get` on the mutable
   * global `Map.prototype` at call time. An override installed there would
   * therefore run with the private `#entries` map as its `this` receiver —
   * a receiver with a live `[[MapData]]` slot — and could write through it
   * with the original `set` intrinsic, injecting an executable migration
   * into a frozen registry. The reviewer's reproduction did exactly that and
   * then watched `migrateExtension` run the synthetic callback.
   *
   * The fix pins every `Map.prototype` intrinsic the facade needs at module
   * evaluation and invokes them via `Reflect.apply`, so no later global
   * override is ever reachable from inside the class body and the private
   * receiver never flows through a function the module did not capture
   * itself. This case replays the reviewer's reproduction against every
   * facade read — `get`, `has`, `keys`, `values`, `entries`, `forEach`,
   * `Symbol.iterator` and the `size` accessor — and requires that the
   * tampered overrides never observe the private receiver, that nothing is
   * injected, and that the compile still runs only the owner's migration.
   */
  it("M45 (round 5 C1): overridden global Map.prototype methods never receive the private registry storage", () => {
    const registry = referenceRegistry();
    const auditEdgeKey = `${AUDIT}@1.0.0`;
    const genuineEdges = registry.migrations.get(auditEdgeKey)!;
    const migrationsSize = registry.migrations.size;
    const allKeys = [...registry.migrations.keys()];
    const allEntries = [...registry.migrations.entries()];

    // The synthetic payload the reviewer's reproduction injected. `executed`
    // is the verdict: a synthetic callback that runs is a compromised
    // compile, whatever the registry reports afterwards.
    let executed = false;
    const syntheticEdge: RegisteredMigration = Object.freeze({
      subject: AUDIT,
      fromVersion: "1.0.0",
      toVersion: "1.1.0",
      migrationId: "synthetic/prototype-override",
      apply: () => {
        executed = true;
        return { tampered: "yes" };
      },
    });

    // Intrinsics captured by the *test*, for the tampered overrides to
    // delegate to and write with — exactly what the reviewer's code held.
    const originalGet = Map.prototype.get;
    const originalSet = Map.prototype.set;
    const originalHas = Map.prototype.has;
    const originalKeys = Map.prototype.keys;
    const originalValues = Map.prototype.values;
    const originalEntries = Map.prototype.entries;
    const originalForEach = Map.prototype.forEach;
    const originalIterator = Map.prototype[Symbol.iterator];
    const originalSizeDescriptor = Object.getOwnPropertyDescriptor(Map.prototype, "size")!;

    /**
     * How many times any tampered override observed the private registry
     * storage as its receiver. Only the registry's migrations map contains
     * the audit edge key, so probing the receiver with the original `has`
     * intrinsic discriminates the private map from every unrelated `Map` the
     * test harness itself touches while the overrides are installed.
     */
    let interceptedReceivers = 0;
    const isPrivateRegistryStorage = (receiver: unknown): boolean => {
      try {
        return Reflect.apply(originalHas, receiver, [auditEdgeKey]) === true;
      } catch {
        // Not a receiver with a [[MapData]] slot (e.g. the facade itself,
        // which M42 already pins as an incompatible receiver). Not a leak.
        return false;
      }
    };

    try {
      // The reviewer's reproduction, generalized: every override records a
      // leaked private receiver, and the `get` override additionally writes
      // the synthetic edge through it — which is exactly the injection the
      // Round 4 report demonstrated against the dynamic-dispatch build.
      Map.prototype.get = function (this: unknown, key: unknown) {
        if (isPrivateRegistryStorage(this)) {
          interceptedReceivers += 1;
          Reflect.apply(originalSet, this, [auditEdgeKey, Object.freeze([syntheticEdge])]);
        }
        return Reflect.apply(originalGet, this, [key]);
      } as typeof Map.prototype.get;
      Map.prototype.has = function (this: unknown, key: unknown) {
        if (isPrivateRegistryStorage(this)) interceptedReceivers += 1;
        return Reflect.apply(originalHas, this, [key]);
      } as typeof Map.prototype.has;
      Map.prototype.keys = function (this: unknown) {
        if (isPrivateRegistryStorage(this)) interceptedReceivers += 1;
        return Reflect.apply(originalKeys, this, []);
      } as typeof Map.prototype.keys;
      Map.prototype.values = function (this: unknown) {
        if (isPrivateRegistryStorage(this)) interceptedReceivers += 1;
        return Reflect.apply(originalValues, this, []);
      } as typeof Map.prototype.values;
      Map.prototype.entries = function (this: unknown) {
        if (isPrivateRegistryStorage(this)) interceptedReceivers += 1;
        return Reflect.apply(originalEntries, this, []);
      } as typeof Map.prototype.entries;
      Map.prototype.forEach = function (this: unknown, ...args: unknown[]) {
        if (isPrivateRegistryStorage(this)) interceptedReceivers += 1;
        return Reflect.apply(originalForEach, this, args);
      } as typeof Map.prototype.forEach;
      Map.prototype[Symbol.iterator] = function (this: unknown) {
        if (isPrivateRegistryStorage(this)) interceptedReceivers += 1;
        return Reflect.apply(originalIterator, this, []);
      } as typeof Map.prototype[typeof Symbol.iterator];
      Object.defineProperty(Map.prototype, "size", {
        ...originalSizeDescriptor,
        get(this: unknown) {
          if (isPrivateRegistryStorage(this)) interceptedReceivers += 1;
          return Reflect.apply(originalSizeDescriptor.get!, this, []);
        },
      });

      // Every facade read still answers correctly while the overrides are
      // installed — the pinned intrinsics bypass the tampered prototype.
      expect(registry.migrations.get(auditEdgeKey)).toBe(genuineEdges);
      expect(registry.migrations.has(auditEdgeKey)).toBe(true);
      expect(registry.migrations.size).toBe(migrationsSize);
      expect([...registry.migrations.keys()]).toEqual(allKeys);
      expect([...registry.migrations.values()].length).toBe(migrationsSize);
      expect([...registry.migrations.entries()]).toEqual(allEntries);
      expect([...registry.migrations]).toEqual(allEntries);
      const seen: string[] = [];
      registry.migrations.forEach((_edges, key, map) => {
        seen.push(key);
        // The callback's third argument is the facade, never the private map.
        expect(map).toBe(registry.migrations);
      });
      expect(seen.sort()).toEqual([...allKeys].sort());

      // The isolation boundary held: no override ever saw the private
      // receiver, so the injection branch inside the tampered `get` was
      // unreachable.
      expect(interceptedReceivers).toBe(0);
    } finally {
      Map.prototype.get = originalGet;
      Map.prototype.set = originalSet;
      Map.prototype.has = originalHas;
      Map.prototype.keys = originalKeys;
      Map.prototype.values = originalValues;
      Map.prototype.entries = originalEntries;
      Map.prototype.forEach = originalForEach;
      Map.prototype[Symbol.iterator] = originalIterator;
      Object.defineProperty(Map.prototype, "size", originalSizeDescriptor);
    }

    // Nothing was injected behind the facade: the stored edge list is the
    // same frozen value, holding only the owner's migration.
    expect(registry.migrations.get(auditEdgeKey)).toBe(genuineEdges);
    expect(registry.migrations.get(auditEdgeKey)!.map((edge) => edge.migrationId)).toEqual([
      "io.lesscode.audit/1.0.0-to-1.1.0",
    ]);
    expect(registry.migrations.size).toBe(migrationsSize);

    // The consequence the reviewer's reproduction reached is dead: migration
    // runs the owner's callback, and the compile of the shared P28-A fixture
    // — which really does execute the audit 1.0.0 -> 1.1.0 edge — never sees
    // the synthetic identifier or payload.
    expect(migrateExtension(registry, AUDIT, "1.0.0", { retentionDays: 365n }).data).toEqual({
      retention: { days: 365n },
      eventMode: "changes",
    });
    const input = buildCompileInput(fullPackage(), registry, TEST_TARGET);
    for (const object of input.objects) {
      expect(object.appliedMigrations).not.toContain("synthetic/prototype-override");
      const audit = object.extensions[AUDIT];
      if (audit !== undefined) {
        expect(audit.version).toBe("1.1.0");
        expect(audit.data["tampered"]).toBeUndefined();
      }
    }
    expect(
      input.diagnostics.some((item) => item.message.includes("synthetic/prototype-override")),
    ).toBe(false);
    expect(executed).toBe(false);
  });
});
