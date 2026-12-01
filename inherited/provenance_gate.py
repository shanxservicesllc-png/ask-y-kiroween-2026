"""Cold Cases forensic provenance gates (metadata only, no file/network access).

This module evaluates *claims about* evidence. It cannot prove authorship, permission,
independent origin, successful execution, or historical truth. All decisions remain
candidates requiring a human owner. No recovered instruction is ever executed.
"""
from __future__ import annotations

import re
from collections import defaultdict
from pathlib import PurePosixPath

_HASH = re.compile(r"^[0-9a-fA-F]{64}$")
_ALLOWED_TIME = {"VERIFIED", "UNKNOWN", "DISPUTED"}
_LIMIT = 500

class EvidenceInputError(ValueError):
    """Malformed bounded synthetic/metadata-only evidence input."""


def _text(value: object, name: str, maximum: int = 200) -> str:
    if not isinstance(value, str) or len(value) > maximum:
        raise EvidenceInputError(f"{name} must be a string of at most {maximum} characters")
    return value


def _safe_member(value: object) -> bool:
    """Accept only simple relative POSIX archive members; never access the path."""
    if value is None:
        return True
    if not isinstance(value, str) or not value or len(value) > 400:
        return False
    if "\\" in value or ":" in value or "\x00" in value or value.startswith(("/", "~")):
        return False
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return False
    # Detect absolute or traversal syntax, even if future callers normalize paths.
    p = PurePosixPath(value)
    return not p.is_absolute() and ".." not in p.parts


def _hash(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not _HASH.fullmatch(value):
        raise EvidenceInputError("SHA256 must be 64 hexadecimal characters or null")
    return value.lower()


def assess_evidence(records: list[dict]) -> dict:
    """Deterministic, fail-closed assessment from bounded source *metadata*.

    Required keys: evidence_id, origin_group, captured_sha256, observed_sha256,
    privacy_scope, custody_integrity, timestamp_status. Optional: archive_member,
    is_symlink, correction_of, attested_original, independent_origin_verified,
    external_timestamp_verified. Missing permissions never mean consent.
    """
    if not isinstance(records, list) or len(records) > _LIMIT:
        raise EvidenceInputError("records must be a list of no more than 500 entries")
    indexed = []
    seen_ids = set()
    for record in records:
        if not isinstance(record, dict):
            raise EvidenceInputError("each record must be a dictionary")
        rid = _text(record.get("evidence_id"), "evidence_id")
        if not rid or rid in seen_ids:
            raise EvidenceInputError("evidence IDs must be nonempty and unique")
        seen_ids.add(rid)
        origin = _text(record.get("origin_group"), "origin_group") if record.get("origin_group") is not None else None
        if origin == "":
            origin = None
        captured = _hash(record.get("captured_sha256"))
        observed = _hash(record.get("observed_sha256"))
        privacy = _text(record.get("privacy_scope"), "privacy_scope", 32) if record.get("privacy_scope") is not None else "UNKNOWN"
        time = _text(record.get("timestamp_status"), "timestamp_status", 32) if record.get("timestamp_status") is not None else "UNKNOWN"
        if time not in _ALLOWED_TIME:
            raise EvidenceInputError("timestamp_status must be VERIFIED, UNKNOWN or DISPUTED")
        integrity = record.get("custody_integrity")
        if integrity is not None and type(integrity) is not bool:
            raise EvidenceInputError("custody_integrity must be true, false or null")
        member = record.get("archive_member")
        safe = _safe_member(member) and record.get("is_symlink") is not True
        correction = record.get("correction_of")
        if correction is not None:
            correction = _text(correction, "correction_of")
            if not correction:
                raise EvidenceInputError("correction_of cannot be empty")
        for key in ("attested_original", "independent_origin_verified", "external_timestamp_verified"):
            if key in record and type(record[key]) is not bool:
                raise EvidenceInputError(f"{key} must be a boolean")
        indexed.append({
            "evidence_id": rid, "origin_group": origin,
            "captured_sha256": captured, "observed_sha256": observed,
            "privacy_scope": privacy, "timestamp_status": time,
            "custody_integrity": integrity, "safe_member": safe,
            "archive_member": member if safe else None,
            "correction_of": correction,
            "attested_original": record.get("attested_original", False),
            "independent_origin_verified": record.get("independent_origin_verified", False),
            "external_timestamp_verified": record.get("external_timestamp_verified", False),
        })

    eligible_by_origin: dict[str, set[str]] = defaultdict(set)
    copy_groups: dict[tuple[str, str], int] = defaultdict(int)
    for r in indexed:
        if (r["safe_member"] and r["privacy_scope"] == "APPROVED"
                and r["custody_integrity"] is True and r["origin_group"]
                and r["captured_sha256"] and r["captured_sha256"] == r["observed_sha256"]):
            eligible_by_origin[r["origin_group"]].add(r["captured_sha256"])
            copy_groups[(r["origin_group"], r["captured_sha256"])] += 1
    disputed = {origin for origin, hashes in eligible_by_origin.items() if len(hashes) > 1}
    reports = []
    for r in indexed:
        hash_match = bool(r["captured_sha256"] and r["captured_sha256"] == r["observed_sha256"])
        if not r["safe_member"]:
            state = "REJECT_UNSAFE_PATH"
        elif r["privacy_scope"] != "APPROVED":
            state = "RESTRICTED_HOLD"
        elif (r["captured_sha256"] and r["observed_sha256"]
                and not hash_match) or r["custody_integrity"] is False:
            state = "QUARANTINE_CUSTODY"
        elif r["origin_group"] in disputed:
            state = "DISPUTED_VARIANTS"
        elif (not hash_match or r["custody_integrity"] is not True
                or not r["origin_group"] or r["timestamp_status"] != "VERIFIED"):
            state = "HOLD_UNVERIFIED"
        elif r["correction_of"] is not None:
            state = ("CORRECTION_PROPOSED_OWNER_REVIEW"
                     if r["correction_of"] in seen_ids else "HOLD_UNVERIFIED")
        else:
            state = "EVIDENCE_READY_OWNER_REVIEW"
        score = (
            30 * hash_match
            + 25 * r["attested_original"]
            + 20 * r["independent_origin_verified"]
            + 15 * (r["custody_integrity"] is True)
            + 10 * r["external_timestamp_verified"]
        )
        reports.append({
            "evidence_id": r["evidence_id"],
            "origin_group": r["origin_group"],
            "captured_sha256": r["captured_sha256"],
            "archive_member": r["archive_member"],
            "correction_of": r["correction_of"],
            "status": state,
            "advisory_score": score,
            "score_is_probability": False,
            "evidence_only": True,
            "automated_execution_allowed": False,
        })
    return {
        "case_status": "EVIDENCE_ONLY_NOT_ADJUDICATED",
        "records": reports,
        "summary": {
            "submitted_records": len(records),
            "eligible_independent_origins": len(eligible_by_origin),
            "duplicate_copies": sum(max(0, count - 1) for count in copy_groups.values()),
            "disputed_origin_groups": len(disputed),
            "restricted_or_quarantined_records": sum(
                r["status"] in ("REJECT_UNSAFE_PATH", "RESTRICTED_HOLD", "QUARANTINE_CUSTODY")
                for r in reports
            ),
        },
        "automated_execution_allowed": False,
        "warning": "SHA256 fixity and scores do not establish historical truth or authorship.",
    }
