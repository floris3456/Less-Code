"""Stable kernel-envelope validation."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from .canonical import validate_json_value
from .errors import KernelValidationError

_SCHEMA_PATH = (
    Path(__file__).resolve().parents[2]
    / "schemas"
    / "kernel-envelope.schema.json"
)


def load_kernel_schema() -> dict[str, Any]:
    return json.loads(_SCHEMA_PATH.read_text(encoding="utf-8"))


def validate_kernel(package: dict[str, Any]) -> None:
    validate_json_value(package)
    validator = Draft202012Validator(load_kernel_schema())
    errors = sorted(
        validator.iter_errors(package),
        key=lambda err: list(err.absolute_path),
    )
    if errors:
        rendered = []
        for error in errors:
            path = "$" + "".join(
                f"[{part}]" if isinstance(part, int) else f".{part}"
                for part in error.absolute_path
            )
            rendered.append(f"{path}: {error.message}")
        raise KernelValidationError("; ".join(rendered))
    ids = [obj["id"] for obj in package["objects"]]
    duplicates = sorted({item for item in ids if ids.count(item) > 1})
    if duplicates:
        raise KernelValidationError(
            f"Duplicate stable object IDs: {duplicates}"
        )
