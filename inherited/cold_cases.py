"""The Living Stack – Cold Cases (Stage 1).

Read-only, evidence-linked candidate timeline reconstruction from one already-indexed
ChatGPT conversation stored in a local SQLite database.

Public entry point
------------------
  build_case(db_path, conversation_id, limit=100) -> dict

All evidence is EVIDENCE_ONLY_NOT_ADJUDICATED.  No historical claim is VERIFIED.
No data is written; the database is opened with a read-only URI.
"""
from __future__ import annotations

import json
import pathlib
import sqlite3
from contextlib import closing
from typing import Any

# Reuse the redaction helper from the main indexer (pure stdlib, no side-effects).
from living_stack import redacted_excerpt

# ── constants ────────────────────────────────────────────────────────────────

CASE_STATUS = "EVIDENCE_ONLY_NOT_ADJUDICATED"
MAX_CONVERSATION_ID_CHARS = 200
MIN_LIMIT = 1
MAX_LIMIT = 100

# Human-readable labels placed on each event (never VERIFIED).
_ROLE_LABEL: dict[str, str] = {
    "user": "OWNER_DIRECTIVE_CANDIDATE",
    "assistant": "ASSISTANT_CLAIM",
    "system": "SYSTEM_MESSAGE",
    "tool": "TOOL_OUTPUT",
}
_UNKNOWN_ROLE_LABEL = "UNKNOWN_ROLE"

# Tags that mark a message as an owner correction candidate.
_CORRECTION_TAG = "CORRECTION_CANDIDATE"
# Tags that mark a message as an assistant completion claim.
_COMPLETION_TAG = "ASSISTANT_COMPLETION_CLAIM"


# ── input validation ─────────────────────────────────────────────────────────

class ColdCaseError(ValueError):
    """Input validation or structural error from cold_cases."""


def _validate_inputs(
    db_path: str | pathlib.Path,
    conversation_id: str,
    limit: int,
) -> tuple[pathlib.Path, str, int]:
    """Raise ColdCaseError for any invalid input; return normalised values."""
    if not isinstance(conversation_id, str) or not conversation_id.strip():
        raise ColdCaseError("conversation_id must be a non-empty string")
    if len(conversation_id) > MAX_CONVERSATION_ID_CHARS:
        raise ColdCaseError(
            f"conversation_id exceeds {MAX_CONVERSATION_ID_CHARS} characters"
        )
    if not isinstance(limit, int) or isinstance(limit, bool):
        raise ColdCaseError("limit must be an integer")
    if limit < MIN_LIMIT or limit > MAX_LIMIT:
        raise ColdCaseError(f"limit must be between {MIN_LIMIT} and {MAX_LIMIT}")
    path = pathlib.Path(db_path)
    if not path.exists():
        raise ColdCaseError(f"database not found: {path}")
    if not path.is_file():
        raise ColdCaseError(f"db_path must be a regular file, got: {path}")
    return path, conversation_id.strip(), limit


# ── database query (strictly read-only URI) ──────────────────────────────────

_QUERY = """
SELECT
    source_sha,
    source_member,
    conversation_id,
    title,
    node_id,
    message_id,
    role,
    timestamp,
    active_branch,
    tags,
    content
FROM messages
WHERE conversation_id = ?
ORDER BY
    CASE WHEN timestamp IS NULL THEN 1 ELSE 0 END,
    timestamp,
    node_id,
    message_id
LIMIT ?
"""


def _fetch_rows(db_path: pathlib.Path, conversation_id: str, limit: int) -> list[Any]:
    """Return raw sqlite3.Row objects; database opened read-only."""
    uri = db_path.as_uri() + "?mode=ro"
    try:
        # isolation_level=None → autocommit; uri=True required for ?mode=ro.
        with closing(sqlite3.connect(uri, uri=True)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute(_QUERY, (conversation_id, limit)).fetchall()
    except sqlite3.OperationalError as exc:
        # Surface path/permission problems as ColdCaseError.
        raise ColdCaseError(f"Cannot open or query database: {exc}") from exc
    return rows


# ── event construction ───────────────────────────────────────────────────────

def _source_ref(source_sha: str, source_member: str, node_id: str) -> str:
    """Build a stable, non-fabricated provenance reference string."""
    return f"{source_sha}/{source_member}/{node_id}"


def _event_label(role: str, tags: list[str]) -> str:
    """Return the most specific label for this event without claiming VERIFIED."""
    if _CORRECTION_TAG in tags:
        return "OWNER_CORRECTION_CANDIDATE"
    if _COMPLETION_TAG in tags:
        return "ASSISTANT_COMPLETION_CLAIM"
    return _ROLE_LABEL.get(role, _UNKNOWN_ROLE_LABEL)


def _branch_note(active_branch: int) -> str:
    return "ACTIVE" if active_branch else "ALTERNATE_BRANCH"


def _timestamp_note(timestamp: float | None) -> str:
    return "UNKNOWN_TIME" if timestamp is None else "KNOWN_TIME"


def _build_event(row: Any) -> dict:
    """Convert one sqlite3.Row into a Cold Cases evidence event dict.

    Raw content is NEVER included in the output; only a redacted excerpt is returned.
    """
    tags: list[str] = json.loads(row["tags"])
    return {
        "source_sha": row["source_sha"],
        "source_member": row["source_member"],
        "conversation_id": row["conversation_id"],
        "node_id": row["node_id"],
        "message_id": row["message_id"],
        "role": row["role"],
        "title": row["title"],
        "timestamp": row["timestamp"],
        "timestamp_note": _timestamp_note(row["timestamp"]),
        "active_branch": bool(row["active_branch"]),
        "branch_note": _branch_note(row["active_branch"]),
        "tags": tags,
        "label": _event_label(row["role"], tags),
        "excerpt": redacted_excerpt(row["content"]),
        "source_ref": _source_ref(row["source_sha"], row["source_member"], row["node_id"]),
    }


# ── counts ────────────────────────────────────────────────────────────────────

def _build_counts(events: list[dict]) -> dict:
    return {
        "total_events": len(events),
        "correction_candidates": sum(
            1 for e in events if _CORRECTION_TAG in e["tags"]
        ),
        "directive_candidates": sum(
            1 for e in events
            if e["role"] == "user" and any(
                t not in (_CORRECTION_TAG, _COMPLETION_TAG) for t in e["tags"]
            )
        ),
        "assistant_completion_claims": sum(
            1 for e in events if _COMPLETION_TAG in e["tags"]
        ),
    }


# ── public entry point ────────────────────────────────────────────────────────

def build_case(
    db_path: "str | pathlib.Path",
    conversation_id: str,
    limit: int = 100,
) -> dict:
    """Reconstruct a read-only, evidence-linked candidate timeline.

    Parameters
    ----------
    db_path:
        Path to the local SQLite database previously populated by living_stack.
    conversation_id:
        Exact conversation_id to reconstruct.  Must be non-empty and ≤200 chars.
        The value is passed as a SQL parameter (no string interpolation).
    limit:
        Maximum number of events to return (1–100, default 100).

    Returns
    -------
    dict with keys:
        status            – always EVIDENCE_ONLY_NOT_ADJUDICATED
        conversation_id   – the queried id
        events            – chronological list of evidence event dicts
        counts            – summary of correction/directive/completion counts
    """
    path, cid, lim = _validate_inputs(db_path, conversation_id, limit)
    rows = _fetch_rows(path, cid, lim)
    events = [_build_event(r) for r in rows]
    return {
        "status": CASE_STATUS,
        "conversation_id": cid,
        "events": events,
        "counts": _build_counts(events),
    }
