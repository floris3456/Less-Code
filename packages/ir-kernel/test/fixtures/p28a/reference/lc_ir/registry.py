"""Explicit namespace, schema, compatibility and migration registry."""

from __future__ import annotations

import copy
import json
import re
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from jsonschema import Draft202012Validator

from .canonical import canonical_json_bytes
from .errors import NamespaceCollisionError, RegistryError

_NAMESPACE = re.compile(r"^[a-z][a-z0-9]*(?:\.[a-z0-9-]+)+$")
_SEMVER = re.compile(
    r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$"
)
Migration = Callable[[dict[str, Any]], dict[str, Any]]


@dataclass(frozen=True)
class NamespaceClaim:
    namespace: str
    owner_uri: str
    owner_key: str


@dataclass(frozen=True)
class RegisteredSchema:
    subject: str
    version: str
    owner_uri: str
    owner_key: str
    schema: dict[str, Any]

    @property
    def digest(self) -> str:
        import hashlib

        return hashlib.sha256(canonical_json_bytes(self.schema)).hexdigest()


@dataclass(frozen=True)
class RegisteredMigration:
    subject: str
    from_version: str
    to_version: str
    migration_id: str
    function: Migration


class SchemaRegistry:
    """Registry with conservative exact-version interpretation.

    A reader never guesses that an unseen semantic version is compatible. It either
    validates the exact registered version or follows a registered deterministic
    migration chain. Unavailable optional extension envelopes remain opaque and are
    preserved by the source layer; unavailable required extensions block compilation.
    """

    def __init__(self) -> None:
        self._claims: dict[str, NamespaceClaim] = {}
        self._kind_schemas: dict[
            tuple[str, str], RegisteredSchema
        ] = {}
        self._extension_schemas: dict[
            tuple[str, str], RegisteredSchema
        ] = {}
        self._kind_current: dict[str, str] = {}
        self._extension_current: dict[str, str] = {}
        self._migrations: dict[
            tuple[str, str], list[RegisteredMigration]
        ] = {}

    def clone(self) -> "SchemaRegistry":
        result = SchemaRegistry()
        result._claims = copy.deepcopy(self._claims)
        result._kind_schemas = copy.deepcopy(self._kind_schemas)
        result._extension_schemas = copy.deepcopy(
            self._extension_schemas
        )
        result._kind_current = copy.deepcopy(self._kind_current)
        result._extension_current = copy.deepcopy(
            self._extension_current
        )
        result._migrations = {
            key: list(value) for key, value in self._migrations.items()
        }
        return result

    @staticmethod
    def namespace_for_kind(kind: str) -> str:
        if "/" not in kind:
            raise RegistryError(f"Kind is not namespaced: {kind!r}")
        return kind.split("/", 1)[0]

    def claim_namespace(
        self,
        namespace: str,
        owner_uri: str,
        owner_key: str,
    ) -> None:
        if not _NAMESPACE.fullmatch(namespace):
            raise RegistryError(
                f"Invalid reverse-DNS namespace: {namespace!r}"
            )
        incoming = NamespaceClaim(namespace, owner_uri, owner_key)
        existing = self._claims.get(namespace)
        if existing is None:
            self._claims[namespace] = incoming
            return
        if existing != incoming:
            raise NamespaceCollisionError(
                f"Namespace {namespace!r} is owned by "
                f"{existing.owner_uri} / {existing.owner_key}; "
                f"claim from {owner_uri} / {owner_key} rejected"
            )

    def _register(
        self,
        store: dict[tuple[str, str], RegisteredSchema],
        subject: str,
        version: str,
        schema: dict[str, Any],
        owner_uri: str,
        owner_key: str,
    ) -> None:
        if not _SEMVER.fullmatch(version):
            raise RegistryError(
                f"Invalid semantic version: {version!r}"
            )
        namespace = (
            self.namespace_for_kind(subject)
            if "/" in subject
            else subject
        )
        self.claim_namespace(namespace, owner_uri, owner_key)
        registered = RegisteredSchema(
            subject,
            version,
            owner_uri,
            owner_key,
            copy.deepcopy(schema),
        )
        key = (subject, version)
        existing = store.get(key)
        if existing and existing.digest != registered.digest:
            raise RegistryError(
                f"Schema {subject}@{version} already registered "
                "with different content"
            )
        store[key] = registered

    def register_kind(
        self,
        kind: str,
        version: str,
        schema: dict[str, Any],
        *,
        owner_uri: str,
        owner_key: str,
        current: bool = False,
    ) -> None:
        self._register(
            self._kind_schemas,
            kind,
            version,
            schema,
            owner_uri,
            owner_key,
        )
        if current or kind not in self._kind_current:
            self._kind_current[kind] = version

    def register_extension(
        self,
        namespace: str,
        version: str,
        schema: dict[str, Any],
        *,
        owner_uri: str,
        owner_key: str,
        current: bool = False,
    ) -> None:
        self._register(
            self._extension_schemas,
            namespace,
            version,
            schema,
            owner_uri,
            owner_key,
        )
        if current or namespace not in self._extension_current:
            self._extension_current[namespace] = version

    def register_migration(
        self,
        subject: str,
        from_version: str,
        to_version: str,
        migration_id: str,
        function: Migration,
    ) -> None:
        if from_version == to_version:
            raise RegistryError("Migration endpoints must differ")
        if (
            not _SEMVER.fullmatch(from_version)
            or not _SEMVER.fullmatch(to_version)
        ):
            raise RegistryError(
                "Migration endpoints must be semantic versions"
            )
        record = RegisteredMigration(
            subject,
            from_version,
            to_version,
            migration_id,
            function,
        )
        key = (subject, from_version)
        existing = self._migrations.setdefault(key, [])
        if any(
            item.to_version == to_version
            and item.migration_id != migration_id
            for item in existing
        ):
            raise RegistryError(
                f"Conflicting migration edge {subject} "
                f"{from_version}->{to_version}"
            )
        if not any(
            item.to_version == to_version
            and item.migration_id == migration_id
            for item in existing
        ):
            existing.append(record)
            existing.sort(
                key=lambda item: (
                    item.to_version,
                    item.migration_id,
                )
            )

    def without_namespace(self, namespace: str) -> "SchemaRegistry":
        result = self.clone()
        result._extension_schemas = {
            key: value
            for key, value in result._extension_schemas.items()
            if key[0] != namespace
        }
        result._extension_current.pop(namespace, None)
        result._kind_schemas = {
            key: value
            for key, value in result._kind_schemas.items()
            if self.namespace_for_kind(key[0]) != namespace
        }
        result._kind_current = {
            key: value
            for key, value in result._kind_current.items()
            if self.namespace_for_kind(key) != namespace
        }
        # The namespace claim remains reserved after uninstall.
        return result

    def has_kind(self, kind: str, version: str) -> bool:
        return (kind, version) in self._kind_schemas

    def has_extension(
        self,
        namespace: str,
        version: str,
    ) -> bool:
        return (namespace, version) in self._extension_schemas

    def current_kind_version(self, kind: str) -> str | None:
        return self._kind_current.get(kind)

    def current_extension_version(
        self,
        namespace: str,
    ) -> str | None:
        return self._extension_current.get(namespace)

    @staticmethod
    def _validate(
        schema: dict[str, Any],
        value: dict[str, Any],
        label: str,
    ) -> None:
        errors = sorted(
            Draft202012Validator(schema).iter_errors(value),
            key=lambda err: list(err.absolute_path),
        )
        if errors:
            details = "; ".join(
                f"{label}{''.join(f'[{p}]' if isinstance(p, int) else f'.{p}' for p in err.absolute_path)}: {err.message}"
                for err in errors
            )
            raise RegistryError(details)

    def validate_kind(
        self,
        kind: str,
        version: str,
        body: dict[str, Any],
    ) -> None:
        record = self._kind_schemas.get((kind, version))
        if record is None:
            raise RegistryError(
                f"Kind schema unavailable: {kind}@{version}"
            )
        self._validate(record.schema, body, f"{kind}@{version}")

    def validate_extension(
        self,
        namespace: str,
        version: str,
        data: dict[str, Any],
    ) -> None:
        record = self._extension_schemas.get(
            (namespace, version)
        )
        if record is None:
            raise RegistryError(
                "Extension schema unavailable: "
                f"{namespace}@{version}"
            )
        self._validate(
            record.schema,
            data,
            f"{namespace}@{version}",
        )

    def _migration_path(
        self,
        subject: str,
        from_version: str,
        to_version: str,
    ) -> list[RegisteredMigration] | None:
        queue: deque[
            tuple[str, list[RegisteredMigration]]
        ] = deque([(from_version, [])])
        best_depth: dict[str, int] = {from_version: 0}
        found: list[list[RegisteredMigration]] = []
        shortest: int | None = None
        while queue:
            version, path = queue.popleft()
            if shortest is not None and len(path) > shortest:
                continue
            if version == to_version:
                shortest = len(path)
                found.append(path)
                continue
            for edge in self._migrations.get((subject, version), []):
                next_depth = len(path) + 1
                previous = best_depth.get(edge.to_version)
                if previous is None or next_depth <= previous:
                    best_depth[edge.to_version] = next_depth
                    queue.append(
                        (edge.to_version, path + [edge])
                    )
        if not found:
            return None
        signatures = {
            tuple(
                (
                    edge.from_version,
                    edge.to_version,
                    edge.migration_id,
                )
                for edge in path
            )
            for path in found
        }
        if len(signatures) != 1:
            raise RegistryError(
                "Ambiguous migration path for "
                f"{subject} {from_version}->{to_version}"
            )
        return found[0]

    def migrate_kind(
        self,
        kind: str,
        version: str,
        body: dict[str, Any],
    ) -> tuple[str, dict[str, Any], list[str]]:
        current = self._kind_current.get(kind)
        if current is None:
            raise RegistryError(f"Kind not registered: {kind}")
        if version == current:
            self.validate_kind(kind, version, body)
            return version, copy.deepcopy(body), []
        path = self._migration_path(kind, version, current)
        if path is None:
            raise RegistryError(
                f"No migration path for kind {kind} "
                f"{version}->{current}"
            )
        data = copy.deepcopy(body)
        ids: list[str] = []
        for edge in path:
            data = edge.function(copy.deepcopy(data))
            ids.append(edge.migration_id)
        self.validate_kind(kind, current, data)
        return current, data, ids

    def migrate_extension(
        self,
        namespace: str,
        version: str,
        data: dict[str, Any],
    ) -> tuple[str, dict[str, Any], list[str]]:
        current = self._extension_current.get(namespace)
        if current is None:
            raise RegistryError(
                f"Extension not registered: {namespace}"
            )
        if version == current:
            self.validate_extension(namespace, version, data)
            return version, copy.deepcopy(data), []
        path = self._migration_path(
            namespace,
            version,
            current,
        )
        if path is None:
            raise RegistryError(
                "No migration path for extension "
                f"{namespace} {version}->{current}"
            )
        result = copy.deepcopy(data)
        ids: list[str] = []
        for edge in path:
            result = edge.function(copy.deepcopy(result))
            ids.append(edge.migration_id)
        self.validate_extension(namespace, current, result)
        return current, result, ids


