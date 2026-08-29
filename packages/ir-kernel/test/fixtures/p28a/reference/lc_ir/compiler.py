"""Normalized compiler-facing contract over validated semantic objects."""

from __future__ import annotations

import copy
from typing import Any

from .canonical import semantic_hash, source_hash, validate_json_value
from .errors import CompileBlockedError, Diagnostic, RegistryError
from .kernel import validate_kernel
from .registry import SchemaRegistry


def _normalize_extensions(
    extensions: dict[str, Any],
    registry: SchemaRegistry,
    *,
    object_id: str | None,
) -> tuple[
    dict[str, Any],
    list[dict[str, Any]],
    list[Diagnostic],
]:
    validated: dict[str, Any] = {}
    opaque: list[dict[str, Any]] = []
    diagnostics: list[Diagnostic] = []
    for namespace in sorted(extensions):
        envelope = extensions[namespace]
        version = envelope["version"]
        required = envelope["required"]
        data = envelope["data"]
        try:
            (
                normalized_version,
                normalized_data,
                migrations,
            ) = registry.migrate_extension(
                namespace,
                version,
                data,
            )
            validated[namespace] = {
                "version": normalized_version,
                "required": required,
                "data": normalized_data,
            }
            if migrations:
                diagnostics.append(
                    Diagnostic(
                        "info",
                        "LC-EXT-MIGRATED",
                        f"Extension {namespace} migrated "
                        f"{version}->{normalized_version}",
                        object_id=object_id,
                        namespace=namespace,
                        details={"migrations": migrations},
                    )
                )
        except RegistryError as exc:
            opaque.append(
                {
                    "namespace": namespace,
                    "version": version,
                    "required": required,
                    "semanticHash": semantic_hash(data),
                }
            )
            diagnostics.append(
                Diagnostic(
                    "error" if required else "warning",
                    (
                        "LC-EXT-REQUIRED-UNAVAILABLE"
                        if required
                        else "LC-EXT-OPTIONAL-OPAQUE"
                    ),
                    str(exc),
                    object_id=object_id,
                    namespace=namespace,
                )
            )
    return validated, opaque, diagnostics


def compile_input(
    package: dict[str, Any],
    registry: SchemaRegistry,
    target: dict[str, Any],
) -> dict[str, Any]:
    """Build compiler input without raw YAML, editor state or source paths."""

    validate_kernel(package)
    validate_json_value(target)
    index = {obj["id"]: obj for obj in package["objects"]}
    diagnostics: list[Diagnostic] = []
    normalized_objects: list[dict[str, Any]] = []

    (
        package_extensions,
        package_opaque,
        package_diags,
    ) = _normalize_extensions(
        package["package"].get("extensions", {}),
        registry,
        object_id=None,
    )
    diagnostics.extend(package_diags)

    for obj in sorted(
        package["objects"],
        key=lambda item: item["id"],
    ):
        object_id = obj["id"]
        kind = obj["kind"]
        version = obj["schemaVersion"]
        body = obj["body"]
        try:
            (
                normalized_version,
                normalized_body,
                migrations,
            ) = registry.migrate_kind(kind, version, body)
        except RegistryError as exc:
            diagnostics.append(
                Diagnostic(
                    "error",
                    "LC-KIND-SCHEMA-UNAVAILABLE",
                    str(exc),
                    object_id=object_id,
                )
            )
            # The source layer retains the body. An unvalidated body is
            # intentionally never passed to a downstream compiler.
            continue

        resolved_refs: list[dict[str, Any]] = []
        for ref in sorted(
            obj["refs"],
            key=lambda item: (
                item["role"],
                item["target"],
                item["expectedKind"],
                item["required"],
            ),
        ):
            target_obj = index.get(ref["target"])
            if target_obj is None:
                diagnostics.append(
                    Diagnostic(
                        "error" if ref["required"] else "warning",
                        "LC-REF-MISSING",
                        f"Reference {ref['role']} targets missing "
                        f"stable ID {ref['target']}",
                        object_id=object_id,
                    )
                )
                continue
            if target_obj["kind"] != ref["expectedKind"]:
                diagnostics.append(
                    Diagnostic(
                        "error",
                        "LC-REF-KIND-MISMATCH",
                        f"Reference {ref['role']} expected "
                        f"{ref['expectedKind']} but resolved "
                        f"{target_obj['kind']}",
                        object_id=object_id,
                        details={"targetId": ref["target"]},
                    )
                )
                continue
            resolved_refs.append(
                {
                    "role": ref["role"],
                    "targetId": target_obj["id"],
                    "targetKind": target_obj["kind"],
                    "required": ref["required"],
                }
            )

        (
            validated_extensions,
            opaque_extensions,
            extension_diags,
        ) = _normalize_extensions(
            obj["extensions"],
            registry,
            object_id=object_id,
        )
        diagnostics.extend(extension_diags)

        normalized_semantic = {
            "id": object_id,
            "kind": kind,
            "schemaVersion": normalized_version,
            "name": obj["name"],
            "module": obj["module"],
            "lifecycle": obj["lifecycle"],
            "resolvedRefs": resolved_refs,
            "body": normalized_body,
            "extensions": validated_extensions,
        }
        normalized_objects.append(
            {
                **normalized_semantic,
                "semanticHash": semantic_hash(
                    normalized_semantic
                ),
                "sourceHash": source_hash(obj),
                "opaqueOptionalExtensions": [
                    item
                    for item in opaque_extensions
                    if not item["required"]
                ],
                "appliedMigrations": migrations,
            }
        )

    if any(
        diagnostic.severity == "error"
        for diagnostic in diagnostics
    ):
        raise CompileBlockedError(diagnostics)

    package_semantic = {
        "irVersion": package["irVersion"],
        "package": {
            "id": package["package"]["id"],
            "name": package["package"]["name"],
            "version": package["package"]["version"],
            "extensions": package_extensions,
        },
        "objects": normalized_objects,
    }
    return {
        "contractVersion": "1.0.0",
        "canonicalProfile": "LC-C14N-1",
        "package": package_semantic["package"],
        "objects": normalized_objects,
        "packageSemanticHash": semantic_hash(package_semantic),
        "packageSourceHash": source_hash(package),
        "opaqueOptionalPackageExtensions": [
            item
            for item in package_opaque
            if not item["required"]
        ],
        "target": copy.deepcopy(target),
        "diagnostics": [
            diagnostic.as_dict()
            for diagnostic in diagnostics
        ],
    }
