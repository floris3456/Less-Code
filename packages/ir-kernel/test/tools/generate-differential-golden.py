"""Record golden outputs for the differential corpus from the P28-A reference.

Read-only with respect to the accepted evidence: the reference package under
``test/fixtures/p28a/reference`` is imported, never modified. Run it with a
throwaway virtualenv that has the recorded PyYAML version installed:

    python3 -m venv /tmp/lc-ref-venv
    /tmp/lc-ref-venv/bin/pip install pyyaml==6.0.3 jsonschema==4.26.0
    /tmp/lc-ref-venv/bin/python test/tools/generate-differential-golden.py

For every corpus vector this records what the *reference implementation*
produces:

- ``yaml``: ``lc_ir.canonical.canonical_yaml_bytes`` decoded as UTF-8;
- ``semanticHash``: ``lc_ir.canonical.semantic_hash``;
- ``sourceHash``: ``lc_ir.canonical.source_hash``.

The TypeScript kernel must reproduce all three exactly
(``test/differential.spec.ts``). A vector that the reference rejects is a bug
in the corpus generator, not an expected outcome — the corpus only contains
values that are valid under the strict LC-C14N-1 profile — so this script
fails loudly instead of recording the rejection.
"""

from __future__ import annotations

import json
import platform
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent.parent
REFERENCE = PACKAGE / "test" / "fixtures" / "p28a" / "reference"
DIFFERENTIAL = PACKAGE / "test" / "fixtures" / "differential"

sys.path.insert(0, str(REFERENCE))

import yaml as pyyaml  # noqa: E402

from lc_ir.canonical import (  # noqa: E402
    canonical_yaml_bytes,
    semantic_hash,
    source_hash,
)


def decode(node: object) -> object:
    """Decode the corpus JSON encoding into the reference value domain."""
    if isinstance(node, list):
        return [decode(item) for item in node]
    if isinstance(node, dict):
        if set(node) == {"$int"} and isinstance(node["$int"], str):
            return int(node["$int"])
        return {key: decode(value) for key, value in node.items()}
    if isinstance(node, float):
        raise SystemExit("corpus contains a float; the strict profile forbids it")
    return node


def main() -> None:
    corpus = json.loads((DIFFERENTIAL / "corpus.json").read_text(encoding="utf-8"))
    golden: dict[str, dict[str, str]] = {}
    for vector in corpus["vectors"]:
        value = decode(vector["value"])
        try:
            golden[vector["id"]] = {
                "yaml": canonical_yaml_bytes(value).decode("utf-8"),
                "semanticHash": semantic_hash(value),
                "sourceHash": source_hash(value),
            }
        except Exception as exc:  # noqa: BLE001 - surface the vector that failed
            raise SystemExit(f"reference rejected vector {vector['id']}: {exc}") from exc

    payload = {
        "reference": {
            "python": platform.python_version(),
            "implementation": platform.python_implementation(),
            "PyYAML": pyyaml.__version__,
        },
        "seed": corpus["seed"],
        "count": len(golden),
        "vectors": golden,
    }
    out = DIFFERENTIAL / "golden.json"
    out.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(f"wrote {len(golden)} golden outputs to {out}")


if __name__ == "__main__":
    main()
