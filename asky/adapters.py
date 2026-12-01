"""Adapters over the five inherited, read-only engines in ../inherited.

The inherited files are imported unmodified. Nothing here edits them.
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import sys

sys.dont_write_bytecode = True  # never write __pycache__ into inherited/

ROOT = pathlib.Path(__file__).resolve().parent.parent
INHERITED = ROOT / "inherited"
if str(INHERITED) not in sys.path:
    sys.path.insert(0, str(INHERITED))

import cold_cases  # noqa: E402
import kiro_task_intent  # noqa: E402,F401
import kw_owner_intent_corrections  # noqa: E402
import living_stack  # noqa: E402
import provenance_gate  # noqa: E402

ExportError = living_stack.ExportError
ColdCaseError = cold_cases.ColdCaseError
EvidenceInputError = provenance_gate.EvidenceInputError

MANIFEST = ROOT / "Inherited Source Manifest.json"


def verify_inherited_lineage() -> list[dict]:
    """Compare inherited/*.py SHA256 with the manifest. Returns per-file results."""
    entries = json.loads(MANIFEST.read_text(encoding="utf-8-sig"))
    out = []
    for e in entries:
        p = INHERITED / e["name"]
        actual = hashlib.sha256(p.read_bytes()).hexdigest().upper() if p.exists() else None
        out.append({"name": e["name"], "expected": e["SHA256"].upper(), "actual": actual,
                    "match": actual == e["SHA256"].upper()})
    return out


import re as _re

# Extra credential shapes added in the competition edition. The inherited list is used first and
# left unchanged. Pattern matching cannot find every secret; it catches common known formats.
EXTRA_SECRETS = [
    _re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)"),
    _re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    _re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"),
    _re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    _re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"),  # JWT
    _re.compile(r"\b(?:bearer)\s+[A-Za-z0-9._~+/=-]{16,}", _re.I),
    _re.compile(r"\b(?:secret|passwd|pwd|client[_ -]?secret|access[_ -]?key|auth)\s*[:=]\s*\S+", _re.I),
]
REDACTED = "[REDACTED]"


def redact_text(text: str) -> str:
    """Full-length redaction: inherited secret patterns, then the extra shapes. No truncation."""
    for expression in living_stack.SECRETS:
        text = expression.sub(REDACTED, text)
    for expression in EXTRA_SECRETS:
        text = expression.sub(REDACTED, text)
    return text


def redact_obj(value, _depth: int = 0):
    """Redact every string inside nested dicts and lists (keys too). Idempotent."""
    if _depth > 20:
        raise ValueError("data is nested too deeply")
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        return {redact_text(str(k)): redact_obj(v, _depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact_obj(v, _depth + 1) for v in value]
    return value


def owner_task_intent(text: str) -> tuple[bool, str, str]:
    return kw_owner_intent_corrections.owner_task_intent(text)