def _schema(relative: str) -> dict[str, Any]:
    root = Path(__file__).resolve().parents[2] / "schemas"
    return json.loads(
        (root / relative).read_text(encoding="utf-8")
    )


def _user_v1_to_v1_1(
    body: dict[str, Any],
) -> dict[str, Any]:
    result = copy.deepcopy(body)
    result.setdefault("authentication", "password")
    return result


def _audit_v1_to_v1_1(
    data: dict[str, Any],
) -> dict[str, Any]:
    result = copy.deepcopy(data)
    if "retentionDays" in result and "retention" not in result:
        result["retention"] = {
            "days": result.pop("retentionDays")
        }
    result.setdefault("eventMode", "changes")
    return result


def build_default_registry() -> SchemaRegistry:
    registry = SchemaRegistry()
    owner = {
        "owner_uri": "https://lesscode.example/contracts",
        "owner_key": "sha256:less-code-reference-owner",
    }
    kind_files = {
        "io.lesscode.domain/User": [
            ("1.0.0", "kinds/user-1.0.0.json"),
            ("1.1.0", "kinds/user-1.1.0.json"),
        ],
        "io.lesscode.domain/Vendor": [
            ("1.0.0", "kinds/vendor-1.0.0.json")
        ],
        "io.lesscode.domain/PurchaseRequest": [
            (
                "1.0.0",
                "kinds/purchase-request-1.0.0.json",
            )
        ],
        "io.lesscode.domain/LineItem": [
            ("1.0.0", "kinds/line-item-1.0.0.json")
        ],
        "io.lesscode.domain/Approval": [
            ("1.0.0", "kinds/approval-1.0.0.json")
        ],
        "io.lesscode.policy/TenantPolicy": [
            ("1.0.0", "kinds/tenant-policy-1.0.0.json")
        ],
        "io.lesscode.workflow/ApprovalWorkflow": [
            (
                "1.0.0",
                "kinds/approval-workflow-1.0.0.json",
            )
        ],
        "io.lesscode.integration/SecretRefConnector": [
            (
                "1.0.0",
                "kinds/secret-ref-connector-1.0.0.json",
            )
        ],
        "io.lesscode.code/CalculationTask": [
            (
                "1.0.0",
                "kinds/calculation-task-1.0.0.json",
            )
        ],
        "io.lesscode.collab/TextNote": [
            ("1.0.0", "kinds/text-note-1.0.0.json")
        ],
    }
    for kind, versions in kind_files.items():
        for index, (version, filename) in enumerate(versions):
            registry.register_kind(
                kind,
                version,
                _schema(filename),
                current=index == len(versions) - 1,
                **owner,
            )
    registry.register_extension(
        "io.lesscode.audit",
        "1.0.0",
        _schema("extensions/audit-1.0.0.json"),
        current=False,
        **owner,
    )
    registry.register_extension(
        "io.lesscode.audit",
        "1.1.0",
        _schema("extensions/audit-1.1.0.json"),
        current=True,
        **owner,
    )
    registry.register_extension(
        "io.lesscode.uihint",
        "1.0.0",
        _schema("extensions/uihint-1.0.0.json"),
        current=True,
        **owner,
    )
    registry.register_migration(
        "io.lesscode.domain/User",
        "1.0.0",
        "1.1.0",
        "io.lesscode.domain.User/1.0.0-to-1.1.0",
        _user_v1_to_v1_1,
    )
    registry.register_migration(
        "io.lesscode.audit",
        "1.0.0",
        "1.1.0",
        "io.lesscode.audit/1.0.0-to-1.1.0",
        _audit_v1_to_v1_1,
    )
    return registry
