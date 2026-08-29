/**
 * IR kernel test suite — the LC-C14N-1 profile cases at the kernel schema
 * surface.
 *
 * T01–T20 are the executable closure cases of Phase 3 run P28-A
 * (Less_Code_Research_Phase_03_P28A_IR_Kernel_Closure_2026-08-17.xlsx,
 * "Test Results" sheet), independently mutation-validated by P40-B.
 * M01 encodes the P40-B duplicate-YAML-key mutation case explicitly.
 *
 * T02, T17, T18 and M01 were originally written against a scaffold envelope
 * parser (`parsePackage`) that has since been removed: it duplicated the
 * kernel schema, validated less, and no production code called it. The cases
 * below are the same cases restated against the real kernel surface
 * (`parseCanonicalYaml` / `parseKernelPackage` / `packageSemanticHash`), each
 * strengthened rather than weakened — see the migration map in the package
 * report.
 *
 * Rule: implementation changes to make these pass; cases are never weakened.
 * `it.todo` entries become concrete as the corresponding surface lands.
 */
import { describe, expect, it } from "vitest";

import {
  KernelError,
  canonicalPackageYaml,
  canonicalYaml,
  canonicalize,
  normalizeValue,
  packageSemanticHash,
  parseCanonicalYaml,
  parseKernelPackage,
  semanticHash,
} from "../src/index.ts";
import {
  DEMO_DECIMAL,
  decimalPackageSource,
  packageSource,
} from "./support/kernel-source.ts";

const kernelError = (code: string) => expect.objectContaining({ code });

