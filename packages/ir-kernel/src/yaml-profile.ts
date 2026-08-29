/**
 * The strict canonical-YAML *reader* profile (P3-C-004).
 *
 * ## Why this file exists: divergence-by-rejection
 *
 * The canonical source form is derived, never authored (see
 * `canonical-yaml.ts`): it is emitted by a behaviour-for-behaviour port of
 * the PyYAML-based reference emitter. Reading, however, is not symmetric.
 * The accepted P28-A reference reads with PyYAML, which implements the
 * **YAML 1.1** implicit resolvers; the `yaml` package used here implements
 * the **YAML 1.2 core schema**. On the documents the emitter produces the two
 * agree exactly, but on hand-authored documents they disagree on a family of
 * ambiguous plain scalars, for example:
 *
 * | source     | PyYAML 1.1 (reference) | `yaml` 1.2 core (here) |
 * |------------|------------------------|------------------------|
 * | `012`      | integer 10 (octal)     | integer 12 (decimal)   |
 * | `0b1010`   | integer 10             | string `"0b1010"`      |
 * | `0o17`     | string `"0o17"`        | integer 15             |
 * | `1_000`    | integer 1000           | string `"1_000"`       |
 * | `1:30`     | integer 90 (sexagesimal)| string `"1:30"`       |
 * | `0x1_F`    | integer 31             | string `"0x1_F"`       |
 * | `tRuE`     | boolean true           | string `"tRuE"`        |
 * | `1_0.5`    | float 10.5             | string `"1_0.5"`       |
 *
 * A hash computed over a value that the two readers disagree about is a
 * silent cross-implementation divergence — exactly the failure mode the
 * canonical profile exists to prevent. Emulating YAML 1.1 in TypeScript would
 * trade one silent divergence for a larger, less auditable one, so this
 * kernel **fails closed instead**: every construct where the two readers may
 * disagree, and every construct the canonical emitter never produces, is
 * rejected with `LC_PARSE_ERROR`.
 *
 * This is a deliberate, documented divergence from the more permissive
 * reference. It is one-directional: **every document this profile accepts is
 * read identically by the reference**; the profile only refuses documents the
 * reference would have accepted with a host-specific meaning. No document
 * that the canonical emitter can produce is affected, and the P28-A source
 * fixtures (`fixtures/source/**`, `fixtures/purchase-approval.full.yaml`,
 * `fixtures/compatibility/*`) contain no rejected construct — they use only
 * double-quoted strings, strict decimal integers and lowercase `true`/`false`.
 *
 * ## Rejection list
 *
 * 1. **Any explicit tag** (`!!str`, `!!float`, `!custom`, verbatim `!<...>`).
 *    The canonical emitter emits no explicit tags at all, so the accepted tag
 *    set is exactly the implicitly-resolved core set (map, seq, str, int,
 *    bool, null).
 * 2. **Anchors and aliases** (`&a`, `*a`). Canonical emission never produces
 *    them (`ignore_aliases` is always true in the reference dumper), and an
 *    alias makes a document's meaning depend on sharing rather than content.
 * 3. **Merge keys** (`<<`). PyYAML expands them; the YAML 1.2 core schema
 *    reads `<<` as an ordinary key. Same bytes, different value.
 * 4. **`%YAML` / `%TAG` directives.** A version directive would change the
 *    resolver under the reader's feet.
 * 5. **Multiple documents in one source.** The canonical form is exactly one
 *    document.
 * 6. **The YAML 1.1 `value` key `=`**, which PyYAML resolves to
 *    `tag:yaml.org,2002:value` and then fails to construct, while this reader
 *    reads an ordinary string.
 * 7. **Ambiguous plain scalars** — see {@link checkPlainScalar}. Plain
 *    scalars are accepted only when they are unambiguously the same value in
 *    both readers: `null` spellings (`` / `~` / `null` / `Null` / `NULL`),
 *    lowercase `true` / `false`, and strict decimal integers
 *    (`-?(0|[1-9][0-9]*)`).
 *
 * Plain scalars that *this* reader resolves to a float (`19.99`, `.inf`,
 * `1.0e5`) are handed to the value domain, which rejects them with
 * `LC_RAW_FLOAT_REJECTED`. For most of them the reference rejects too (as a
 * raw float); for the few it reads as a string (`1.0e5`, whose exponent has
 * no explicit sign and so misses the YAML 1.1 float resolver) this kernel is
 * again the stricter of the two. The direction is what matters: the profile
 * never accepts a document the reference would read differently.
 *
 * Quoted and block scalars are *not* restricted: every YAML version reads
 * them as strings, so they carry no ambiguity.
 */
import { isScalar, parseAllDocuments, visit, type Document, type Scalar } from "yaml";

import { KernelError } from "./errors.js";

/** Plain integer spellings both readers resolve to the same integer. */
const STRICT_INTEGER = /^-?(?:0|[1-9][0-9]*)$/;

/** Plain null spellings shared by YAML 1.1 and the YAML 1.2 core schema. */
const NULL_SPELLINGS = new Set(["", "~", "null", "Null", "NULL"]);

/** Plain boolean spellings the canonical emitter produces. */
const BOOLEAN_SPELLINGS = new Set(["true", "false"]);

/** PyYAML's YAML 1.1 implicit integer resolver (`yaml/resolver.py`). */
const YAML_11_INT =
  /^[-+]?(?:0b[01_]+|0[0-7_]+|(?:0|[1-9][0-9_]*)|0x[0-9a-fA-F_]+|[1-9][0-9_]*(?::[0-5]?[0-9])+)$/;

