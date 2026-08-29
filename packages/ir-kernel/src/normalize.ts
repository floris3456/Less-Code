/**
 * Graph normalization of canonical values (P3-C-003).
 *
 * Source discovery order, file layout and authoring order are presentation,
 * not identity (P3-C-004). Before a package is hashed or re-emitted it is
 * put into a single canonical shape:
 *
 * - map keys are ordered lexicographically by Unicode code point;
 * - the `objects` list *at the document root* is ordered by stable object ID;
 * - every list whose key is `refs` is ordered by the typed-reference tuple
 *   (role, target, expectedKind, required);
 * - all other arrays keep their authored order, because for those the order
 *   *is* the meaning;
 * - integers are normalized to arbitrary-precision `bigint`;
 * - typed scaled decimals are atomic: exactly `$type`, `coefficient`,
 *   `scale`, with `scale` in the canonical `bigint` spelling.
 *
 * This is a behaviour-for-behaviour port of `lc_ir.canonical.canonicalize`
 * from the accepted P28-A reference implementation.
 *
 * ### The two ordering rules are scoped differently, and deliberately so
 *
 * The reference tests the two rules against different things
 * (`canonical.py:190` and `:199`):
 *
 * ```python
 * if path == ("objects",):        # exact path: the root objects list only
 * if path and path[-1] == "refs": # last segment: any key named "refs"
 * ```
 *
 * So `objects` is a *root-only* rule — a domain body's own `objects` field
 * keeps its authored order — while `refs` is a *reserved key name* across the
 * entire document: a list under a key named `refs` is reordered wherever it
 * appears, including inside a domain body and inside an opaque extension
 * payload. This port reproduces both scopes exactly; the asymmetry is the
 * reference's, not this module's, and it is load-bearing for the recorded
 * evidence (the `graph/refs-order` differential vector is a *root-level*
 * `$.refs`, i.e. not under `objects` at all, and its recorded golden is
 * sorted).
 *
 * The practical consequence for authors: `refs` is not a name a domain or an
 * extension may use for an order-significant list. See the mutation suite
 * case M35, which pins every scope of both rules against the reference.
 *
 * ### The ruling: divergence-by-rejection is *layered*, and this layer keeps parity
 *
 * The document-wide `refs` rule is faithful to the reference but hazardous
 * for authored packages: a domain body field or an opaque extension payload
 * named `refs` is domain-owned data whose order may be its meaning, and this
 * module would reorder it on the way to a semantic hash without telling
 * anyone. Two ways out were available, and only one of them is compatible
 * with the recorded evidence:
 *
 * 1. Narrow the rule here to the exact kernel path `$.objects[].refs`.
 *    **Rejected.** It contradicts the reference (`canonical.py:199`) and it
 *    breaks an immutable golden: the `graph/refs-order` differential vector is
 *    a root-level `$.refs`, recorded *sorted*. Full reference parity on
 *    arbitrary `LcValue`s is the contract of this layer, and hashes recorded
 *    against the reference are not renegotiable.
 * 2. Keep this layer at full parity and fail closed one layer up.
 *    **Adopted.** The *kernel package* boundary — `toKernelPackage`, and so
 *    `parseKernelPackage`, `loadSourceTree` and every branded-package hash and
 *    emission route — rejects a map key named exactly `refs` anywhere other
 *    than `$.objects[].refs`, with `LC_ENVELOPE_INVALID`. Authors are told to
 *    rename the field instead of having their order silently rewritten.
 *
 * So the two layers deliberately differ, and the split is the point:
 * `normalizeValue`/`canonicalize`/`semanticHash` on an arbitrary value stay
 * bit-for-bit with the reference (they must — the goldens say so), while the
 * narrower, authored, strict-profile surface refuses the inputs on which that
 * parity would cost silent data corruption. This is the same shape as the
 * strict YAML reader profile in `yaml-profile.ts`: parity where the value
 * domain is shared, rejection where a shared answer cannot be trusted.
 *
 * The rejection site and its rationale live in `graph.ts`
 * (`assertRefsKeyIsReserved`). The mutation suite pins both halves: M35 pins
 * this layer's document-wide ordering (unchanged), M41 pins the package
 * boundary's rejection and cross-asserts that the two layers diverge.
 */
import { KernelError } from "./errors.js";
import {
  DECIMAL_TYPE,
  canonicalize,
  compareCodePoints,
  integerFromNumber,
  isLcRecord,
  sha256Utf8,
  validateCanonicalValue,
  validateDecimal,
  type LcRecord,
  type LcValue,
} from "./value.js";

