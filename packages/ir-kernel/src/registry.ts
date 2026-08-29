/**
 * Namespace, schema and migration registry (P3-C-002).
 *
 * Contract P3-C-002: "Extension owners use reverse-DNS namespaces, exact
 * semantic versions and explicit deterministic migration edges. Unknown
 * optional extensions are preserved opaquely with warning; unknown REQUIRED
 * extensions block." The required fields of a registration are therefore the
 * namespace *owner*, the exact schema *version*, the required/optional flag
 * (carried by the data, not the registry) and explicit migration
 * *identifiers*; the compatibility outcome is computed by `compiler.ts`.
 *
 * Three properties make that contract enforceable rather than aspirational:
 *
 * - **Conservative exact versions.** A reader never guesses that an unseen
 *   semantic version is compatible. It either validates the exact registered
 *   version or follows a registered deterministic migration chain to the
 *   current one. Nothing else is "close enough".
 * - **Deny by default.** A schema whose constraints this kernel cannot fully
 *   enforce is refused at registration (see `json-schema.ts`), and a package
 *   whose required semantics the registry cannot supply never reaches a
 *   compiler (see `compiler.ts`). Preserving the source is always allowed;
 *   *using* it is not.
 * - **Explicit registry state.** A registry is an immutable value, threaded
 *   through the API and returned anew by every mutation. There is no
 *   module-global mutable registry, so two callers — an editor with a plugin
 *   installed and a build without it — can never observe each other's state,
 *   and lookups are deterministic functions of the value in hand.
 *
 * "Immutable" here is a *runtime* property, not a type-level courtesy. A
 * `ReadonlyMap` is erased at compile time and the underlying `Map` is fully
 * mutable, so every map a registry exposes is sealed (`set`/`delete`/`clear`
 * replaced by throwing stubs, then frozen) and every stored document is
 * deep-copied on registration and then deep-frozen. That closes both routes
 * by which a registry's meaning could change under a digest that no longer
 * describes it: writing into the registry's own maps, and mutating the schema
 * object the caller passed in and still holds. The reference gets the second
 * of these from `copy.deepcopy(schema)` (`registry.py:147`); the first does
 * not arise there because its registry is a private-attribute class.
 *
 * This is a behaviour-for-behaviour port of `lc_ir.registry.SchemaRegistry`
 * from the accepted P28-A evidence, with the mutable class replaced by an
 * immutable value and the exception taxonomy folded into {@link KernelError}
 * (`LC_REGISTRY_INVALID` mirrors `RegistryError`, `LC_NAMESPACE_COLLISION`
 * mirrors `NamespaceCollisionError`).
 */
import { KernelError } from "./errors.js";
import { assertSupportedSchema, schemaErrors } from "./json-schema.js";
import { semanticHash } from "./normalize.js";
import { compareCodePoints, isLcRecord, type LcRecord, type LcValue } from "./value.js";

const NAMESPACE_RE = /^[a-z][a-z0-9]*(?:\.[a-z0-9-]+)+$/;
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/** A registry-operation failure. Mirrors the reference `RegistryError`. */
function registryError(message: string): never {
  throw new KernelError("LC_REGISTRY_INVALID", message);
}

/** True for the failures the compatibility layer turns into diagnostics. */
export function isRegistryError(error: unknown): error is KernelError {
  return error instanceof KernelError && error.code === "LC_REGISTRY_INVALID";
}

/** The identified owner of a namespace claim (P3-C-002: namespace owner). */
export type SchemaOwner = {
  /** Stable URI identifying the owning contract or plugin. */
  readonly uri: string;
  /** Key fingerprint the claim is bound to. */
  readonly key: string;
};

/** A namespace claim. Two different owners may never hold the same namespace. */
export type NamespaceClaim = {
  readonly namespace: string;
  readonly owner: SchemaOwner;
};

/** A registered kind or extension schema at one exact semantic version. */
export type RegisteredSchema = {
  /** Kind (`ns/Kind`) for kind schemas, namespace for extension schemas. */
  readonly subject: string;
  readonly version: string;
  readonly owner: SchemaOwner;
  readonly schema: LcRecord;
  /** Semantic hash of the schema document; two registrations must agree. */
  readonly digest: string;
};

/** A pure, deterministic migration function over a body or extension payload. */
export type Migration = (data: LcRecord) => LcRecord;

