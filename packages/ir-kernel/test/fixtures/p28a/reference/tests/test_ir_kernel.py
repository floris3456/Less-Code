from __future__ import annotations

import copy
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator

from lc_ir.canonical import (
    canonical_json_bytes,
    canonical_yaml_bytes,
    load_yaml,
    semantic_hash,
)
from lc_ir.compiler import compile_input
from lc_ir.decimal_value import decimal_from_text, decimal_to_text
from lc_ir.errors import (
    CanonicalizationError,
    CompileBlockedError,
    NamespaceCollisionError,
)
from lc_ir.kernel import validate_kernel
from lc_ir.registry import build_default_registry
from lc_ir.source_tree import load_source_tree

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "fixtures" / "source"
COMPAT = ROOT / "fixtures" / "compatibility"
FULL = ROOT / "fixtures" / "purchase-approval.full.yaml"


def load_full() -> dict:
    value = load_yaml(FULL.read_text(encoding="utf-8"))
    validate_kernel(value)
    return value


def object_by_id(package: dict, object_id: str) -> dict:
    return next(item for item in package["objects"] if item["id"] == object_id)


def compiled_object(compiled: dict, object_id: str) -> dict:
    return next(item for item in compiled["objects"] if item["id"] == object_id)


def walk_keys(value):
    if isinstance(value, dict):
        for key, child in value.items():
            yield key
            yield from walk_keys(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk_keys(child)


class IRKernelContractTests(unittest.TestCase):
    maxDiff = None

    def setUp(self) -> None:
        self.package = load_full()
        self.registry = build_default_registry()
        self.target = {"name": "test", "dialect": "neutral"}

    def test_01_deterministic_parse_serialize_round_trip(self):
        first = canonical_yaml_bytes(self.package)
        reparsed = load_yaml(first.decode("utf-8"))
        second = canonical_yaml_bytes(reparsed)
        self.assertEqual(first, second)
        self.assertEqual(self.package, reparsed)

    def test_02_semantic_hash_ignores_comments_and_formatting(self):
        canonical = canonical_yaml_bytes(self.package).decode("utf-8")
        variant = "# presentation-only comment\n\n" + canonical.replace(
            '"irVersion": "1.0.0"',
            '"irVersion":    "1.0.0"   # spacing/comment',
            1,
        )
        parsed = load_yaml(variant)
        self.assertEqual(semantic_hash(self.package), semantic_hash(parsed))

    def test_03_object_and_ref_source_reorder_is_hash_stable(self):
        reordered = copy.deepcopy(self.package)
        reordered["objects"].reverse()
        for item in reordered["objects"]:
            item["refs"].reverse()
        self.assertEqual(
            semantic_hash(self.package),
            semantic_hash(reordered),
        )
        self.assertEqual(
            canonical_yaml_bytes(self.package),
            canonical_yaml_bytes(reordered),
        )

    def test_04_rename_preserves_id_and_changes_semantic_hash(self):
        changed = copy.deepcopy(self.package)
        vendor = object_by_id(changed, "lc:object:vendor-001")
        old_id = vendor["id"]
        before = semantic_hash(changed)
        vendor["name"] = "Supplier"
        self.assertEqual(old_id, vendor["id"])
        self.assertNotEqual(before, semantic_hash(changed))

    def test_05_reparent_preserves_id(self):
        changed = copy.deepcopy(self.package)
        request = object_by_id(
            changed,
            "lc:object:purchase-request-001",
        )
        old_id = request["id"]
        request["module"] = "lc:module:purchasing-v2"
        self.assertEqual(old_id, request["id"])
        validate_kernel(changed)

    def test_06_file_move_preserves_identity_and_semantic_hash(self):
        before = load_source_tree(SOURCE)
        before_hash = semantic_hash(before)
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "source"
            shutil.copytree(SOURCE, target)
            old = target / "objects" / "domain" / "vendor.yaml"
            new = (
                target
                / "objects"
                / "reorganized"
                / "suppliers"
                / "vendor.yaml"
            )
            new.parent.mkdir(parents=True, exist_ok=True)
            old.replace(new)
            after = load_source_tree(target)
        self.assertEqual(before_hash, semantic_hash(after))
        self.assertEqual(
            "lc:object:vendor-001",
            object_by_id(after, "lc:object:vendor-001")["id"],
        )

    def test_07_typed_references_resolve_by_id_after_rename(self):
        changed = copy.deepcopy(self.package)
        object_by_id(changed, "lc:object:vendor-001")["name"] = "Supplier"
        compiled = compile_input(changed, self.registry, self.target)
        request = compiled_object(
            compiled,
            "lc:object:purchase-request-001",
        )
        vendor_refs = [
            ref
            for ref in request["resolvedRefs"]
            if ref["role"] == "io.lesscode.procurement:vendor"
        ]
        self.assertEqual(1, len(vendor_refs))
        self.assertEqual(
            "lc:object:vendor-001",
            vendor_refs[0]["targetId"],
        )

    def test_08_typed_reference_kind_mismatch_blocks_compile(self):
        changed = copy.deepcopy(self.package)
        request = object_by_id(
            changed,
            "lc:object:purchase-request-001",
        )
        vendor_ref = next(
            ref
            for ref in request["refs"]
            if ref["role"] == "io.lesscode.procurement:vendor"
        )
        vendor_ref["expectedKind"] = "io.lesscode.domain/User"
        with self.assertRaises(CompileBlockedError) as raised:
            compile_input(changed, self.registry, self.target)
        codes = {item.code for item in raised.exception.diagnostics}
        self.assertIn("LC-REF-KIND-MISMATCH", codes)

    def test_09_unknown_extension_is_preserved_losslessly(self):
        note = object_by_id(
            self.package,
            "lc:object:collaborative-note-001",
        )
        unknown = copy.deepcopy(note["extensions"]["com.acme.future"])
        round_tripped = load_yaml(
            canonical_yaml_bytes(self.package).decode("utf-8")
        )
        note_after = object_by_id(
            round_tripped,
            "lc:object:collaborative-note-001",
        )
        self.assertEqual(
            unknown,
            note_after["extensions"]["com.acme.future"],
        )
        self.assertEqual(
            4,
            unknown["data"]["nested"]["threshold"]["scale"],
        )

    def test_10_namespace_collision_is_rejected(self):
        with self.assertRaises(NamespaceCollisionError):
            self.registry.claim_namespace(
                "io.lesscode.audit",
                "https://evil.example/plugin",
                "sha256:different-owner",
            )

    def test_11_old_reader_new_writer_optional_extension_is_opaque(self):
        package = load_yaml(
            (
                COMPAT
                / "old-reader_new-writer_optional-extension.yaml"
            ).read_text(encoding="utf-8")
        )
        compiled = compile_input(package, self.registry, self.target)
        warnings = [
            item
            for item in compiled["diagnostics"]
            if item["code"] == "LC-EXT-OPTIONAL-OPAQUE"
            and item.get("namespace")
            == "org.example.newfeature"
        ]
        self.assertEqual(1, len(warnings))
        request = compiled_object(
            compiled,
            "lc:object:purchase-request-001",
        )
        opaque = {
            item["namespace"]
            for item in request["opaqueOptionalExtensions"]
        }
        self.assertIn("org.example.newfeature", opaque)

    def test_12_old_reader_new_writer_required_extension_blocks(self):
        path = (
            COMPAT
            / "old-reader_new-writer_required-extension.yaml"
        )
        package = load_yaml(path.read_text(encoding="utf-8"))
        before = canonical_yaml_bytes(package)
        with self.assertRaises(CompileBlockedError) as raised:
            compile_input(package, self.registry, self.target)
        self.assertEqual(before, canonical_yaml_bytes(package))
        codes = {item.code for item in raised.exception.diagnostics}
        self.assertIn("LC-EXT-REQUIRED-UNAVAILABLE", codes)

    def test_13_new_reader_old_writer_kind_is_migrated(self):
        package = load_yaml(
            (
                COMPAT / "new-reader_old-writer_kind-v1.yaml"
            ).read_text(encoding="utf-8")
        )
        compiled = compile_input(package, self.registry, self.target)
        user = compiled_object(compiled, "lc:object:user-001")
        self.assertEqual("1.1.0", user["schemaVersion"])
        self.assertEqual("password", user["body"]["authentication"])
        self.assertIn(
            "io.lesscode.domain.User/1.0.0-to-1.1.0",
            user["appliedMigrations"],
        )

    def test_14_plugin_uninstall_fails_safely_and_keeps_ir(self):
        before = canonical_yaml_bytes(self.package)
        registry = self.registry.without_namespace(
            "io.lesscode.audit"
        )
        with self.assertRaises(CompileBlockedError) as raised:
            compile_input(self.package, registry, self.target)
        self.assertEqual(before, canonical_yaml_bytes(self.package))
        codes = [item.code for item in raised.exception.diagnostics]
        self.assertIn("LC-EXT-REQUIRED-UNAVAILABLE", codes)
        self.assertIn("LC-EXT-OPTIONAL-OPAQUE", codes)

    def test_15_extension_migration_is_versioned_and_idempotent(self):
        version, data, migrations = self.registry.migrate_extension(
            "io.lesscode.audit",
            "1.0.0",
            {"retentionDays": 365},
        )
        self.assertEqual("1.1.0", version)
        self.assertEqual(
            {"retention": {"days": 365}, "eventMode": "changes"},
            data,
        )
        self.assertEqual(
            ["io.lesscode.audit/1.0.0-to-1.1.0"],
            migrations,
        )
        version2, data2, migrations2 = self.registry.migrate_extension(
            "io.lesscode.audit",
            version,
            data,
        )
        self.assertEqual((version, data, []), (version2, data2, migrations2))

    def test_16_unavailable_kind_version_is_preserved_but_blocks(self):
        package = load_yaml(
            (
                COMPAT / "old-reader_new-writer_kind-v2.yaml"
            ).read_text(encoding="utf-8")
        )
        before = canonical_yaml_bytes(package)
        with self.assertRaises(CompileBlockedError) as raised:
            compile_input(package, self.registry, self.target)
        self.assertEqual(before, canonical_yaml_bytes(package))
        codes = {item.code for item in raised.exception.diagnostics}
        self.assertIn("LC-KIND-SCHEMA-UNAVAILABLE", codes)

    def test_17_scaled_decimal_round_trip_is_exact(self):
        for text in [
            "0.1250",
            "1000.00",
            "-0.00100",
            "0.00",
            "12345678901234567890.0001",
        ]:
            value = decimal_from_text(text)
            self.assertEqual(text, decimal_to_text(value))
            parsed = load_yaml(
                canonical_yaml_bytes(value).decode("utf-8")
            )
            self.assertEqual(value, parsed)

    def test_18_raw_float_is_rejected(self):
        with self.assertRaises(CanonicalizationError):
            canonical_json_bytes({"amount": 0.1})
        with self.assertRaises(CanonicalizationError):
            load_yaml("amount: 0.1\n")

    def test_19_compiler_contract_is_normalized_not_raw_source(self):
        compiled = compile_input(
            self.package,
            self.registry,
            {
                "name": "postgres",
                "dialect": "postgresql",
            },
        )
        schema = json.loads(
            (ROOT / "schemas" / "compiler-input.schema.json").read_text(
                encoding="utf-8"
            )
        )
        errors = list(Draft202012Validator(schema).iter_errors(compiled))
        self.assertEqual([], errors)
        forbidden = {
            "rawYaml",
            "editorState",
            "sourcePath",
            "filePath",
        }
        self.assertTrue(forbidden.isdisjoint(set(walk_keys(compiled))))
        request = compiled_object(
            compiled,
            "lc:object:purchase-request-001",
        )
        self.assertIn("resolvedRefs", request)
        self.assertNotIn("refs", request)
        self.assertEqual(
            "1.1.0",
            request["extensions"]["io.lesscode.audit"]["version"],
        )

    def test_20_shared_fixture_covers_required_domains_and_secretref(self):
        kinds = {item["kind"] for item in self.package["objects"]}
        expected = {
            "io.lesscode.domain/User",
            "io.lesscode.domain/Vendor",
            "io.lesscode.domain/PurchaseRequest",
            "io.lesscode.domain/LineItem",
            "io.lesscode.domain/Approval",
            "io.lesscode.policy/TenantPolicy",
            "io.lesscode.workflow/ApprovalWorkflow",
            "io.lesscode.integration/SecretRefConnector",
            "io.lesscode.code/CalculationTask",
            "io.lesscode.collab/TextNote",
        }
        self.assertEqual(expected, kinds)
        ids = [item["id"] for item in self.package["objects"]]
        self.assertEqual(len(ids), len(set(ids)))
        connector = object_by_id(
            self.package,
            "lc:object:vendor-connector-001",
        )
        self.assertEqual(
            "secretref:vendor-registry-api",
            connector["body"]["secretRef"],
        )
        self.assertFalse(
            {"secret", "password", "token", "apiKey"}
            & set(connector["body"])
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
