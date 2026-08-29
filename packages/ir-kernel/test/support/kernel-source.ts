/**
 * Minimal canonical kernel package sources for the schema-level tests.
 *
 * The P28-A golden fixtures under `test/fixtures/p28a/` are immutable
 * acceptance criteria and are used as-is by `parity.spec.ts`. These helpers
 * exist for the *mutation* cases, which need a valid package to mutate one
 * thing at a time; they are written in the canonical presentation (explicit
 * document start, every string double quoted, lexicographic keys) so that a
 * mutation is the only difference from a canonical document.
 */

/** Stable ID of the single object in {@link packageSource}. */
export const DEMO_OBJECT_ID = "lc:object:demo-001";

/** Stable ID of the package built by {@link packageSource}. */
export const DEMO_PACKAGE_ID = "lc:package:demo";

/**
 * A canonical single-object package whose object body is `bodyLines`
 * (already indented to four spaces, or `"{}"` for an empty body).
 */
export function packageSource(bodyLines = "    {}"): string {
  const body = bodyLines.startsWith("    {}") ? ` {}` : `\n${bodyLines}`;
  return `---
"irVersion": "1.0.0"
"objects":
- "body":${body}
  "extensions": {}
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
}

/** A canonical package whose object body is a single `"amount"` decimal. */
export function decimalPackageSource(coefficient: string, scale: string): string {
  return packageSource(
    [
      `    "amount":`,
      `      "$type": "lc.decimal"`,
      `      "coefficient": ${coefficient}`,
      `      "scale": ${scale}`,
    ].join("\n"),
  );
}

/** The typed value domain form of a well-formed decimal. */
export const DEMO_DECIMAL = {
  $type: "lc.decimal",
  coefficient: "100000",
  scale: 2,
} as const;
