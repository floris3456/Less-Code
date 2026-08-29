/**
 * @lesscode/ir-kernel — canonical IR envelope, extensions, LC-C14N-1.
 *
 * Implements contracts P3-C-001..004 of the accepted Phase 3 executable
 * architecture (release Phase_03_2026-08-19). The test suite encodes the
 * P28-A closure cases; nothing here may weaken a case to pass it.
 *
 * Layering:
 * - `value` — the LC-C14N-1 value domain and canonical JSON / semantic hash
 * - `normalize` — graph normalization of canonical values (P3-C-003)
 * - `canonical-yaml` — deterministic canonical re-emission and source hash
 * - `graph` — the stable kernel envelope and the package graph
 * - `source-tree` — layout-independent multi-file assembly (P3-C-004)
 */
import { parseAllDocuments } from "yaml";

import { KernelError } from "./errors.js";
import type { LcValue } from "./value.js";

export { KernelError, type KernelErrorCode } from "./errors.js";
export {
  canonicalize,
  compareCodePoints,
  isLcDecimal,
  isLcRecord,
  semanticHash,
  type LcDecimal,
  type LcRecord,
  type LcScalar,
  type LcValue,
} from "./value.js";
export { normalizeValue } from "./normalize.js";
export { canonicalYaml, canonicalYamlBytes, sourceHash } from "./canonical-yaml.js";
export {
  IR_VERSION,
  LIFECYCLES,
  canonicalPackageYaml,
  findObject,
  normalizePackage,
  packageSemanticHash,
  packageSourceHash,
  packageValue,
  parseCanonicalYaml,
  parseKernelPackage,
  resolveReferences,
  toKernelPackage,
  type ExtensionEnvelope,
  type KernelLifecycle,
  type KernelObject,
  type KernelPackage,
  type KernelRef,
  type PackageHeader,
  type ResolvedRef,
} from "./graph.js";
export { loadSourceTree } from "./source-tree.js";

/** Minimal stable envelope carried by every package and semantic object (P3-C-001). */
export interface ObjectEnvelope {
  readonly apiVersion: string;
  /** Namespaced kind, e.g. "lesscode.dev/DomainType". */
  readonly kind: string;
  readonly metadata: {
    /** Immutable stable object ID (UUIDv7). Never derived from paths or names. */
    readonly id: string;
    readonly name?: string;
    readonly namespace?: string;
  };
  readonly spec: LcValue;
}

/** Registered extension declaration (P3-C-002). */
export interface ExtensionDeclaration {
  /** Reverse-DNS namespace of the owning extension. */
  readonly namespace: string;
  /** Exact semantic version of the extension schema. */
  readonly schemaVersion: string;
  readonly required: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Convert a parsed YAML value into an LcValue, enforcing LC-C14N-1 scalar
 * rules: floats are rejected; integers arrive as bigint (parser is
 * configured with intAsBigInt).
 */
function toLcValue(v: unknown, path: string): LcValue {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case "boolean":
    case "bigint":
    case "string":
      return v;
    case "number":
      if (Number.isInteger(v)) return BigInt(v);
      throw new KernelError(
        "LC_RAW_FLOAT_REJECTED",
        `raw floating-point value ${v} at ${path}; use a typed scaled decimal ({"$type":"lc.decimal",...})`,
      );
    case "object":
      break;
    default:
      throw new KernelError("LC_PARSE_ERROR", `unsupported YAML value at ${path}`);
  }
  if (Array.isArray(v)) {
    return v.map((item, i) => toLcValue(item, `${path}[${i}]`));
  }
  const out: Record<string, LcValue> = {};
  for (const [key, val] of Object.entries(v as Record<string, unknown>)) {
    out[key] = toLcValue(val, `${path}.${key}`);
  }
  // Decimal maps keep their scale as a JS number for ergonomic typing.
  if (out["$type"] === "lc.decimal" && typeof (v as Record<string, unknown>)["scale"] === "number") {
    (out as Record<string, unknown>)["scale"] = (v as Record<string, unknown>)["scale"];
  }
  return out;
}

function validateEnvelope(raw: LcValue, docIndex: number): ObjectEnvelope {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex} is not a mapping`);
  }
  const doc = raw as { readonly [key: string]: LcValue };
  const apiVersion = doc["apiVersion"];
  const kind = doc["kind"];
  const metadata = doc["metadata"];
  const spec = doc["spec"];
  if (typeof apiVersion !== "string" || apiVersion.length === 0) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: apiVersion missing`);
  }
  if (typeof kind !== "string" || kind.length === 0) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: kind missing`);
  }
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: metadata missing`);
  }
  const md = metadata as { readonly [key: string]: LcValue };
  const id = md["id"];
  if (typeof id !== "string" || !UUID_RE.test(id)) {
    throw new KernelError(
      "LC_ENVELOPE_INVALID",
      `document ${docIndex}: metadata.id must be a UUID (stable object identity, P3-C-001)`,
    );
  }
  if (spec === undefined) {
    throw new KernelError("LC_ENVELOPE_INVALID", `document ${docIndex}: spec missing`);
  }
  const name = md["name"];
  const namespace = md["namespace"];
  return {
    apiVersion,
    kind,
    metadata: {
      id,
      ...(typeof name === "string" ? { name } : {}),
      ...(typeof namespace === "string" ? { namespace } : {}),
    },
    spec,
  };
}

/**
 * Parse canonical YAML source into validated envelopes.
 * Rejects duplicate YAML keys (P40-B mutation case), raw floats, and
 * malformed envelopes. Supports multi-document sources.
 */
export function parsePackage(source: string): ObjectEnvelope[] {
  const docs = parseAllDocuments(source, { intAsBigInt: true, uniqueKeys: true });
  if (docs.length === 0) {
    throw new KernelError("LC_PARSE_ERROR", "source contains no YAML documents");
  }
  const envelopes: ObjectEnvelope[] = [];
  docs.forEach((doc, i) => {
    for (const err of doc.errors) {
      if (/unique|duplicate/i.test(err.message)) {
        throw new KernelError("LC_DUPLICATE_KEY", `document ${i}: ${err.message}`);
      }
      throw new KernelError("LC_PARSE_ERROR", `document ${i}: ${err.message}`);
    }
    const js: unknown = doc.toJS();
    if (js === null || js === undefined) return; // empty document — skip
    envelopes.push(validateEnvelope(toLcValue(js, `doc[${i}]`), i));
  });
  if (envelopes.length === 0) {
    throw new KernelError("LC_PARSE_ERROR", "source contains no envelopes");
  }
  return envelopes;
}