/** One explicit migration edge (P3-C-002: deterministic migration identifier). */
export type RegisteredMigration = {
  readonly subject: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  /** Stable identifier recorded in the compile input, e.g. `ns.Kind/1.0.0-to-1.1.0`. */
  readonly migrationId: string;
  readonly apply: Migration;
};

/**
 * The registry value. Every field is an immutable map keyed deterministically;
 * mutation helpers return a new value and never touch the input.
 */
export type ExtensionRegistry = {
  readonly claims: ReadonlyMap<string, NamespaceClaim>;
  /** Kind schemas keyed `"<kind>@<version>"`. */
  readonly kindSchemas: ReadonlyMap<string, RegisteredSchema>;
  /** Extension schemas keyed `"<namespace>@<version>"`. */
  readonly extensionSchemas: ReadonlyMap<string, RegisteredSchema>;
  /** Kind → the version a reader normalizes to. */
  readonly currentKind: ReadonlyMap<string, string>;
  /** Extension namespace → the version a reader normalizes to. */
  readonly currentExtension: ReadonlyMap<string, string>;
  /** Migration edges keyed `"<subject>@<fromVersion>"`. */
  readonly migrations: ReadonlyMap<string, readonly RegisteredMigration[]>;
};

/** Result of normalizing a body or payload to the current schema version. */
export type MigrationResult = {
  /** The version the data now conforms to. */
  readonly version: string;
  readonly data: LcRecord;
  /** Migration identifiers applied, in order; empty when already current. */
  readonly migrations: readonly string[];
};

const versionKey = (subject: string, version: string): string => `${subject}@${version}`;

/** Map methods a registry map must never expose; see the module header. */
const MAP_MUTATORS = ["set", "delete", "clear"] as const;

/**
 * A genuinely read-only map: the mutators are shadowed by non-configurable
 * throwing stubs and the instance is frozen, so `ReadonlyMap` stops being a
 * compile-time-only claim.
 */
function frozenMap<K, V>(entries: Iterable<readonly [K, V]>): ReadonlyMap<K, V> {
  const map = new Map<K, V>(entries as Iterable<[K, V]>);
  for (const method of MAP_MUTATORS) {
    Object.defineProperty(map, method, {
      value: (): never =>
        registryError(`Registry maps are immutable: Map.${method}() is not available`),
      writable: false,
      enumerable: false,
      configurable: false,
    });
  }
  return Object.freeze(map);
}

/**
 * Recursively freeze plain data in place.
 *
 * Only ever applied to values this module has just deep-copied, so no caller
 * can observe a value of theirs becoming frozen, and only to plain records,
 * arrays and scalars, so there is no host object whose behaviour freezing
 * could alter. Re-entry on an already-frozen object terminates, which also
 * makes it safe on the (validator-excluded) cyclic case.
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

/** The registry value with every map sealed and the record itself frozen. */
function sealRegistry(parts: {
  readonly claims: ReadonlyMap<string, NamespaceClaim>;
  readonly kindSchemas: ReadonlyMap<string, RegisteredSchema>;
  readonly extensionSchemas: ReadonlyMap<string, RegisteredSchema>;
  readonly currentKind: ReadonlyMap<string, string>;
  readonly currentExtension: ReadonlyMap<string, string>;
  readonly migrations: ReadonlyMap<string, readonly RegisteredMigration[]>;
}): ExtensionRegistry {
  return Object.freeze({
    claims: frozenMap(parts.claims),
    kindSchemas: frozenMap(parts.kindSchemas),
    extensionSchemas: frozenMap(parts.extensionSchemas),
    currentKind: frozenMap(parts.currentKind),
    currentExtension: frozenMap(parts.currentExtension),
    migrations: frozenMap(parts.migrations),
  });
}

/** An empty registry: it owns nothing and therefore permits nothing. */
export function emptyRegistry(): ExtensionRegistry {
  return sealRegistry({
    claims: new Map(),
    kindSchemas: new Map(),
    extensionSchemas: new Map(),
    currentKind: new Map(),
    currentExtension: new Map(),
    migrations: new Map(),
  });
}

/** The reverse-DNS namespace owning a kind (`"ns/Kind"` → `"ns"`). */
export function namespaceForKind(kind: string): string {
  const slash = kind.indexOf("/");
  if (slash < 0) registryError(`Kind is not namespaced: ${kind}`);
  return kind.slice(0, slash);
}

