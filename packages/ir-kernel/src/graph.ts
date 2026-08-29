/**
 * The stable kernel envelope and the normalized package graph
 * (P3-C-001 identity, P3-C-003 normalization, P3-C-004 layout independence).
 *
 * A package is `irVersion` + a package header + a flat set of semantic
 * objects. Objects carry an immutable stable ID that is never derived from a
 * name, a module or a file path: renaming, reparenting and moving a shard
 * between files all preserve identity, and only the first two change the
 * semantic hash.
 *
 * The structural rules enforced here are the executable form of
 * `schemas/kernel-envelope.schema.json` from the accepted P28-A evidence.
 */
import { canonicalSourceHash, canonicalYaml } from "./canonical-yaml.js";
import { KernelError } from "./errors.js";
import { semanticHash } from "./normalize.js";
import {
  canonicalize,
  compareCodePoints,
  isLcRecord,
  validateCanonicalValue,
  type LcRecord,
  type LcValue,
} from "./value.js";
import { parseStrictYaml } from "./yaml-profile.js";

/** The only IR version this kernel speaks. */
export const IR_VERSION = "1.0.0";

const STABLE_ID_RE = /^lc:[a-z][a-z0-9-]*:[A-Za-z0-9._:-]+$/;
const NAMESPACE_RE = /^[a-z][a-z0-9]*(?:\.[a-z0-9-]+)+$/;
const KIND_RE = /^[a-z][a-z0-9]*(?:\.[a-z0-9-]+)+\/[A-Za-z][A-Za-z0-9]*$/;
const ROLE_RE = /^[a-z][a-z0-9]*(?:\.[a-z0-9-]+)+:[A-Za-z][A-Za-z0-9]*$/;
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export const LIFECYCLES = ["active", "deprecated", "removed"] as const;
export type KernelLifecycle = (typeof LIFECYCLES)[number];

/** Extension payload carried by a package or object (P3-C-002). */
export type ExtensionEnvelope = {
  /** Exact semantic version of the extension schema the data was written for. */
  readonly version: string;
  /** Required extensions block compilation when unavailable; optional ones stay opaque. */
  readonly required: boolean;
  readonly data: LcRecord;
};

/** A typed, directed reference to another object, resolved by stable ID. */
export type KernelRef = {
  readonly role: string;
  readonly target: string;
  readonly expectedKind: string;
  readonly required: boolean;
};

/** A semantic object: stable identity plus kind-owned body and extensions. */
export type KernelObject = {
  /** Immutable stable object ID. Never derived from paths, names or modules. */
  readonly id: string;
  readonly kind: string;
  readonly schemaVersion: string;
  /** Display name — semantic content, but not identity. */
  readonly name: string;
  /** Owning module — semantic content, but not identity. */
  readonly module: string;
  readonly lifecycle: KernelLifecycle;
  readonly refs: readonly KernelRef[];
  readonly body: LcRecord;
  readonly extensions: Readonly<Record<string, ExtensionEnvelope>>;
};

export type PackageHeader = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly extensions: Readonly<Record<string, ExtensionEnvelope>>;
};

/** A loaded package graph. Object order in this list is presentation only. */
export type KernelPackage = {
  readonly irVersion: string;
  readonly package: PackageHeader;
  readonly objects: readonly KernelObject[];
};

declare const VALIDATED_BRAND: unique symbol;

/**
 * A package graph that has passed full kernel validation (P3-C-001).
 *
 * The brand is phantom — it exists only in the type system, so a validated
 * package is an ordinary `KernelPackage` at runtime and spreading, copying or
 * serializing it is lossless. {@link toKernelPackage} is the only constructor;
 * every hash and re-emission entry point requires this type and re-validates
 * any plain {@link KernelPackage} it is handed, so an unvalidated graph can
 * never reach a hash.
 */
export type ValidatedKernelPackage = KernelPackage & {
  readonly [VALIDATED_BRAND]: true;
};

/**
 * Runtime side of the brand. Membership is *identity*-based on purpose: a
 * spread copy (`{...pkg, objects: [...]}`) is a different, unvalidated graph
 * and is re-validated on the way into a hash.
 */
const VALIDATED = new WeakSet<object>();

