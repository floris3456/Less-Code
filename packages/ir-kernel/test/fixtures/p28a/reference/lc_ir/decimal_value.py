"""Lossless scaled-decimal representation for LC-C14N-1.

Raw IEEE-754 floats are not canonical IR values. Business decimals are represented as:

    {"$type": "lc.decimal", "coefficient": "123450", "scale": 3}

which denotes 123.450 and preserves the declared scale exactly.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

from .errors import CanonicalizationError

_DECIMAL_TEXT = re.compile(
    r"^(?P<sign>-?)(?P<int>0|[1-9][0-9]*)(?:\.(?P<frac>[0-9]+))?$"
)
_COEFFICIENT = re.compile(r"^(?:0|-[1-9][0-9]*|[1-9][0-9]*)$")


def decimal_from_text(text: str) -> dict[str, Any]:
    match = _DECIMAL_TEXT.fullmatch(text)
    if not match:
        raise CanonicalizationError(f"Invalid canonical decimal text: {text!r}")
    sign = match.group("sign")
    integer = match.group("int")
    fraction = match.group("frac") or ""
    digits = integer + fraction
    if set(digits) <= {"0"}:
        coefficient = "0"
    else:
        coefficient = sign + digits.lstrip("0")
    return {
        "$type": "lc.decimal",
        "coefficient": coefficient,
        "scale": len(fraction),
    }


def validate_decimal(value: Any) -> None:
    if not isinstance(value, dict) or set(value) != {
        "$type",
        "coefficient",
        "scale",
    }:
        raise CanonicalizationError(
            "Decimal must contain exactly $type, coefficient and scale"
        )
    if value.get("$type") != "lc.decimal":
        raise CanonicalizationError("Decimal $type must be lc.decimal")
    coefficient = value.get("coefficient")
    scale = value.get("scale")
    if not isinstance(coefficient, str) or not _COEFFICIENT.fullmatch(coefficient):
        raise CanonicalizationError(
            f"Non-canonical decimal coefficient: {coefficient!r}"
        )
    if not isinstance(scale, int) or isinstance(scale, bool) or scale < 0:
        raise CanonicalizationError(
            f"Decimal scale must be a non-negative integer: {scale!r}"
        )


def decimal_to_text(value: dict[str, Any]) -> str:
    validate_decimal(value)
    coefficient = value["coefficient"]
    scale = value["scale"]
    negative = coefficient.startswith("-")
    digits = coefficient[1:] if negative else coefficient
    if scale == 0:
        rendered = digits
    elif len(digits) <= scale:
        rendered = "0." + ("0" * (scale - len(digits))) + digits
    else:
        rendered = digits[:-scale] + "." + digits[-scale:]
    if negative and coefficient != "0":
        rendered = "-" + rendered
    return rendered


def decimal_to_decimal(value: dict[str, Any]) -> Decimal:
    """Return an exact Decimal without converting through binary float."""
    return Decimal(decimal_to_text(value))
