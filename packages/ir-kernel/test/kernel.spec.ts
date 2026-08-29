/**
 * IR kernel test suite — failing-first.
 *
 * T01–T20 are the executable closure cases of Phase 3 run P28-A
 * (Less_Code_Research_Phase_03_P28A_IR_Kernel_Closure_2026-08-17.xlsx,
 * "Test Results" sheet), independently mutation-validated by P40-B.
 * M01 encodes the P40-B duplicate-YAML-key mutation case explicitly.
 *
 * Rule: implementation changes to make these pass; cases are never weakened.
 * `it.todo` entries become concrete as the corresponding surface lands.
 */
import { describe, expect, it } from "vitest";

import { KernelError, canonicalize, parsePackage, semanticHash } from "../src/index.ts";

const envelope = (id: string, spec: unknown) => `
apiVersion: lesscode.dev/v1
kind: lesscode.dev/DomainType
metadata:
  id: ${id}
spec: ${JSON.stringify(spec)}
`;

describe("LC-C14N-1 canonical profile", () => {
  // T17
  it("scaled decimal round trip is exact", () => {
    const value = { $type: "lc.decimal", coefficient: "100000", scale: 2 } as const;
    const canonical = canonicalize(value);
    expect(canonical).toContain('"coefficient":"100000"');
    expect(canonical).toContain('"scale":2');
    // Same value canonicalizes identically every time.
    expect(canonicalize(value)).toBe(canonical);
  });

  // T18
  it("raw float is rejected", () => {
    expect(() => parsePackage(envelope("018f0d6e-7b2a-7c31-8b2d-8c4f7e2a1001", { price: 19.99 })))
      .toThrowError(expect.objectContaining({ code: "LC_RAW_FLOAT_REJECTED" }));
  });

  // T02
  it("semantic hash ignores comments and formatting", () => {
    const a = parsePackage(envelope("018f0d6e-7b2a-7c31-8b2d-8c4f7e2a1001", { name: "order" }));
    const commented = `# leading comment\n${envelope("018f0d6e-7b2a-7c31-8b2d-8c4f7e2a1001", { name: "order" })}`;
    const b = parsePackage(commented);
    expect(semanticHash(a[0]!.spec)).toBe(semanticHash(b[0]!.spec));
  });

  // P40-B mutation suite: duplicate-key rejection
  it("M01: duplicate YAML key is rejected", () => {
    const source = `
apiVersion: lesscode.dev/v1
kind: lesscode.dev/DomainType
metadata:
  id: 018f0d6e-7b2a-7c31-8b2d-8c4f7e2a1001
spec:
  name: order
  name: order-duplicate
`;
    expect(() => parsePackage(source))
      .toThrowError(expect.objectContaining({ code: "LC_DUPLICATE_KEY" }));
  });

  // Scaffold-phase placeholder upgraded to a real assertion (not a numbered
  // P28-A case): kernel errors carry stable machine-readable codes.
  it("KernelError carries a stable machine-readable code", () => {
    expect(canonicalize(null)).toBe("null");
    try {
      parsePackage(":\n  - not: [valid");
      expect.unreachable("malformed YAML must throw");
    } catch (err) {
      expect(err).toBeInstanceOf(KernelError);
      expect((err as KernelError).code).toBe("LC_PARSE_ERROR");
    }
  });
});

describe("P28-A closure cases (pending surfaces)", () => {
  it.todo("T01 deterministic parse serialize round trip");
  it.todo("T03 object and ref source reorder is hash stable");
  it.todo("T04 rename preserves id and changes semantic hash");
  it.todo("T05 reparent preserves id");
  it.todo("T06 file move preserves identity and semantic hash");
  it.todo("T07 typed references resolve by id after rename");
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
