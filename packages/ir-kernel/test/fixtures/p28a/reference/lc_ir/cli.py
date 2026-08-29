"""Small command-line interface for reproduction and inspection."""

from __future__ import annotations

import argparse
import json

from .canonical import canonical_yaml_bytes, semantic_hash
from .compiler import compile_input
from .registry import build_default_registry
from .source_tree import load_source_tree


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(
        dest="command",
        required=True,
    )

    validate = sub.add_parser("validate")
    validate.add_argument("source_tree")

    compile_cmd = sub.add_parser("compile-input")
    compile_cmd.add_argument("source_tree")
    compile_cmd.add_argument(
        "--target",
        default="neutral",
    )

    canonical = sub.add_parser("canonical")
    canonical.add_argument("source_tree")

    args = parser.parse_args()
    package = load_source_tree(args.source_tree)

    if args.command == "validate":
        result = compile_input(
            package,
            build_default_registry(),
            {
                "name": "validation",
                "dialect": "neutral",
            },
        )
        print(
            json.dumps(
                {
                    "status": "ok",
                    "packageSemanticHash": result[
                        "packageSemanticHash"
                    ],
                },
                indent=2,
            )
        )
        return 0

    if args.command == "compile-input":
        result = compile_input(
            package,
            build_default_registry(),
            {
                "name": args.target,
                "dialect": "neutral",
            },
        )
        print(
            json.dumps(
                result,
                ensure_ascii=False,
                sort_keys=True,
                indent=2,
            )
        )
        return 0

    if args.command == "canonical":
        print(
            canonical_yaml_bytes(package).decode("utf-8"),
            end="",
        )
        print(f"# semantic-hash: {semantic_hash(package)}")
        return 0

    return 2


if __name__ == "__main__":
    raise SystemExit(main())