/**
 * Outcome of resolving one typed reference (P3-C-002 compatibility outcome).
 *
 * - `resolved` — an object with that stable ID exists and its kind is exactly
 *   the declared `expectedKind`;
 * - `missing` — no object carries the stable ID. Blocking when the reference
 *   is required, a warning when it is optional;
 * - `kind-mismatch` — the target exists but is of another kind. Always
 *   blocking: a typed edge that points at the wrong type is never usable,
 *   whether or not it is required.
 */
export type RefStatus = "resolved" | "missing" | "kind-mismatch";

/**
 * A reference after graph resolution (P3-C-004: references bind to IDs, not
 * names), carrying its own fail-closed outcome.
 *
 * `expectedKind` is part of the result on purpose: without it a resolution
 * cannot express a kind mismatch, and a caller would have to re-derive the
 * declared kind from the source graph to find out whether the edge is usable.
 * {@link ResolvedRef.status} is therefore the single place the compatibility
 * outcome of an edge is decided, and {@link validateReferences} is the
 * fail-closed form used before a graph is treated as compilable.
 */
export type ResolvedRef = {
  readonly role: string;
  readonly targetId: string;
  /** The kind the reference declares its target must have. */
  readonly expectedKind: string;
  /** Kind of the resolved target, or null when no object carries that stable ID. */
  readonly targetKind: string | null;
  readonly required: boolean;
  readonly status: RefStatus;
};

/** True for outcomes that must never reach a compiler (deny by default). */
export function isBlockingRef(ref: ResolvedRef): boolean {
  return ref.status === "kind-mismatch" || (ref.status === "missing" && ref.required);
}

function invalid(path: string, message: string): never {
  throw new KernelError("LC_ENVELOPE_INVALID", `${path}: ${message}`);
}

/**
 * The one map key name the kernel package boundary reserves (P3-C-003).
 * See {@link assertRefsKeyIsReserved} for why.
 */
const RESERVED_REFS_KEY = "refs";

/** `$.objects[3].body.refs` — the path spelling used by envelope diagnostics. */
function jsonPath(path: readonly (string | number)[]): string {
  let out = "$";
  for (const segment of path) {
    out += typeof segment === "number" ? `[${segment}]` : `.${segment}`;
  }
  return out;
}

/**
 * True only for `$.objects[<i>]`, the one mapping that may own a `refs` key:
 * the kernel object reference list.
 */
function ownsObjectRefs(path: readonly (string | number)[]): boolean {
  return path.length === 2 && path[0] === "objects" && typeof path[1] === "number";
}

/**
 * Reject any map key named exactly `refs` outside the kernel object reference
 * list `$.objects[].refs` — the package-boundary half of the layered C1 ruling.
 *
 * ### Why the raw value layer and this layer deliberately disagree
 *
 * LC-C14N-1 graph normalization keys the reference-ordering rule off the
 * *key name*, document-wide: `normalizeValue` sorts every list whose last path
 * segment is `refs`, at any depth, including inside a domain body and inside
 * an opaque extension payload. That is a faithful port of the reference
 * (`canonical.py:199` tests `path[-1] == "refs"`), it is load-bearing for the
 * recorded evidence — the `graph/refs-order` differential golden is a
 * *root-level* `$.refs`, recorded sorted — and it must not change: full
 * reference parity on arbitrary values is the contract of that layer.
 *
 * Applied to *authored packages* the same rule is a silent-corruption hazard.
 * A domain body field or an extension payload field that happens to be named
 * `refs` is domain-owned data whose order may well be its meaning, and
 * normalization would rewrite that order on the way to the semantic hash
 * without anyone being told. The kernel cannot resolve this by reordering
 * less (that would break reference parity and the recorded golden) and must
 * not resolve it by reordering silently.
 *
 * So the divergence is layered: the value layer keeps full parity, and the
 * package boundary — every branded-package hash, emission and parse route —
 * fails closed instead, exactly as the strict reader profile rejects the
 * ambiguous YAML 1.1 spellings it would read differently from the reference.
 * An author who needs an order-significant list simply names it something
 * else; the rule is the *exact* segment `refs`, so `refsList`, `Refs` and
 * `notRefs` are ordinary domain names and are never touched.
 *
 * Enforced here rather than in `normalize.ts` because {@link toKernelPackage}
 * is the sole constructor of {@link ValidatedKernelPackage}, and therefore the
 * single choke point through which `parseKernelPackage`, `loadSourceTree`,
 * `ensureValidated` and every package hash must pass.
 */