describe("LC-C14N-1 canonical profile", () => {
  // T17 — scaled decimals are exact and atomic.
  it("T17 scaled decimal round trip is exact", () => {
    const canonical = canonicalize(DEMO_DECIMAL);
    expect(canonical).toContain('"coefficient":"100000"');
    expect(canonical).toContain('"scale":2');
    expect(canonicalize(DEMO_DECIMAL)).toBe(canonical);

    // The decimal survives a full YAML round trip through the kernel schema
    // with its declared scale intact — 1000.00 never becomes 1000.0 or 1000.
    const source = decimalPackageSource('"100000"', "2");
    const pkg = parseKernelPackage(source);
    expect(pkg.objects[0]!.body["amount"]).toEqual({
      $type: "lc.decimal",
      coefficient: "100000",
      scale: 2n,
    });

    // Canonical re-emission is a fixed point and preserves the exact scale.
    const emitted = canonicalPackageYaml(pkg);
    expect(emitted).toContain('"coefficient": "100000"');
    expect(emitted).toContain('"scale": 2');
    expect(canonicalPackageYaml(parseKernelPackage(emitted))).toBe(emitted);
    expect(packageSemanticHash(parseKernelPackage(emitted))).toBe(packageSemanticHash(pkg));

    // Both accepted scale spellings are the same value.
    expect(semanticHash(DEMO_DECIMAL)).toBe(
      semanticHash({ $type: "lc.decimal", coefficient: "100000", scale: 2n }),
    );

    // A malformed decimal is a rejection, never an ordinary map (F2).
    const malformed: readonly [string, string][] = [
      ['"0100"', "2"], // leading zeros in the coefficient
      ['"-0"', "2"], // negative zero
      ['"+1"', "2"], // explicit plus
      ['"1.5"', "2"], // not an integer
      ['"100000"', "-1"], // negative scale
    ];
    for (const [coefficient, scale] of malformed) {
      expect(() => parseKernelPackage(decimalPackageSource(coefficient, scale))).toThrowError(
        kernelError("LC_ENVELOPE_INVALID"),
      );
    }
    // ...and so is a decimal carrying any key beyond the three canonical ones.
    expect(() =>
      canonicalize({ ...DEMO_DECIMAL, currency: "USD" } as never),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
    expect(() =>
      canonicalize({ $type: "lc.decimal", coefficient: "1" } as never),
    ).toThrowError(kernelError("LC_ENVELOPE_INVALID"));
  });

  // T18 — raw IEEE-754 floats are not canonical IR values.
  it("T18 raw float is rejected", () => {
    expect(() =>
      parseKernelPackage(packageSource('    "price": 19.99')),
    ).toThrowError(kernelError("LC_RAW_FLOAT_REJECTED"));

    // The same rejection at the bare value-domain surface, in both spellings.
    expect(() => canonicalize(19.99 as never)).toThrowError(
      kernelError("LC_RAW_FLOAT_REJECTED"),
    );
    expect(() => normalizeValue({ price: 19.99 } as never)).toThrowError(
      kernelError("LC_RAW_FLOAT_REJECTED"),
    );
    expect(() => canonicalYaml({ price: 19.99 } as never)).toThrowError(
      kernelError("LC_RAW_FLOAT_REJECTED"),
    );
  });

  // T02 — comments, quoting, key order and indentation are presentation.
  it("T02 semantic hash ignores comments and formatting", () => {
    const canonicalForm = packageSource('    "name": "order"');
    const authored = [
      "# leading comment, not semantic",
      "irVersion: \"1.0.0\"",
      "objects:",
      "  - kind: \"io.lesscode.domain/Demo\"   # trailing comment",
      "    id: \"lc:object:demo-001\"",
      "    schemaVersion: '1.0.0'",
      "    name: 'Demo'",
      "    module: \"lc:module:demo\"",
      "    lifecycle: active",
      "    refs: []",
      "    body:",
      "      name: order",
      "    extensions: {}",
      "package:",
      "  name: 'Demo'",
      "  id: \"lc:package:demo\"",
      "  version: \"1.0.0\"",
      "  extensions: {}",
      "",
    ].join("\n");

    // The two sources really are different bytes...
    expect(authored).not.toBe(canonicalForm);

    // ...and none of that difference is semantic.
    const a = parseKernelPackage(canonicalForm);
    const b = parseKernelPackage(authored);
    expect(packageSemanticHash(b)).toBe(packageSemanticHash(a));

    // Layout independence goes further than the hash: the canonical
    // re-emission of both is byte-identical (P3-C-004).
    expect(canonicalPackageYaml(b)).toBe(canonicalPackageYaml(a));
    expect(canonicalPackageYaml(a)).toBe(canonicalForm);
  });

  // P40-B mutation suite: duplicate-key rejection at every nesting level.
  it("M01: duplicate YAML key is rejected", () => {
    // Top-level duplicate.
    expect(() =>
      parseCanonicalYaml(`${packageSource()}"irVersion": "1.0.0"\n`),
    ).toThrowError(kernelError("LC_DUPLICATE_KEY"));

    // Nested block-mapping duplicate.
    expect(() =>
      parseCanonicalYaml(
        ['---', '"body":', '  "name": "order"', '  "name": "order-duplicate"', ''].join("\n"),
      ),
    ).toThrowError(kernelError("LC_DUPLICATE_KEY"));

    // Flow-style duplicate.
    expect(() =>
      parseCanonicalYaml('---\n"body": {"name": "order", "name": "order-duplicate"}\n'),
    ).toThrowError(kernelError("LC_DUPLICATE_KEY"));

    // Duplicate inside a sequence item, i.e. inside an object shard.
    expect(() =>
      parseCanonicalYaml(
        ['---', '"objects":', '- "id": "lc:object:a"', '  "id": "lc:object:b"', ''].join("\n"),
      ),
    ).toThrowError(kernelError("LC_DUPLICATE_KEY"));
  });

  // Not a numbered P28-A case: kernel errors carry stable machine-readable
  // codes, and malformed YAML never escapes as a host exception.
  it("KernelError carries a stable machine-readable code", () => {
    expect(canonicalize(null)).toBe("null");
    try {
      parseCanonicalYaml(":\n  - not: [valid");
      expect.unreachable("malformed YAML must throw");
    } catch (err) {
      expect(err).toBeInstanceOf(KernelError);
      expect((err as KernelError).code).toBe("LC_PARSE_ERROR");
    }
  });
});

// T01 and T03–T07 are concrete in test/parity.spec.ts, run against the
// recorded P28-A golden vectors. The mutation cases live in
// test/mutation.spec.ts and the cross-implementation vectors in
// test/differential.spec.ts.
describe("P28-A closure cases (pending surfaces)", () => {
  it.todo("T08 typed reference kind mismatch blocks compile");
  it.todo("T09 unknown extension is preserved losslessly");
  it.todo("T10 namespace collision is rejected");
  it.todo("T11 old reader / new writer: optional extension is opaque");
  it.todo("T12 old reader / new writer: required extension blocks");
  it.todo("T13 new reader / old writer: kind is migrated");
  it.todo("T14 plugin uninstall fails safely and keeps IR");
  it.todo("T15 extension migration is versioned and idempotent");
  it.todo("T16 unavailable kind version is preserved but blocks");
  it.todo("T19 compiler contract is normalized, not raw source");
  it.todo("T20 shared fixture covers required domains and SecretRef");
});
