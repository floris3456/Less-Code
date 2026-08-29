"""Layout-independent source-tree loading and deterministic emission."""

from __future__ import annotations

import copy
import re
from pathlib import Path
from typing import Any

from .canonical import canonical_yaml_bytes, load_yaml
from .errors import KernelValidationError
from .kernel import validate_kernel


def load_yaml_file(path: Path) -> Any:
    return load_yaml(path.read_text(encoding="utf-8"))


def load_source_tree(root: str | Path) -> dict[str, Any]:
    root_path = Path(root)
    package_path = root_path / "package.yaml"
    if not package_path.is_file():
        raise FileNotFoundError(package_path)
    header = load_yaml_file(package_path)
    if not isinstance(header, dict) or set(header) != {
        "irVersion",
        "package",
    }:
        raise KernelValidationError(
            "package.yaml must contain exactly irVersion and package"
        )
    objects_root = root_path / "objects"
    objects: list[dict[str, Any]] = []
    if objects_root.exists():
        for path in sorted(objects_root.rglob("*.yaml")):
            value = load_yaml_file(path)
            if not isinstance(value, dict):
                raise KernelValidationError(
                    f"Object shard must be a mapping: {path}"
                )
            objects.append(value)
    package = {
        "irVersion": header["irVersion"],
        "package": header["package"],
        "objects": objects,
    }
    validate_kernel(package)
    return package


def _safe_filename(object_id: str) -> str:
    return re.sub(
        r"[^A-Za-z0-9._-]+",
        "_",
        object_id,
    ) + ".yaml"


def write_source_tree(
    package: dict[str, Any],
    root: str | Path,
) -> None:
    validate_kernel(package)
    root_path = Path(root)
    objects_path = root_path / "objects"
    objects_path.mkdir(parents=True, exist_ok=True)
    header = {
        "irVersion": package["irVersion"],
        "package": copy.deepcopy(package["package"]),
    }
    (root_path / "package.yaml").write_bytes(
        canonical_yaml_bytes(header)
    )
    for obj in sorted(
        package["objects"],
        key=lambda item: item["id"],
    ):
        (objects_path / _safe_filename(obj["id"])).write_bytes(
            canonical_yaml_bytes(obj)
        )