function assertRefsKeyIsReserved(
  value: LcValue,
  path: readonly (string | number)[] = [],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertRefsKeyIsReserved(item, [...path, i]));
    return;
  }
  if (!isLcRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === RESERVED_REFS_KEY && !ownsObjectRefs(path)) {
      invalid(
        jsonPath([...path, key]),
        `reserved key name "${RESERVED_REFS_KEY}": LC-C14N-1 graph normalization ` +
          `(P3-C-003) orders every list under a key named "${RESERVED_REFS_KEY}" ` +
          `document-wide, so an authored order here would be silently destroyed. ` +
          `Only the kernel object reference list $.objects[].${RESERVED_REFS_KEY} may ` +
          `carry this name; rename the field. The strict profile fails closed rather ` +
          `than reordering domain-owned data`,
      );
    }
    assertRefsKeyIsReserved(child, [...path, key]);
  }
}

function requireRecord(value: LcValue | undefined, path: string): LcRecord {
  if (!isLcRecord(value)) invalid(path, "expected a mapping");
  return value;
}

function requireExactKeys(record: LcRecord, allowed: readonly string[], path: string): void {
  for (const key of allowed) {
    if (!(key in record)) invalid(path, `missing required property "${key}"`);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) invalid(path, `unexpected property "${key}"`);
  }
}

function requireString(
  record: LcRecord,
  key: string,
  path: string,
  pattern?: RegExp,
): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    invalid(`${path}.${key}`, "expected a non-empty string");
  }
  if (pattern !== undefined && !pattern.test(value)) {
    invalid(`${path}.${key}`, `does not match ${pattern.source}`);
  }
  return value;
}

function requireBoolean(record: LcRecord, key: string, path: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") invalid(`${path}.${key}`, "expected a boolean");
  return value;
}

function requireArray(record: LcRecord, key: string, path: string): readonly LcValue[] {
  const value = record[key];
  if (!Array.isArray(value)) invalid(`${path}.${key}`, "expected an array");
  return value;
}

function toExtensions(
  value: LcValue | undefined,
  path: string,
): Readonly<Record<string, ExtensionEnvelope>> {
  const record = requireRecord(value, path);
  const out: Record<string, ExtensionEnvelope> = {};
  for (const namespace of Object.keys(record).sort(compareCodePoints)) {
    const at = `${path}.${namespace}`;
    if (!NAMESPACE_RE.test(namespace)) {
      invalid(at, "extension namespace must be reverse-DNS (P3-C-002)");
    }
    const envelope = requireRecord(record[namespace], at);
    requireExactKeys(envelope, ["version", "required", "data"], at);
    out[namespace] = {
      version: requireString(envelope, "version", at, SEMVER_RE),
      required: requireBoolean(envelope, "required", at),
      data: requireRecord(envelope["data"], `${at}.data`),
    };
  }
  return out;
}

function toRef(value: LcValue, path: string): KernelRef {
  const record = requireRecord(value, path);
  requireExactKeys(record, ["role", "target", "expectedKind", "required"], path);
  return {
    role: requireString(record, "role", path, ROLE_RE),
    target: requireString(record, "target", path, STABLE_ID_RE),
    expectedKind: requireString(record, "expectedKind", path, KIND_RE),
    required: requireBoolean(record, "required", path),
  };
}

function toObject(value: LcValue, path: string): KernelObject {
  const record = requireRecord(value, path);
  requireExactKeys(
    record,
    ["id", "kind", "schemaVersion", "name", "module", "lifecycle", "refs", "body", "extensions"],
    path,
  );
  const lifecycle = requireString(record, "lifecycle", path);
  if (!(LIFECYCLES as readonly string[]).includes(lifecycle)) {
    invalid(`${path}.lifecycle`, `expected one of ${LIFECYCLES.join(", ")}`);
  }
  return {
    id: requireString(record, "id", path, STABLE_ID_RE),
    kind: requireString(record, "kind", path, KIND_RE),
    schemaVersion: requireString(record, "schemaVersion", path, SEMVER_RE),
    name: requireString(record, "name", path),
    module: requireString(record, "module", path, STABLE_ID_RE),
    lifecycle: lifecycle as KernelLifecycle,
    refs: requireArray(record, "refs", path).map((ref, i) => toRef(ref, `${path}.refs[${i}]`)),
    body: requireRecord(record["body"], `${path}.body`),
    extensions: toExtensions(record["extensions"], `${path}.extensions`),
  };
}

