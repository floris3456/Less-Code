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
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CompileBlockedError,
  buildCompileInput,
  canonicalPackageYaml,
  canonicalSourceHash,
  canonicalYaml,
  canonicalYamlBytes,
  canonicalize,
  claimNamespace,
  normalizeValue,
  packageSemanticHash,
  packageSourceHash,
  parseCanonicalYaml,
  parseKernelPackage,
  registerExtension,
  registerKind,
  resolveReferences,
  semanticHash,
  sha256Bytes,
  validateReferences,
  type KernelPackage,
  type KernelRef,
  type LcValue,
} from "../src/index.ts";
import {
  DEMO_DECIMAL,
  decimalPackageSource,
  packageSource,
} from "./support/kernel-source.ts";
import {
  TEST_TARGET,
  fullPackage,
  objectById,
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
