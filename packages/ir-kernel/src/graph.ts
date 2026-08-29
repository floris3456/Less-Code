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
import { parseDocument } from "yaml";

import { canonicalYaml, sourceHash } from "./canonical-yaml.js";
import { KernelError } from "./errors.js";
import { normalizeValue } from "./normalize.js";
import {
  canonicalize,
  compareCodePoints,
  isLcRecord,
  semanticHash,
  type LcRecord,
  type LcValue,
} from "./value.js";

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

/** A reference after graph resolution (P3-C-004: references bind to IDs, not names). */
export type ResolvedRef = {
  readonly role: string;
  readonly targetId: string;
  /** Kind of the resolved target, or null when no object carries that stable ID. */
  readonly targetKind: string | null;
  readonly required: boolean;
};

function invalid(path: string, message: string): never {
  throw new KernelError("LC_ENVELOPE_INVALID", `${path}: ${message}`);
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
 */
export function toKernelPackage(value: LcValue): KernelPackage {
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
  return {
    irVersion,
    package: {
      id: requireString(header, "id", "$.package", STABLE_ID_RE),
      name: requireString(header, "name", "$.package"),
      version: requireString(header, "version", "$.package", SEMVER_RE),
      extensions: toExtensions(header["extensions"], "$.package.extensions"),
    },
    objects,
  };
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

function objectValue(object: KernelObject): LcValue {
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

/** Package semantic hash: identity of meaning, blind to layout and order (P3-C-003). */
export function packageSemanticHash(pkg: KernelPackage): string {
  return semanticHash(normalizeValue(packageValue(pkg)));
}

/** Package source hash: SHA-256 over the deterministic canonical re-emission (P3-C-004). */
export function packageSourceHash(pkg: KernelPackage): string {
  return sourceHash(packageValue(pkg));
}

/** The deterministic canonical YAML document for a package (P3-C-004). */
export function canonicalPackageYaml(pkg: KernelPackage): string {
  return canonicalYaml(packageValue(pkg));
}

/** Look an object up by stable ID; names, modules and paths are never keys. */
export function findObject(pkg: KernelPackage, id: string): KernelObject | undefined {
  return pkg.objects.find((object) => object.id === id);
}

/**
 * Resolve every typed reference in the graph by stable ID (P3-C-004).
 *
 * Resolution is by identity alone, so renaming or reparenting a target leaves
 * every reference intact. `targetKind` is null when the stable ID is not in
 * the package; turning that — or a mismatch against `expectedKind` — into a
 * blocking diagnostic is the compiler contract's job (T08/T19), not the
 * graph's.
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
      object.refs.map((ref) => ({
        role: ref.role,
        targetId: ref.target,
        targetKind: index.get(ref.target)?.kind ?? null,
        required: ref.required,
      })),
    );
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
      // here came from a float-tagged scalar.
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
 * Parse one canonical YAML document into the LC-C14N-1 value domain.
 * Duplicate keys, raw floats and non-string keys are rejected; comments,
 * quoting and key order are discarded as presentation.
 */
export function parseCanonicalYaml(source: string, origin = "$"): LcValue {
  const doc = parseDocument(source, { intAsBigInt: true, uniqueKeys: true });
  for (const err of doc.errors) {
    if (/unique|duplicate/i.test(err.message)) {
      throw new KernelError("LC_DUPLICATE_KEY", `${origin}: ${err.message}`);
    }
    throw new KernelError("LC_PARSE_ERROR", `${origin}: ${err.message}`);
  }
  return fromYaml(doc.toJS({ mapAsMap: true }), origin, new Set<object>());
}

/** Parse a single-document canonical package (the re-emitted source form). */
export function parseKernelPackage(source: string, origin = "$"): KernelPackage {
  return toKernelPackage(parseCanonicalYaml(source, origin));
}