/**
 * Validate a canonical value against the stable kernel envelope and build the
 * typed package graph (P3-C-001). Stable IDs must be unique: identity is the
 * one thing the kernel may never guess.
 *
 * The value is first run through the strict LC-C14N-1 value-domain validator,
 * then through the structural envelope rules. This is the *only* constructor
 * of {@link ValidatedKernelPackage}.
 *
 * The package boundary additionally reserves the map key name `refs` outside
 * `$.objects[].refs`; see {@link assertRefsKeyIsReserved} for the ruling and
 * why it does not apply to the raw value layer.
 */
export function toKernelPackage(value: LcValue): ValidatedKernelPackage {
  validateCanonicalValue(value, "$");
  const record = requireRecord(value, "$");
  requireExactKeys(record, ["irVersion", "package", "objects"], "$");
  const irVersion = requireString(record, "irVersion", "$");
  if (irVersion !== IR_VERSION) {
    invalid("$.irVersion", `expected "${IR_VERSION}"`);
  }
  const header = requireRecord(record["package"], "$.package");
  requireExactKeys(header, ["id", "name", "version", "extensions"], "$.package");
  const objects = requireArray(record, "objects", "$").map((item, i) =>
    toObject(item, `$.objects[${i}]`),
  );
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const object of objects) {
    if (seen.has(object.id)) duplicates.add(object.id);
    seen.add(object.id);
  }
  if (duplicates.size > 0) {
    invalid(
      "$.objects",
      `duplicate stable object IDs: ${[...duplicates].sort(compareCodePoints).join(", ")}`,
    );
  }
  // Runs last, over the authored value, so the reported path points at what
  // the author wrote and the structural shape it names is already known good.
  assertRefsKeyIsReserved(record);
  const pkg: KernelPackage = {
    irVersion,
    package: {
      id: requireString(header, "id", "$.package", STABLE_ID_RE),
      name: requireString(header, "name", "$.package"),
      version: requireString(header, "version", "$.package", SEMVER_RE),
      extensions: toExtensions(header["extensions"], "$.package.extensions"),
    },
    objects,
  };
  VALIDATED.add(pkg);
  return pkg as ValidatedKernelPackage;
}

/**
 * Project a possibly-untrusted package graph into the canonical value domain.
 *
 * Callers reach this with values that only *claim* to be a `KernelPackage`
 * (they may have been built or patched in plain JS), so a shape failure in
 * the projection is a kernel rejection, not a host `TypeError`.
 */
function packageValueChecked(pkg: KernelPackage): LcValue {
  if (!isLcRecord(pkg)) invalid("$", "expected a package graph");
  try {
    return packageValue(pkg);
  } catch (err) {
    if (err instanceof KernelError) throw err;
    invalid("$", `not a well-formed package graph: ${(err as Error).message}`);
  }
}

/**
 * Full kernel validation before hashing or re-emission (P3-C-001).
 *
 * A package that {@link toKernelPackage} produced is returned untouched; any
 * other graph — including a spread copy with re-ordered objects, or one
 * assembled by hand — is projected back into the value domain and re-validated,
 * so structural faults such as duplicate stable IDs can never be hashed over.
 */
export function ensureValidated(pkg: KernelPackage): ValidatedKernelPackage {
  return VALIDATED.has(pkg)
    ? (pkg as ValidatedKernelPackage)
    : toKernelPackage(packageValueChecked(pkg));
}

function extensionsValue(
  extensions: Readonly<Record<string, ExtensionEnvelope>>,
): LcValue {
  const out: Record<string, LcValue> = {};
  for (const [namespace, envelope] of Object.entries(extensions)) {
    out[namespace] = {
      version: envelope.version,
      required: envelope.required,
      data: envelope.data,
    };
  }
  return out;
}