/** PyYAML's YAML 1.1 implicit float resolver (`yaml/resolver.py`). */
const YAML_11_FLOAT =
  /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*(?:[eE][-+][0-9]+)?|[-+]?\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

/**
 * The reference installs a case-insensitive `true|false` boolean resolver
 * (`lc_ir.canonical.LCYamlLoader`), which the YAML 1.2 core schema does not
 * share beyond `true`/`True`/`TRUE`.
 */
const YAML_11_BOOL = /^(?:true|false)$/i;

function parseError(origin: string, message: string): never {
  throw new KernelError("LC_PARSE_ERROR", `${origin}: ${message}`);
}

/**
 * Reject plain scalars whose value could differ between the reference reader
 * and this one. See the module doc comment for the divergence table.
 */
function checkPlainScalar(node: Scalar, origin: string): void {
  if (node.type !== "PLAIN") return;
  const text = typeof node.source === "string" ? node.source : String(node.value);
  const value: unknown = node.value;

  if (typeof value === "number") {
    // A float in this reader; a float (or a plain string) in the reference.
    // Either way the value domain rejects it — as LC_RAW_FLOAT_REJECTED.
    return;
  }
  if (typeof value === "bigint") {
    if (!STRICT_INTEGER.test(text)) {
      parseError(
        origin,
        `ambiguous plain integer ${JSON.stringify(text)}; canonical integers are ` +
          `"-?(0|[1-9][0-9]*)" (YAML 1.1 and 1.2 readers disagree on this spelling)`,
      );
    }
    return;
  }
  if (value === null) {
    if (!NULL_SPELLINGS.has(text)) {
      parseError(origin, `ambiguous plain null ${JSON.stringify(text)}`);
    }
    return;
  }
  if (typeof value === "boolean") {
    if (!BOOLEAN_SPELLINGS.has(text)) {
      parseError(
        origin,
        `ambiguous plain boolean ${JSON.stringify(text)}; canonical booleans are ` +
          `"true" and "false"`,
      );
    }
    return;
  }
  // Resolved as a string here. Reject it when the YAML 1.1 reference resolver
  // would have produced a number, a boolean or the `value` tag from the same
  // bytes.
  if (text === "=") {
    parseError(
      origin,
      'the YAML 1.1 value key "=" is not part of the canonical profile',
    );
  }
  if (YAML_11_INT.test(text) || YAML_11_FLOAT.test(text) || YAML_11_BOOL.test(text)) {
    parseError(
      origin,
      `ambiguous plain scalar ${JSON.stringify(text)}; the YAML 1.1 reference reader ` +
        `resolves it to a number or boolean, this reader to a string — quote it to ` +
        `make it a string`,
    );
  }
}

function checkDirectives(doc: Document.Parsed, origin: string): void {
  if (doc.directives.yaml.explicit) {
    parseError(origin, "%YAML version directives are not part of the canonical profile");
  }
  const tags = doc.directives.tags;
  const names = Object.keys(tags);
  if (names.length !== 1 || names[0] !== "!!" || tags["!!"] !== "tag:yaml.org,2002:") {
    parseError(origin, "%TAG directives are not part of the canonical profile");
  }
}

function checkNodes(doc: Document.Parsed, origin: string): void {
  const guard = (node: { anchor?: string | undefined; tag?: string | undefined }): void => {
    if (node.anchor !== undefined) {
      parseError(origin, `anchor "&${node.anchor}" is not part of the canonical profile`);
    }
    if (node.tag !== undefined) {
      parseError(origin, `explicit tag "${node.tag}" is not part of the canonical profile`);
    }
  };
  visit(doc, {
    Alias: () => {
      parseError(origin, "aliases are not part of the canonical profile");
    },
    Map: (_key, node) => guard(node),
    Seq: (_key, node) => guard(node),
    Pair: (_key, pair) => {
      if (isScalar(pair.key) && pair.key.value === "<<") {
        parseError(origin, 'merge keys ("<<") are not part of the canonical profile');
      }
    },
    Scalar: (_key, node) => {
      guard(node);
      checkPlainScalar(node, origin);
    },
  });
}

/**
 * Parse one canonical YAML document under the strict reader profile and
 * return the plain JS tree (mappings as `Map`, integers as `bigint`).
 *
 * Duplicate keys are `LC_DUPLICATE_KEY`; everything else this profile refuses
 * is `LC_PARSE_ERROR`.
 */
export function parseStrictYaml(source: string, origin: string): unknown {
  const docs = parseAllDocuments(source, {
    intAsBigInt: true,
    uniqueKeys: true,
    merge: false,
  });
  if (docs.length === 0) {
    parseError(origin, "source contains no YAML document");
  }
  if (docs.length > 1) {
    parseError(origin, `canonical source is exactly one document, found ${docs.length}`);
  }
  const doc = docs[0]!;
  for (const err of doc.errors) {
    if (/unique|duplicate/i.test(err.message)) {
      throw new KernelError("LC_DUPLICATE_KEY", `${origin}: ${err.message}`);
    }
    parseError(origin, err.message);
  }
  for (const warning of doc.warnings) {
    parseError(origin, warning.message);
  }
  checkDirectives(doc, origin);
  checkNodes(doc, origin);
  return doc.toJS({ mapAsMap: true });
}
