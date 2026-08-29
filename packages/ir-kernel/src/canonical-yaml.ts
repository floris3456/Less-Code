/**
 * Deterministic canonical YAML re-emission and source hashing (P3-C-004).
 *
 * The canonical source form of a package is *derived*, never authored: a
 * value is graph-normalized (P3-C-003) and then emitted with a single fixed
 * presentation. Two source trees that differ only in file layout, key order,
 * comments or quoting therefore re-emit to identical bytes and share a source
 * hash.
 *
 * The emission profile is pinned by the accepted P28-A evidence
 * (`raw/canonical_hashes.json` → packageSourceHash, whose input is exactly
 * `fixtures/purchase-approval.full.yaml`):
 *
 * - one explicit document (`---`), block style, 2-space indent, `\n` breaks;
 * - block sequences nested in a mapping are *not* extra-indented;
 * - every string — keys included — is double quoted; integers, booleans and
 *   null are emitted plain; empty collections use flow style (`{}` / `[]`);
 * - long double-quoted scalars fold at column 100 with a trailing `\`;
 * - the document ends with exactly one line break.
 *
 * This is a behaviour-for-behaviour port of PyYAML's block emitter as it is
 * configured by `lc_ir.canonical.canonical_yaml_bytes` in the reference
 * implementation; the column/whitespace/indention bookkeeping below mirrors
 * that emitter because the fold points depend on it.
 *
 * Emission and reading are deliberately *not* symmetric. This emitter
 * reproduces the reference byte for byte; the reader (`yaml-profile.ts`) is
 * strictly narrower than the reference, because PyYAML reads YAML 1.1 and the
 * `yaml` package reads the YAML 1.2 core schema. Every construct where the
 * two readers could disagree is rejected rather than guessed — see the
 * "divergence-by-rejection" doc comment in `yaml-profile.ts`.
 */
import { createHash } from "node:crypto";

import { KernelError } from "./errors.js";
import { normalizeValue } from "./normalize.js";
import {
  compareCodePoints,
  integerFromNumber,
  isLcRecord,
  type LcRecord,
  type LcValue,
} from "./value.js";

/** `default_flow_style=False`, `indent` default. */
const BEST_INDENT = 2;
/** `width=100`. */
const BEST_WIDTH = 100;
/** `line_break="\n"`. */
const LINE_BREAK = "\n";
/** Length of the implicit `!!str` tag, which the simple-key budget counts. */
const STR_TAG_LENGTH = 5;
/** Simple keys must stay below this prepared length, else the `? ` form is used. */
const SIMPLE_KEY_LIMIT = 128;

const ESCAPE_REPLACEMENTS = new Map<string, string>([
  ["\u0000", "0"],
  ["\u0007", "a"],
  ["\u0008", "b"],
  ["\u0009", "t"],
  ["\u000a", "n"],
  ["\u000b", "v"],
  ["\u000c", "f"],
  ["\u000d", "r"],
  ["\u001b", "e"],
  ['"', '"'],
  ["\\", "\\"],
  ["\u0085", "N"],
  ["\u00a0", "_"],
  ["\u2028", "L"],
  ["\u2029", "P"],
]);

const ALWAYS_ESCAPED = new Set(['"', "\\", "\u0085", "\u2028", "\u2029", "\ufeff"]);
const LINE_BREAK_CHARS = /[\n\u0085\u2028\u2029]/;

/** Characters emitted verbatim inside a double-quoted scalar (`allow_unicode=True`). */
function isPrintable(ch: string): boolean {
  return (
    (ch >= "\u0020" && ch <= "\u007e") ||
    (ch >= "\u00a0" && ch <= "\ud7ff") ||
    (ch >= "\ue000" && ch <= "\ufffd")
  );
}