function refValue(ref: KernelRef): LcValue {
  return {
    role: ref.role,
    target: ref.target,
    expectedKind: ref.expectedKind,
    required: ref.required,
  };
}

/**
 * The canonical value of a single semantic object — the input of an object's
 * source hash (P3-C-004), which is taken over the object as authored, before
 * any registry normalization.
 */
export function objectValue(object: KernelObject): LcValue {
  return {
    id: object.id,
    kind: object.kind,
    schemaVersion: object.schemaVersion,
    name: object.name,
    module: object.module,
    lifecycle: object.lifecycle,
    refs: object.refs.map(refValue),
    body: object.body,
    extensions: extensionsValue(object.extensions),
  };
}

/** The canonical value of a package graph, ready for normalization and hashing. */
export function packageValue(pkg: KernelPackage): LcValue {
  return {
    irVersion: pkg.irVersion,
    package: {
      id: pkg.package.id,
      name: pkg.package.name,
      version: pkg.package.version,
      extensions: extensionsValue(pkg.package.extensions),
    },
    objects: pkg.objects.map(objectValue),
  };
}

function compareRefs(a: KernelRef, b: KernelRef): number {
  const byRole = compareCodePoints(a.role, b.role);
  if (byRole !== 0) return byRole;
  const byTarget = compareCodePoints(a.target, b.target);
  if (byTarget !== 0) return byTarget;
  const byKind = compareCodePoints(a.expectedKind, b.expectedKind);
  if (byKind !== 0) return byKind;
  if (a.required !== b.required) return a.required ? 1 : -1;
  return compareCodePoints(canonicalize(refValue(a)), canonicalize(refValue(b)));
}

/**
 * Graph normalization (P3-C-003): objects ordered by stable ID and typed
 * references ordered by (role, target, expectedKind, required). Domain-owned
 * arrays inside `body` and extension `data` keep their authored order.
 */
export function normalizePackage(pkg: KernelPackage): KernelPackage {
  return {
    ...pkg,
    objects: [...pkg.objects]
      .sort((a, b) => compareCodePoints(a.id, b.id))
      .map((object) => ({ ...object, refs: [...object.refs].sort(compareRefs) })),
  };
}

/**
 * Package semantic hash: identity of meaning, blind to layout and order
 * (P3-C-003). Runs full kernel validation first.
 */
export function packageSemanticHash(pkg: KernelPackage): string {
  return semanticHash(packageValue(ensureValidated(pkg)));
}

/**
 * Package source hash: SHA-256 over the deterministic canonical re-emission
 * (P3-C-004). Runs full kernel validation first.
 */
export function packageSourceHash(pkg: KernelPackage): string {
  return canonicalSourceHash(packageValue(ensureValidated(pkg)));
}

/**
 * The deterministic canonical YAML document for a package (P3-C-004). Runs
 * full kernel validation first.
 */
export function canonicalPackageYaml(pkg: KernelPackage): string {
  return canonicalYaml(packageValue(ensureValidated(pkg)));
}

/** Look an object up by stable ID; names, modules and paths are never keys. */
export function findObject(pkg: KernelPackage, id: string): KernelObject | undefined {
  return pkg.objects.find((object) => object.id === id);
}

/**
 * Resolve every typed reference in the graph by stable ID (P3-C-004).
 *
 * Resolution is by identity alone, so renaming or reparenting a target leaves
 * every reference intact. Each result carries its own {@link RefStatus}, so a
 * dangling target and a kind mismatch are values a caller can branch on
 * rather than facts it has to re-derive. This form does not throw: holding an
 * unusable graph is legal — the source of a package that cannot compile must
 * still be readable and re-emittable (T12, T16). Refusing to *use* it is
 * {@link validateReferences}, which is what building a compile input does.
 *
 * The returned map is keyed by stable object ID; objects and their references
 * are visited in normalized order, so iteration is deterministic.
 */
