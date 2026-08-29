"""Deterministic YAML and semantic hashing for the stable IR envelope."""

from __future__ import annotations

import copy
import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from typing import Any

import yaml

from .decimal_value import validate_decimal
from .errors import CanonicalizationError


class LCYamlLoader(yaml.SafeLoader):
    """Safe loader with duplicate-key rejection and YAML 1.2 booleans."""


LCYamlLoader.yaml_implicit_resolvers = copy.deepcopy(
    yaml.SafeLoader.yaml_implicit_resolvers
)
for first, resolvers in list(LCYamlLoader.yaml_implicit_resolvers.items()):
    LCYamlLoader.yaml_implicit_resolvers[first] = [
        (tag, regex)
        for tag, regex in resolvers
        if tag
        not in {
            "tag:yaml.org,2002:bool",
            "tag:yaml.org,2002:timestamp",
        }
    ]
LCYamlLoader.add_implicit_resolver(
    "tag:yaml.org,2002:bool",
    re.compile(r"^(?:true|false)$", re.IGNORECASE),
    list("tTfF"),
)


def _construct_unique_mapping(
    loader: LCYamlLoader, node: yaml.MappingNode, deep: bool = False
) -> dict[str, Any]:
    mapping: dict[str, Any] = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if not isinstance(key, str):
            raise CanonicalizationError(
                "Canonical YAML mapping keys must be strings, "
                f"got {type(key).__name__}"
            )
        if key in mapping:
            raise CanonicalizationError(f"Duplicate YAML key: {key!r}")
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


LCYamlLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_unique_mapping,
)


class LCYamlDumper(yaml.SafeDumper):
    """Deterministic dumper: no aliases and all strings are double quoted."""

    def ignore_aliases(self, data: Any) -> bool:
        return True


def _quoted_string(dumper: LCYamlDumper, value: str) -> yaml.ScalarNode:
    return dumper.represent_scalar(
        "tag:yaml.org,2002:str", value, style='"'
    )


LCYamlDumper.add_representer(str, _quoted_string)


def load_yaml(text: str) -> Any:
    try:
        value = yaml.load(text, Loader=LCYamlLoader)
    except yaml.YAMLError as exc:
        raise CanonicalizationError(f"Invalid YAML: {exc}") from exc
    validate_json_value(value)
    return value


def validate_json_value(
    value: Any,
    *,
    _path: str = "$",
    _active: set[int] | None = None,
) -> None:
    """Enforce the LC-C14N-1 value domain.

    Allowed values are null, booleans, arbitrary-precision integers, Unicode strings,
    arrays and string-keyed maps. Raw floats are rejected. Scaled decimal maps are
    validated as a distinguished canonical value.
    """

    active = _active if _active is not None else set()
    if value is None or isinstance(value, (str, bool)):
        return
    if isinstance(value, int) and not isinstance(value, bool):
        return
    if isinstance(value, float):
        raise CanonicalizationError(
            f"Raw float forbidden at {_path}; use lc.decimal"
        )
    if isinstance(value, Mapping):
        identity = id(value)
        if identity in active:
            raise CanonicalizationError(f"Cyclic mapping forbidden at {_path}")
        active.add(identity)
        try:
            if value.get("$type") == "lc.decimal":
                validate_decimal(dict(value))
                return
            for key, child in value.items():
                if not isinstance(key, str):
                    raise CanonicalizationError(
                        f"Non-string mapping key at {_path}: {key!r}"
                    )
                validate_json_value(
                    child,
                    _path=f"{_path}.{key}",
                    _active=active,
                )
        finally:
            active.remove(identity)
        return
    if isinstance(value, Sequence) and not isinstance(
        value, (str, bytes, bytearray)
    ):
        identity = id(value)
        if identity in active:
            raise CanonicalizationError(f"Cyclic sequence forbidden at {_path}")
        active.add(identity)
        try:
            for index, child in enumerate(value):
                validate_json_value(
                    child,
                    _path=f"{_path}[{index}]",
                    _active=active,
                )
        finally:
            active.remove(identity)
        return
    raise CanonicalizationError(
        f"Unsupported value type at {_path}: {type(value).__name__}"
    )


def _ref_sort_key(ref: Any) -> tuple[str, str, str, bool, str]:
    if not isinstance(ref, dict):
        return ("", "", "", False, repr(ref))
    return (
        str(ref.get("role", "")),
        str(ref.get("target", "")),
        str(ref.get("expectedKind", "")),
        bool(ref.get("required", False)),
        json.dumps(
            ref,
            sort_keys=True,
            ensure_ascii=False,
            separators=(",", ":"),
        ),
    )


def canonicalize(value: Any, *, path: tuple[str, ...] = ()) -> Any:
    validate_json_value(value)
    if isinstance(value, dict):
        if value.get("$type") == "lc.decimal":
            return {
                "$type": "lc.decimal",
                "coefficient": value["coefficient"],
                "scale": value["scale"],
            }
        return {
            key: canonicalize(value[key], path=path + (key,))
            for key in sorted(value)
        }
    if isinstance(value, list):
        items = [
            canonicalize(item, path=path + ("[]",)) for item in value
        ]
        if path == ("objects",):
            return sorted(
                items,
                key=lambda item: (
                    item.get("id", "")
                    if isinstance(item, dict)
                    else repr(item)
                ),
            )
        if path and path[-1] == "refs":
            return sorted(items, key=_ref_sort_key)
        return items
    return value


def canonical_json_bytes(value: Any) -> bytes:
    normalized = canonicalize(value)
    return json.dumps(
        normalized,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")


def canonical_yaml_bytes(value: Any) -> bytes:
    normalized = canonicalize(value)
    text = yaml.dump(
        normalized,
        Dumper=LCYamlDumper,
        allow_unicode=True,
        default_flow_style=False,
        explicit_start=True,
        sort_keys=False,
        width=100,
        line_break="\n",
    )
    if not text.endswith("\n"):
        text += "\n"
    return text.encode("utf-8")


def semantic_hash(value: Any) -> str:
    return "sha256:" + hashlib.sha256(
        canonical_json_bytes(value)
    ).hexdigest()


def source_hash(value: Any) -> str:
    return "sha256:" + hashlib.sha256(
        canonical_yaml_bytes(value)
    ).hexdigest()
