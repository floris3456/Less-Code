"""Typed failure modes for the P28-A contract."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


class IRContractError(Exception):
    """Base class for contract violations."""


class KernelValidationError(IRContractError):
    """The stable envelope is structurally invalid."""


class CanonicalizationError(IRContractError):
    """A value cannot be represented by LC-C14N-1."""


class NamespaceCollisionError(IRContractError):
    """Two owners attempted to claim the same namespace."""


class RegistryError(IRContractError):
    """A schema or migration registry operation is invalid."""


@dataclass(frozen=True)
class Diagnostic:
    severity: str
    code: str
    message: str
    object_id: str | None = None
    namespace: str | None = None
    details: dict[str, Any] | None = None

    def as_dict(self) -> dict[str, Any]:
        result: dict[str, Any] = {
            "severity": self.severity,
            "code": self.code,
            "message": self.message,
        }
        if self.object_id is not None:
            result["objectId"] = self.object_id
        if self.namespace is not None:
            result["namespace"] = self.namespace
        if self.details:
            result["details"] = self.details
        return result


class CompileBlockedError(IRContractError):
    """Compilation is blocked, while canonical source remains preservable."""

    def __init__(self, diagnostics: list[Diagnostic]):
        self.diagnostics = diagnostics
        summary = "; ".join(
            f"{d.code}: {d.message}" for d in diagnostics if d.severity == "error"
        )
        super().__init__(summary or "Compilation blocked")