function escapeChar(ch: string): string {
  const replacement = ESCAPE_REPLACEMENTS.get(ch);
  if (replacement !== undefined) return `\\${replacement}`;
  const code = ch.codePointAt(0)!;
  if (code <= 0xff) return `\\x${code.toString(16).toUpperCase().padStart(2, "0")}`;
  if (code <= 0xffff) return `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
  return `\\U${code.toString(16).toUpperCase().padStart(8, "0")}`;
}

function plainScalarText(value: LcValue): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return value.toString(10);
    case "number":
      // Unreachable for validated input (normalization turns every canonical
      // number into a bigint); kept as a fail-closed guard.
      return integerFromNumber(value, "$").toString(10);
    default:
      throw new KernelError(
        "LC_ENVELOPE_INVALID",
        `unsupported scalar for canonical YAML: ${typeof value}`,
      );
  }
}

interface NodeContext {
  /** True when the node is the value or key of a block mapping. */
  readonly mapping: boolean;
  /** True when the node is a mapping key written in the `key:` form. */
  readonly simpleKey: boolean;
  /** True for the document's root node (drives the `...` end marker). */
  readonly root: boolean;
}

const ROOT_CONTEXT: NodeContext = { mapping: false, simpleKey: false, root: true };
const VALUE_CONTEXT: NodeContext = { mapping: false, simpleKey: false, root: false };
const MAPPING_VALUE_CONTEXT: NodeContext = { mapping: true, simpleKey: false, root: false };
const SIMPLE_KEY_CONTEXT: NodeContext = { mapping: true, simpleKey: true, root: false };

class CanonicalYamlEmitter {
  private readonly chunks: string[] = [];
  private column = 0;
  private whitespace = true;
  private indention = true;
  private indent: number | null = null;
  private readonly indents: (number | null)[] = [];
  private mappingContext = false;
  private simpleKeyContext = false;
  private rootContext = false;
  /**
   * Set when the document's root node is written as a *plain* scalar, which
   * leaves the document open-ended: the reference emitter then closes the
   * stream with an explicit `...` marker, because `--- false` alone could
   * otherwise absorb whatever follows it. Only `null`, booleans and integers
   * are emitted plain, so this is exactly the root-scalar-not-a-string case.
   */
  private openEnded = false;

  emitDocument(value: LcValue): string {
    this.writeIndent();
    this.writeIndicator("---", true);
    this.emitNode(value, ROOT_CONTEXT);
    this.writeIndent();
    if (this.openEnded) {
      this.writeIndicator("...", true);
      this.writeIndent();
    }
    return this.chunks.join("");
  }

  private write(data: string): void {
    this.chunks.push(data);
  }

  private writeLineBreak(): void {
    this.whitespace = true;
    this.indention = true;
    this.column = 0;
    this.write(LINE_BREAK);
  }

  private writeIndent(): void {
    const indent = this.indent ?? 0;
    if (
      !this.indention ||
      this.column > indent ||
      (this.column === indent && !this.whitespace)
    ) {
      this.writeLineBreak();
    }
    if (this.column < indent) {
      this.whitespace = true;
      this.write(" ".repeat(indent - this.column));
      this.column = indent;
    }
  }

  private writeIndicator(
    indicator: string,
    needWhitespace: boolean,
    whitespace = false,
    indention = false,
  ): void {
    const data = this.whitespace || !needWhitespace ? indicator : ` ${indicator}`;
    this.whitespace = whitespace;
    this.indention = this.indention && indention;
    this.column += data.length;
    this.write(data);
  }

  private increaseIndent(flow: boolean, indentless: boolean): void {
    this.indents.push(this.indent);
    if (this.indent === null) {
      this.indent = flow ? BEST_INDENT : 0;
    } else if (!indentless) {
      this.indent += BEST_INDENT;
    }
  }

  private decreaseIndent(): void {
    this.indent = this.indents.pop() ?? null;
  }

  private emitNode(value: LcValue, context: NodeContext): void {
    this.mappingContext = context.mapping;
    this.simpleKeyContext = context.simpleKey;
    this.rootContext = context.root;
    if (Array.isArray(value)) {
      if (value.length === 0) {
        this.writeIndicator("[", true, true);
        this.writeIndicator("]", false);
        return;
      }
      this.emitBlockSequence(value);
      return;
    }
    if (isLcRecord(value)) {
      const keys = Object.keys(value).sort(compareCodePoints);
      if (keys.length === 0) {
        this.writeIndicator("{", true, true);
        this.writeIndicator("}", false);
        return;
      }
      this.emitBlockMapping(value, keys);
      return;
    }
    this.emitScalar(value);
  }

  /**
   * Scalars are emitted one indent level deeper than their parent, which is
   * the indent a folded double-quoted scalar continues on.
   */
  private emitScalar(value: LcValue): void {
    this.increaseIndent(true, false);
    if (typeof value === "string") {
      this.writeDoubleQuoted(value, !this.simpleKeyContext);
    } else {
      this.writePlain(plainScalarText(value));
    }
    this.decreaseIndent();
  }

  private emitBlockSequence(items: readonly LcValue[]): void {
    const indentless = this.mappingContext && !this.indention;
    this.increaseIndent(false, indentless);
    for (const item of items) {
      this.writeIndent();
      this.writeIndicator("-", true, false, true);
      this.emitNode(item, VALUE_CONTEXT);
    }
    this.decreaseIndent();
  }

  private emitBlockMapping(record: LcRecord, keys: readonly string[]): void {
    this.increaseIndent(false, false);
    for (const key of keys) {
      const child = record[key];
      if (child === undefined) continue;
      this.writeIndent();
      if (isSimpleKey(key)) {
        this.emitNode(key, SIMPLE_KEY_CONTEXT);
        this.writeIndicator(":", false);
      } else {
        this.writeIndicator("?", true, false, true);
        this.emitNode(key, MAPPING_VALUE_CONTEXT);
        this.writeIndent();
        this.writeIndicator(":", true, false, true);
      }
      this.emitNode(child, MAPPING_VALUE_CONTEXT);
    }
    this.decreaseIndent();
  }

  /**
   * Plain (unquoted) scalar. Only `null`, `true`, `false` and integers are
   * emitted plain, so the text never contains spaces or line breaks and the
   * folding branches of the reference emitter cannot be reached.
   */
  private writePlain(text: string): void {
    if (this.rootContext) this.openEnded = true;
    if (text.length === 0) return;
    if (!this.whitespace) {
      this.column += 1;
      this.write(" ");
    }
    this.whitespace = false;
    this.indention = false;
    this.column += text.length;
    this.write(text);
  }

  private writeDoubleQuoted(text: string, split: boolean): void {
    const chars = Array.from(text);
    this.writeIndicator('"', true);
    let start = 0;
    let end = 0;
    while (end <= chars.length) {
      const ch = end < chars.length ? chars[end]! : null;
      if (ch === null || ALWAYS_ESCAPED.has(ch) || !isPrintable(ch)) {
        if (start < end) {
          const data = chars.slice(start, end).join("");
          this.column += end - start;
          this.write(data);
          start = end;
        }
        if (ch !== null) {
          const data = escapeChar(ch);
          this.column += data.length;
          this.write(data);
          start = end + 1;
        }
      }
      if (
        split &&
        end > 0 &&
        end < chars.length - 1 &&
        (ch === " " || start >= end) &&
        this.column + (end - start) > BEST_WIDTH
      ) {
        const carried = Math.max(end - start, 0);
        const data = `${chars.slice(start, end).join("")}\\`;
        if (start < end) start = end;
        this.column += carried + 1;
        this.write(data);
        this.writeIndent();
        this.whitespace = false;
        this.indention = false;
        if (chars[start] === " ") {
          this.column += 1;
          this.write("\\");
        }
      }
      end += 1;
    }
    this.writeIndicator('"', false);
  }
}

/**
 * A key is written as `"key": value` when its prepared length fits the
 * simple-key budget and it is neither empty nor multi-line; otherwise the
 * explicit `? key` / `: value` form is used.
 */
function isSimpleKey(key: string): boolean {
  const length = STR_TAG_LENGTH + Array.from(key).length;
  return length < SIMPLE_KEY_LIMIT && key.length > 0 && !LINE_BREAK_CHARS.test(key);
}

/**
 * Deterministic canonical YAML text of a value (P3-C-004). The value is
 * graph-normalized first, so layout and authoring order cannot leak in.
 */
export function canonicalYaml(value: LcValue): string {
  const text = new CanonicalYamlEmitter().emitDocument(normalizeValue(value));
  return text.endsWith(LINE_BREAK) ? text : `${text}${LINE_BREAK}`;
}

/** UTF-8 bytes of {@link canonicalYaml}. */
export function canonicalYamlBytes(value: LcValue): Uint8Array {
  return new TextEncoder().encode(canonicalYaml(value));
}

/**
 * SHA-256 over an arbitrary byte string, "sha256:"-prefixed.
 *
 * This is plain byte hashing with no canonical semantics whatsoever. It is
 * exported so callers that already hold canonical bytes (for example from
 * {@link canonicalYamlBytes}) can hash them without a second emission, and so
 * that "hash these bytes" can never be confused with "hash this value's
 * canonical source form" — for the latter use {@link canonicalSourceHash}.
 */
export function sha256Bytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * SHA-256 over the deterministic canonical YAML re-emission of a value,
 * "sha256:"-prefixed (P3-C-004).
 *
 * Unlike {@link semanticHash} the canonical source hash is sensitive to the
 * canonical *presentation*; it is stable under file moves, sharding and
 * re-ordering because those are normalized away before emission. It is the
 * hash `packageSourceHash` is built on.
 */
export function canonicalSourceHash(value: LcValue): string {
  return sha256Bytes(canonicalYamlBytes(value));
}