/** Python truthiness, used by the recorded reference reference-ordering key. */
function truthy(value: LcValue | undefined): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return true;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return Object.keys(value).length > 0;
}

function refField(value: LcValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function objectSortKey(item: LcValue): string {
  if (!isLcRecord(item)) return "";
  const id = item["id"];
  return typeof id === "string" ? id : "";
}

/**
 * Typed-reference ordering key: (role, target, expectedKind, required) with
 * the canonical JSON of the reference as a total-order tiebreak.
 */
function refSortKey(item: LcValue): readonly [string, string, string, number, string] {
  if (!isLcRecord(item)) return ["", "", "", 0, canonicalize(item)];
  return [
    refField(item["role"]),
    refField(item["target"]),
    refField(item["expectedKind"]),
    truthy(item["required"]) ? 1 : 0,
    canonicalize(item),
  ];
}

function compareRefs(a: LcValue, b: LcValue): number {
  const left = refSortKey(a);
  const right = refSortKey(b);
  for (let i = 0; i < 3; i += 1) {
    const cmp = compareCodePoints(left[i] as string, right[i] as string);
    if (cmp !== 0) return cmp;
  }
  if (left[3] !== right[3]) return left[3] - right[3];
  return compareCodePoints(left[4], right[4]);
}

function pathText(path: readonly string[]): string {
  return path.length === 0 ? "$" : `$.${path.join(".")}`;
}

/**
 * Return the graph-normalized form of a canonical value (P3-C-003).
 *
 * The value is first run through the strict LC-C14N-1 value-domain validator
 * (see `value.ts`), so normalization only ever sees values the reference can
 * also represent.
 *
 * `path` is the location of `value` inside the package; callers normalizing a
 * whole package pass the default (root), which is what makes the top-level
 * `objects` list — and only that list — order by stable ID.
 */
export function normalizeValue(value: LcValue, path: readonly string[] = []): LcValue {
  validateCanonicalValue(value, pathText(path));
  return normalizeInner(value, path);
}

function normalizeInner(value: LcValue, path: readonly string[]): LcValue {
  if (value === null) return null;
  switch (typeof value) {
    case "boolean":
    case "bigint":
    case "string":
      return value;
    case "number":
      // Validated above: a raw number is canonical only as a safe integer.
      return integerFromNumber(value, pathText(path));
    case "object":
      break;
    default:
      throw new KernelError(
        "LC_ENVELOPE_INVALID",
        `unsupported value type at ${pathText(path)}: ${typeof value}`,
      );
  }

  if (Array.isArray(value)) {
    const itemPath = [...path, "[]"];
    const items = value.map((item) => normalizeInner(item, itemPath));
    if (path.length === 1 && path[0] === "objects") {
      return [...items].sort((a, b) => compareCodePoints(objectSortKey(a), objectSortKey(b)));
    }
    if (path.length > 0 && path[path.length - 1] === "refs") {
      return [...items].sort(compareRefs);
    }
    return items;
  }
  const record = value as LcRecord;
  if (record["$type"] === DECIMAL_TYPE) {
    const { coefficient, scale } = validateDecimal(record, pathText(path));
    return { $type: DECIMAL_TYPE, coefficient, scale };
  }
  const out: Record<string, LcValue> = {};
  for (const key of Object.keys(record).sort(compareCodePoints)) {
    out[key] = normalizeInner(record[key]!, [...path, key]);
  }
  return out;
}

/**
 * The LC-C14N-1 semantic hash: SHA-256 over the canonical compact JSON of the
 * *graph-normalized* value, "sha256:"-prefixed (P3-C-001, P3-C-003).
 *
 * Normalization is part of the definition, not a step callers must remember:
 * this mirrors the reference, whose `semantic_hash` hashes
 * `canonical_json_bytes`, which canonicalizes (and therefore graph-normalizes)
 * its input. Because {@link normalizeValue} is idempotent, this makes
 * `semanticHash(v) === semanticHash(normalizeValue(v))` hold for *every* value
 * in the domain — including the two accepted decimal `scale` spellings and
 * the order-normalized `objects` and `refs` lists.
 *
 * {@link canonicalize} remains the pure serializer of an already-normalized
 * value; use it when the normalization step has already happened.
 */
export function semanticHash(value: LcValue): string {
  return sha256Utf8(canonicalize(normalizeValue(value)));
}