export function resolveReferences(
  pkg: KernelPackage,
): ReadonlyMap<string, readonly ResolvedRef[]> {
  const normalized = normalizePackage(pkg);
  const index = new Map(normalized.objects.map((object) => [object.id, object]));
  const resolved = new Map<string, readonly ResolvedRef[]>();
  for (const object of normalized.objects) {
    resolved.set(
      object.id,
      object.refs.map((ref) => {
        const targetKind = index.get(ref.target)?.kind ?? null;
        const status: RefStatus =
          targetKind === null
            ? "missing"
            : targetKind === ref.expectedKind
              ? "resolved"
              : "kind-mismatch";
        return {
          role: ref.role,
          targetId: ref.target,
          expectedKind: ref.expectedKind,
          targetKind,
          required: ref.required,
          status,
        };
      }),
    );
  }
  return resolved;
}

/**
 * The fail-closed form of {@link resolveReferences} (P3-C-002 deny-by-default).
 *
 * Throws on the first blocking outcome in normalized order — a required
 * reference with no target (`LC_REF_MISSING`) or any reference whose target
 * has the wrong kind (`LC_REF_KIND_MISMATCH`) — and otherwise returns the
 * resolution map. A *missing optional* reference is not blocking: the
 * reference implementation records it as a warning, and downgrading an
 * optional edge is exactly what "optional" means.
 */
export function validateReferences(
  pkg: KernelPackage,
): ReadonlyMap<string, readonly ResolvedRef[]> {
  const resolved = resolveReferences(pkg);
  for (const [objectId, refs] of resolved) {
    for (const ref of refs) {
      if (ref.status === "kind-mismatch") {
        throw new KernelError(
          "LC_REF_KIND_MISMATCH",
          `${objectId}: reference ${ref.role} expected ${ref.expectedKind} but resolved ` +
            `${String(ref.targetKind)}`,
        );
      }
      if (ref.status === "missing" && ref.required) {
        throw new KernelError(
          "LC_REF_MISSING",
          `${objectId}: reference ${ref.role} targets missing stable ID ${ref.targetId}`,
        );
      }
    }
  }
  return resolved;
}

/**
 * Convert a parsed YAML tree into the LC-C14N-1 value domain.
 * Mapping keys must be strings and raw floats are rejected; integers arrive
 * as bigint because the parser is configured with `intAsBigInt`.
 */
function fromYaml(value: unknown, path: string, active: Set<object>): LcValue {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case "boolean":
    case "bigint":
    case "string":
      return value;
    case "number":
      // With intAsBigInt every YAML integer arrives as bigint, so any number
      // here came from a float-shaped scalar.
      throw new KernelError(
        "LC_RAW_FLOAT_REJECTED",
        `raw floating-point value ${value} at ${path}; use a typed scaled decimal ({"$type":"lc.decimal",...})`,
      );
    case "object":
      break;
    default:
      throw new KernelError("LC_PARSE_ERROR", `unsupported YAML value at ${path}`);
  }
  const container = value as object;
  if (active.has(container)) {
    throw new KernelError("LC_PARSE_ERROR", `cyclic YAML value at ${path}`);
  }
  active.add(container);
  try {
    if (Array.isArray(value)) {
      return value.map((item, i) => fromYaml(item, `${path}[${i}]`, active));
    }
    if (value instanceof Map) {
      const out: Record<string, LcValue> = {};
      for (const [key, child] of value) {
        if (typeof key !== "string") {
          throw new KernelError(
            "LC_PARSE_ERROR",
            `canonical YAML mapping keys must be strings at ${path}`,
          );
        }
        out[key] = fromYaml(child, `${path}.${key}`, active);
      }
      return out;
    }
    throw new KernelError("LC_PARSE_ERROR", `unsupported YAML node at ${path}`);
  } finally {
    active.delete(container);
  }
}

/**
 * Parse one canonical YAML document into the LC-C14N-1 value domain, under
 * the strict reader profile (see `yaml-profile.ts`).
 *
 * Duplicate keys, raw floats and non-string keys are rejected, as are the
 * constructs the canonical emitter never produces and the ambiguous YAML 1.1
 * scalar spellings this reader and the PyYAML reference would read
 * differently. Comments, quoting and key order are discarded as presentation.
 */
export function parseCanonicalYaml(source: string, origin = "$"): LcValue {
  return fromYaml(parseStrictYaml(source, origin), origin, new Set<object>());
}

/** Parse a single-document canonical package (the re-emitted source form). */
export function parseKernelPackage(source: string, origin = "$"): ValidatedKernelPackage {
  return toKernelPackage(parseCanonicalYaml(source, origin));
}