/**
 * The namespace that owns a registration subject.
 *
 * A kind subject is `"ns/Kind"`; an extension subject is the namespace
 * itself. Kind and extension registrations, and migration edges for either,
 * all resolve ownership through this one rule.
 */
function namespaceForSubject(subject: string): string {
  return subject.includes("/") ? namespaceForKind(subject) : subject;
}

function sameOwner(a: SchemaOwner, b: SchemaOwner): boolean {
  return a.uri === b.uri && a.key === b.key;
}

/**
 * Claim a reverse-DNS namespace for an owner (P3-C-002).
 *
 * Re-claiming with the identical owner is a no-op, so repeated registration
 * of the same plugin is idempotent. A claim by a *different* owner is
 * `LC_NAMESPACE_COLLISION`: namespace ownership is the one thing the registry
 * may never merge, because it is what makes an extension's meaning
 * attributable.
 */
export function claimNamespace(
  registry: ExtensionRegistry,
  namespace: string,
  owner: SchemaOwner,
): ExtensionRegistry {
  if (!NAMESPACE_RE.test(namespace)) {
    registryError(`Invalid reverse-DNS namespace: ${namespace}`);
  }
  const existing = registry.claims.get(namespace);
  if (existing !== undefined) {
    if (sameOwner(existing.owner, owner)) return registry;
    throw new KernelError(
      "LC_NAMESPACE_COLLISION",
      `Namespace "${namespace}" is owned by ${existing.owner.uri} / ${existing.owner.key}; ` +
        `claim from ${owner.uri} / ${owner.key} rejected`,
    );
  }
  const claims = new Map(registry.claims);
  claims.set(namespace, deepFreeze({ namespace, owner: { uri: owner.uri, key: owner.key } }));
  return sealRegistry({ ...registry, claims });
}

/** A schema registration: subject, exact version, owner and schema document. */
export type SchemaRegistration = {
  readonly version: string;
  readonly schema: LcRecord;
  readonly owner: SchemaOwner;
  /** Make this the version readers normalize to. Defaults to "first wins". */
  readonly current?: boolean;
};

function registerSchema(
  store: ReadonlyMap<string, RegisteredSchema>,
  registry: ExtensionRegistry,
  subject: string,
  registration: SchemaRegistration,
): { readonly registry: ExtensionRegistry; readonly store: Map<string, RegisteredSchema> } {
  if (!SEMVER_RE.test(registration.version)) {
    registryError(`Invalid semantic version: ${registration.version}`);
  }
  if (!isLcRecord(registration.schema)) {
    registryError(`Schema for ${subject} must be a mapping`);
  }
  assertSupportedSchema(registration.schema, `${subject}@${registration.version}`);
  const claimed = claimNamespace(registry, namespaceForSubject(subject), registration.owner);
  // Deep-copied before it is hashed and stored, so the registered document is
  // the document that was validated and digested — a later mutation of the
  // caller's object cannot change validation behind a stale digest
  // (reference: `copy.deepcopy(schema)`, registry.py:147). Then deep-frozen,
  // so the stored copy cannot be mutated through the registry either.
  const schema = deepFreeze(copyRecord(registration.schema));
  const record: RegisteredSchema = deepFreeze({
    subject,
    version: registration.version,
    owner: { uri: registration.owner.uri, key: registration.owner.key },
    schema,
    digest: semanticHash(schema),
  });
  const key = versionKey(subject, registration.version);
  const existing = store.get(key);
  if (existing !== undefined && existing.digest !== record.digest) {
    registryError(
      `Schema ${subject}@${registration.version} already registered with different content`,
    );
  }
  const next = new Map(store);
  next.set(key, record);
  return { registry: claimed, store: next };
}

function withCurrent(
  current: ReadonlyMap<string, string>,
  subject: string,
  registration: SchemaRegistration,
): ReadonlyMap<string, string> {
  if (registration.current !== true && current.has(subject)) return current;
  const next = new Map(current);
  next.set(subject, registration.version);
  return next;
}

