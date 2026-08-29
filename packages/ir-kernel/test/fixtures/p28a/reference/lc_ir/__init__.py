"""Less Code P28-A executable IR kernel prototype."""

from .canonical import (
    canonical_json_bytes,
    canonical_yaml_bytes,
    load_yaml,
    semantic_hash,
    source_hash,
)
from .compiler import compile_input
from .decimal_value import decimal_from_text, decimal_to_text
from .kernel import validate_kernel
from .registry import SchemaRegistry, build_default_registry
from .source_tree import load_source_tree, write_source_tree

__all__ = [
    "SchemaRegistry",
    "build_default_registry",
    "canonical_json_bytes",
    "canonical_yaml_bytes",
    "compile_input",
    "decimal_from_text",
    "decimal_to_text",
    "load_source_tree",
    "load_yaml",
    "semantic_hash",
    "source_hash",
    "validate_kernel",
    "write_source_tree",
]