/** Register a kind schema at one exact version (P3-C-002). */
export function registerKind(
  registry: ExtensionRegistry,
  kind: string,
  registration: SchemaRegistration,
): ExtensionRegistry {
  const result = registerSchema(registry.kindSchemas, registry, kind, registration);
  return sealRegistry({
    ...result.registry,
    kindSchemas: result.store,
    currentKind: withCurrent(registry.currentKind, kind, registration),
  });
}

/** Register an extension schema at one exact version (P3-C-002). */
export function registerExtension(
  registry: ExtensionRegistry,
  namespace: string,
  registration: SchemaRegistration,
): ExtensionRegistry {
  const result = registerSchema(registry.extensionSchemas, registry, namespace, registration);
  return sealRegistry({
    ...result.registry,
    extensionSchemas: result.store,
    currentExtension: withCurrent(registry.currentExtension, namespace, registration),
  });
}

/** An explicit migration edge between two exact versions of one subject. */
export type MigrationRegistration = {
  readonly subject: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly migrationId: string;
  readonly apply: Migration;
  /**
   * The claimed owner of the subject's namespace. A migration is executable
   * code that rewrites another party's data, so it is subject to exactly the
   * ownership rule that governs {@link registerKind} and
   * {@link registerExtension}.
   */
  readonly owner: SchemaOwner;
};

/**
 * Register one deterministic migration edge (P3-C-002).
 *
 * Registering the same edge twice is a no-op, so migration registration is
 * idempotent; registering a *different* identifier for the same
 * `from -> to` pair is a conflict, because the migration identifier is what
 * makes an applied migration auditable.
 *
 * The edge's `owner` must match the claim on the subject's namespace, and an
 * unclaimed namespace is claimed by this registration. Without that check a
 * migration is a namespace-ownership hole wide enough to drive arbitrary code
 * through: `apply` runs over the owner's data and its output is what the
 * compiler then validates and sees, so anyone able to register an edge for
 * `ns/Kind` could rewrite that kind's meaning without ever holding `ns`. A
 * mismatch is therefore `LC_NAMESPACE_COLLISION`, the same answer
 * {@link claimNamespace} gives — the reference has no owner parameter here at
 * all (`registry.py:200`), so it draws no distinction this could contradict.
 */
export function registerMigration(
  registry: ExtensionRegistry,
  registration: MigrationRegistration,
): ExtensionRegistry {
  const { subject, fromVersion, toVersion, migrationId, apply, owner } = registration;
  if (fromVersion === toVersion) registryError("Migration endpoints must differ");
  if (!SEMVER_RE.test(fromVersion) || !SEMVER_RE.test(toVersion)) {
    registryError("Migration endpoints must be semantic versions");
  }
  const claimed = claimNamespace(registry, namespaceForSubject(subject), owner);
  const key = versionKey(subject, fromVersion);
  const existing = claimed.migrations.get(key) ?? [];
  if (
    existing.some((edge) => edge.toVersion === toVersion && edge.migrationId !== migrationId)
  ) {
    registryError(`Conflicting migration edge ${subject} ${fromVersion}->${toVersion}`);
  }
  if (existing.some((edge) => edge.toVersion === toVersion && edge.migrationId === migrationId)) {
    return claimed;
  }
  const record: RegisteredMigration = Object.freeze({
    subject,
    fromVersion,
    toVersion,
    migrationId,
    apply,
  });
  const edges = Object.freeze(
    [...existing, record].sort(
      (a, b) =>
        compareCodePoints(a.toVersion, b.toVersion) ||
        compareCodePoints(a.migrationId, b.migrationId),
    ),
  );
  const migrations = new Map(claimed.migrations);
  migrations.set(key, edges);
  return sealRegistry({ ...claimed, migrations });
}

/**
 * The registry as it looks after a plugin is uninstalled (T14).
 *
 * Schemas owned by the namespace disappear, so data written for them becomes
 * unavailable — opaque where optional, blocking where required. Its migration
 * *edges* disappear with them: an edge is a live callback into the
 * uninstalled plugin's code, and leaving it behind would mean that
 * reinstalling schemas alone silently reactivates the old plugin's executable
 * migration over data it no longer owns — a "success after migration" that
 * nothing installed can account for. An uninstall must leave the unavailable
 * path, not a stale one.
 *
 * The namespace *claim* deliberately stays: an uninstall must not free the
 * name for someone else to squat, or reinstalling the plugin could silently
 * bind a different owner's meaning to existing data.
 */
export function withoutNamespace(
  registry: ExtensionRegistry,
  namespace: string,
): ExtensionRegistry {
  const extensionSchemas = new Map(
    [...registry.extensionSchemas].filter(([, record]) => record.subject !== namespace),
  );
  const currentExtension = new Map(
    [...registry.currentExtension].filter(([subject]) => subject !== namespace),
  );
  const kindSchemas = new Map(
    [...registry.kindSchemas].filter(([, record]) => namespaceForKind(record.subject) !== namespace),
  );
  const currentKind = new Map(
    [...registry.currentKind].filter(([kind]) => namespaceForKind(kind) !== namespace),
  );
  const migrations = new Map(
    [...registry.migrations].filter(
      ([, edges]) =>
        edges.length === 0 || namespaceForSubject(edges[0]!.subject) !== namespace,
    ),
  );
  return sealRegistry({
    ...registry,
    extensionSchemas,
    currentExtension,
    kindSchemas,
    currentKind,
    migrations,
  });
}

/** Is this exact kind version available? */
export function hasKind(registry: ExtensionRegistry, kind: string, version: string): boolean {
  return registry.kindSchemas.has(versionKey(kind, version));
}

/** Is this exact extension version available? */
export function hasExtension(
  registry: ExtensionRegistry,
  namespace: string,
  version: string,
): boolean {
  return registry.extensionSchemas.has(versionKey(namespace, version));
}

/** The kind version a reader normalizes to, or undefined when unregistered. */
export function currentKindVersion(
  registry: ExtensionRegistry,
  kind: string,
): string | undefined {
  return registry.currentKind.get(kind);
}

/** The extension version a reader normalizes to, or undefined when unregistered. */
export function currentExtensionVersion(
  registry: ExtensionRegistry,
  namespace: string,
): string | undefined {
  return registry.currentExtension.get(namespace);
}

function validateAgainst(
  store: ReadonlyMap<string, RegisteredSchema>,
  subject: string,
  version: string,
  value: LcRecord,
  unavailable: string,
): void {
  const record = store.get(versionKey(subject, version));
  if (record === undefined) registryError(unavailable);
  const errors = schemaErrors(record.schema, value, versionKey(subject, version));
  if (errors.length > 0) registryError(errors.join("; "));
}

/** Validate a body against one exact registered kind version (P3-C-002). */
export function validateKind(
  registry: ExtensionRegistry,
  kind: string,
  version: string,
  body: LcRecord,
): void {
  validateAgainst(
    registry.kindSchemas,
    kind,
    version,
    body,
    `Kind schema unavailable: ${kind}@${version}`,
  );
}

/** Validate a payload against one exact registered extension version (P3-C-002). */
export function validateExtension(
  registry: ExtensionRegistry,
  namespace: string,
  version: string,
  data: LcRecord,
): void {
  validateAgainst(
    registry.extensionSchemas,
    namespace,
    version,
    data,
    `Extension schema unavailable: ${namespace}@${version}`,
  );
}

/**
 * The shortest registered migration chain from `fromVersion` to `toVersion`,
 * or null when none exists.
 *
 * Breadth-first over explicitly registered edges only — the registry never
 * invents an edge from version arithmetic. When several shortest chains exist
 * they must agree edge-for-edge (same endpoints, same migration identifiers);
 * otherwise the outcome would depend on traversal order and the result is
 * `LC_REGISTRY_INVALID` rather than an arbitrary pick.
 */
function migrationPath(
  registry: ExtensionRegistry,
  subject: string,
  fromVersion: string,
  toVersion: string,
): readonly RegisteredMigration[] | null {
  type Step = { readonly version: string; readonly path: readonly RegisteredMigration[] };
  const queue: Step[] = [{ version: fromVersion, path: [] }];
  const bestDepth = new Map<string, number>([[fromVersion, 0]]);
  const found: (readonly RegisteredMigration[])[] = [];
  let shortest: number | null = null;
  for (let head = 0; head < queue.length; head += 1) {
    const { version, path } = queue[head]!;
    if (shortest !== null && path.length > shortest) continue;
    if (version === toVersion) {
      shortest = path.length;
      found.push(path);
      continue;
    }
    for (const edge of registry.migrations.get(versionKey(subject, version)) ?? []) {
      const nextDepth = path.length + 1;
      const previous = bestDepth.get(edge.toVersion);
      if (previous === undefined || nextDepth <= previous) {
        bestDepth.set(edge.toVersion, nextDepth);
        queue.push({ version: edge.toVersion, path: [...path, edge] });
      }
    }
  }
  if (found.length === 0) return null;
  const signatures = new Set(
    found.map((path) =>
      path.map((edge) => `${edge.fromVersion}>${edge.toVersion}>${edge.migrationId}`).join("|"),
    ),
  );
  if (signatures.size !== 1) {
    registryError(`Ambiguous migration path for ${subject} ${fromVersion}->${toVersion}`);
  }
  return found[0]!;
}

/** Defensive deep copy, so a migration function can never mutate the IR. */
function copyValue(value: LcValue): LcValue {
  if (Array.isArray(value)) return value.map(copyValue);
  if (isLcRecord(value)) {
    const out: Record<string, LcValue> = {};
    for (const key of Object.keys(value)) out[key] = copyValue(value[key]!);
    return out;
  }
  return value;
}

function copyRecord(value: LcRecord): LcRecord {
  return copyValue(value) as LcRecord;
}

function applyChain(
  data: LcRecord,
  path: readonly RegisteredMigration[],
  subject: string,
): { readonly data: LcRecord; readonly migrations: string[] } {
  let result = copyRecord(data);
  const migrations: string[] = [];
  for (const edge of path) {
    const produced: unknown = edge.apply(copyRecord(result));
    if (!isLcRecord(produced)) {
      registryError(`Migration ${edge.migrationId} for ${subject} did not produce a mapping`);
    }
    result = produced;
    migrations.push(edge.migrationId);
  }
  return { data: result, migrations };
}

/**
 * Normalize a body written for `version` to the current kind version
 * (P3-C-002).
 *
 * Already-current data is validated and returned with no migrations, which is
 * what makes migration idempotent: migrating twice is migrating once. An
 * unregistered kind, an unreachable version and a body that fails the target
 * schema are all `LC_REGISTRY_INVALID` — the caller decides whether that is a
 * blocking or an opaque outcome.
 */
export function migrateKind(
  registry: ExtensionRegistry,
  kind: string,
  version: string,
  body: LcRecord,
): MigrationResult {
  const current = registry.currentKind.get(kind);
  if (current === undefined) registryError(`Kind not registered: ${kind}`);
  if (version === current) {
    validateKind(registry, kind, version, body);
    return { version, data: copyRecord(body), migrations: [] };
  }
  const path = migrationPath(registry, kind, version, current);
  if (path === null) {
    registryError(`No migration path for kind ${kind} ${version}->${current}`);
  }
  const applied = applyChain(body, path, kind);
  validateKind(registry, kind, current, applied.data);
  return { version: current, data: applied.data, migrations: applied.migrations };
}

/**
 * Normalize an extension payload written for `version` to the current
 * extension version (P3-C-002). Same rules as {@link migrateKind}.
 */
export function migrateExtension(
  registry: ExtensionRegistry,
  namespace: string,
  version: string,
  data: LcRecord,
): MigrationResult {
  const current = registry.currentExtension.get(namespace);
  if (current === undefined) registryError(`Extension not registered: ${namespace}`);
  if (version === current) {
    validateExtension(registry, namespace, version, data);
    return { version, data: copyRecord(data), migrations: [] };
  }
  const path = migrationPath(registry, namespace, version, current);
  if (path === null) {
    registryError(`No migration path for extension ${namespace} ${version}->${current}`);
  }
  const applied = applyChain(data, path, namespace);
  validateExtension(registry, namespace, current, applied.data);
  return { version: current, data: applied.data, migrations: applied.migrations };
}

/** Loads a schema document by path relative to the schema root. */
export type SchemaLoader = (relativePath: string) => LcRecord;

/** `io.lesscode.domain/User` 1.0.0 → 1.1.0: authentication defaults to password. */
const userV1ToV1_1: Migration = (body) =>
  "authentication" in body ? body : { ...body, authentication: "password" };

/** `io.lesscode.audit` 1.0.0 → 1.1.0: retentionDays becomes retention.days. */
const auditV1ToV1_1: Migration = (data) => {
  const out: Record<string, LcValue> = { ...data };
  if ("retentionDays" in out && !("retention" in out)) {
    out["retention"] = { days: out["retentionDays"]! };
    delete out["retentionDays"];
  }
  if (!("eventMode" in out)) out["eventMode"] = "changes";
  return out;
};

/** Reference owner of the P28-A kind and extension schemas. */
const REFERENCE_OWNER: SchemaOwner = {
  uri: "https://lesscode.example/contracts",
  key: "sha256:less-code-reference-owner",
};

/** Kind → its registered versions, oldest first; the last one is current. */
const DEFAULT_KIND_SCHEMAS: readonly (readonly [string, readonly (readonly [string, string])[]])[] =
  [
    [
      "io.lesscode.domain/User",
      [
        ["1.0.0", "kinds/user-1.0.0.json"],
        ["1.1.0", "kinds/user-1.1.0.json"],
      ],
    ],
    ["io.lesscode.domain/Vendor", [["1.0.0", "kinds/vendor-1.0.0.json"]]],
    ["io.lesscode.domain/PurchaseRequest", [["1.0.0", "kinds/purchase-request-1.0.0.json"]]],
    ["io.lesscode.domain/LineItem", [["1.0.0", "kinds/line-item-1.0.0.json"]]],
    ["io.lesscode.domain/Approval", [["1.0.0", "kinds/approval-1.0.0.json"]]],
    ["io.lesscode.policy/TenantPolicy", [["1.0.0", "kinds/tenant-policy-1.0.0.json"]]],
    ["io.lesscode.workflow/ApprovalWorkflow", [["1.0.0", "kinds/approval-workflow-1.0.0.json"]]],
    [
      "io.lesscode.integration/SecretRefConnector",
      [["1.0.0", "kinds/secret-ref-connector-1.0.0.json"]],
    ],
    ["io.lesscode.code/CalculationTask", [["1.0.0", "kinds/calculation-task-1.0.0.json"]]],
    ["io.lesscode.collab/TextNote", [["1.0.0", "kinds/text-note-1.0.0.json"]]],
  ];

/**
 * The reference registry of the accepted P28-A evidence (P3-C-002).
 *
 * Schema *documents* are supplied by the caller rather than embedded here:
 * they are governed evidence (`schemas/kinds/*.json`,
 * `schemas/extensions/*.json`), and a kernel that carried its own copy could
 * drift from them silently. The kind table, the current-version choices and
 * the migration edges are behaviour and live here, ported from
 * `lc_ir.registry.build_default_registry`.
 */
export function buildDefaultRegistry(loadSchema: SchemaLoader): ExtensionRegistry {
  let registry = emptyRegistry();
  for (const [kind, versions] of DEFAULT_KIND_SCHEMAS) {
    versions.forEach(([version, file], index) => {
      registry = registerKind(registry, kind, {
        version,
        schema: loadSchema(file),
        owner: REFERENCE_OWNER,
        current: index === versions.length - 1,
      });
    });
  }
  registry = registerExtension(registry, "io.lesscode.audit", {
    version: "1.0.0",
    schema: loadSchema("extensions/audit-1.0.0.json"),
    owner: REFERENCE_OWNER,
    current: false,
  });
  registry = registerExtension(registry, "io.lesscode.audit", {
    version: "1.1.0",
    schema: loadSchema("extensions/audit-1.1.0.json"),
    owner: REFERENCE_OWNER,
    current: true,
  });
  registry = registerExtension(registry, "io.lesscode.uihint", {
    version: "1.0.0",
    schema: loadSchema("extensions/uihint-1.0.0.json"),
    owner: REFERENCE_OWNER,
    current: true,
  });
  registry = registerMigration(registry, {
    subject: "io.lesscode.domain/User",
    fromVersion: "1.0.0",
    toVersion: "1.1.0",
    migrationId: "io.lesscode.domain.User/1.0.0-to-1.1.0",
    apply: userV1ToV1_1,
    owner: REFERENCE_OWNER,
  });
  registry = registerMigration(registry, {
    subject: "io.lesscode.audit",
    fromVersion: "1.0.0",
    toVersion: "1.1.0",
    migrationId: "io.lesscode.audit/1.0.0-to-1.1.0",
    apply: auditV1ToV1_1,
    owner: REFERENCE_OWNER,
  });
  return registry;
}
