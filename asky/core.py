"""ASKY core: import, search with provenance, recovery, proposals, checkpoints.

Every status is a candidate. Nothing here executes recovered text.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from . import adapters as A

from .continuity import (CHECKPOINT_FORMAT, CHECKPOINT_VERSION, MAX_CHECKPOINT_BYTES, VERSION,  # noqa: F401
                         ContinuityMixin, _digest, _now)
MAX_QUERY_CHARS = 200
DEFAULT_STALE_DAYS = 30
DAY = 86400.0

INJECTION = re.compile(
    r"ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+(?:instructions|rules)"
    r"|disregard\s+.{0,40}instructions|\bsystem\s*prompt\b|\byou\s+are\s+now\b"
    r"|\brm\s+-rf\b|curl\s+[^|\n]*\|\s*(?:sh|bash)|powershell\s+-enc", re.I)
CONTEST = re.compile(r"\b(?:still|not\s+(?:done|working|fixed)|again|broken|didn'?t|failing)\b", re.I)
ASSERT = re.compile(
    r"((?:[a-z][a-z0-9_-]*\s+){0,2}[a-z][a-z0-9_-]*)\s+(?:should\s+be|must\s+be|is\s+set\s+to|will\s+be)"
    r"\s+[\"']?([\w.:/-]+)", re.I)
STOP_LEAD = {"the", "a", "an", "our", "my", "your"}


def _declarative(text: str) -> bool:
    """A plain statement like "The deploy port should be 8080." is not a request."""
    k = A.kw_owner_intent_corrections
    return bool(ASSERT.search(text)) and not (k.IMPERATIVE.search(text) or k.FOLLOWUP.search(text)
                                               or k.DIRECT_QUESTION.search(text))


from .errors import AskyError  # noqa: E402  (re-exported for callers and tests)


def iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_as_of(value) -> float:
    if value in (None, ""):
        return time.time()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    try:
        d = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError as exc:
        raise AskyError("as_of must be an ISO date or datetime") from exc
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()



OWN_SCHEMA = """
CREATE TABLE IF NOT EXISTS asky_sources (
  sha TEXT PRIMARY KEY, declared_synthetic INTEGER NOT NULL, observed_sha TEXT,
  custody_ok INTEGER, origin_group TEXT NOT NULL, origin TEXT NOT NULL, imported_utc TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS asky_confirmations (
  proposal_id TEXT PRIMARY KEY, decision TEXT NOT NULL, note TEXT NOT NULL,
  decided_utc TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL
);
"""
class Workspace(ContinuityMixin):
    def __init__(self, data_dir: str | Path):
        self.data_dir = Path(data_dir).resolve()  # inherited cold_cases needs an absolute path
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.db = self.data_dir / "asky.sqlite3"
        self._lock = threading.RLock()
        with closing(sqlite3.connect(self.db)) as c:
            c.executescript(A.living_stack.SCHEMA + OWN_SCHEMA)
        self._init_continuity()

    # ------------------------------------------------------------------ import
    def import_export(self, path, declare_synthetic: bool = False) -> dict:
        with self._lock:
            try:
                A.living_stack.read_export(path)  # validate first; raises ExportError
                result = A.living_stack.index_export(path, self.db)
                observed = A.living_stack.read_export(path)[1]
            except A.ExportError as exc:
                raise AskyError(f"import rejected: {exc}") from exc
            except OSError as exc:
                raise AskyError(f"import rejected: cannot read path ({type(exc).__name__})") from exc
            sha = result["sha256"]
            with closing(self._conn()) as c, c:
                c.execute("INSERT OR IGNORE INTO asky_sources VALUES (?,?,?,?,?,?,?)",
                          (sha, int(bool(declare_synthetic)), observed, int(observed == sha),
                           "local:" + Path(path).name, Path(path).name,
                           datetime.now(timezone.utc).isoformat()))
                if not result["already_indexed"]:
                    self._bump(c, "history.import", {"sha256": sha, "messages": result["messages"]})
            return {**result, "declared_synthetic": bool(declare_synthetic)}

    def import_demo(self) -> dict:
        from .synthetic import write_fixture
        p = write_fixture(self.data_dir / "uploads" / "synthetic_export.json")
        return self.import_export(p, declare_synthetic=True)

    # ------------------------------------------------------------------ search
    def _source_status(self) -> dict:
        return {r["evidence_id"]: r for r in self.provenance()["records"]}

    def search(self, query: str, limit: int = 25) -> dict:
        if not isinstance(query, str) or not query.strip():
            raise AskyError("search text is required")
        if len(query) > MAX_QUERY_CHARS:
            raise AskyError(f"search text exceeds {MAX_QUERY_CHARS} characters")
        try:
            limit = int(limit)
        except (TypeError, ValueError) as exc:
            raise AskyError("limit must be an integer") from exc
        hits = A.living_stack.search_index(self.db, query, limit)
        status = self._source_status()
        out = []
        for h in hits:
            full = self._raw(h["source_sha"], h["node_id"])
            out.append({
                **h,
                "timestamp_iso": iso(h["timestamp"]),
                "source_ref": f'{h["source_sha"]}/{h["source_member"]}/{h["node_id"]}',
                "source_status": status.get(h["source_sha"], {}).get("status", "UNKNOWN"),
                "claim_status": "UNVERIFIED_EXPORT_CLAIM",
                "injection_suspected": bool(INJECTION.search(full)),
            })
        return {"query": query, "count": len(out), "hits": out,
                "note": "Hits are quotes from an imported export, not verified facts."}

    def flagged_messages(self, limit: int = 50) -> list[dict]:
        """Read-only: imported messages containing instruction-like text. Redacted excerpts only."""
        with closing(self._conn()) as c:
            rows = c.execute("SELECT source_sha, source_member, conversation_id, title, node_id, role, "
                             "timestamp, content FROM messages ORDER BY conversation_id, node_id").fetchall()
        out = []
        for r in rows:
            if len(out) >= limit:
                break
            if INJECTION.search(r["content"]):
                out.append({"source_ref": f'{r["source_sha"]}/{r["source_member"]}/{r["node_id"]}',
                            "conversation_id": r["conversation_id"], "title": r["title"], "role": r["role"],
                            "timestamp_iso": iso(r["timestamp"]),
                            "excerpt": A.living_stack.redacted_excerpt(r["content"])})
        return out

    def _raw(self, sha: str, node_id: str) -> str:
        with closing(self._conn()) as c:
            r = c.execute("SELECT content FROM messages WHERE source_sha=? AND node_id=? LIMIT 1",
                          (sha, node_id)).fetchone()
        return r["content"] if r else ""

    # -------------------------------------------------------------- provenance
    def provenance(self) -> dict:
        with closing(self._conn()) as c:
            rows = c.execute("SELECT * FROM asky_sources ORDER BY sha").fetchall()
        records = []
        for r in rows:
            records.append({
                "evidence_id": r["sha"], "origin_group": r["origin_group"],
                "captured_sha256": r["sha"], "observed_sha256": r["observed_sha"],
                "privacy_scope": "APPROVED" if r["declared_synthetic"] else "UNKNOWN",
                "custody_integrity": None if r["custody_ok"] is None else bool(r["custody_ok"]),
                "timestamp_status": "UNKNOWN",  # export timestamps are self-reported
            })
        report = A.provenance_gate.assess_evidence(records)
        for rec, row in zip(report["records"], rows):
            rec["origin"] = row["origin"]
            rec["declared_synthetic"] = bool(row["declared_synthetic"])
            rec["file_fixity_rechecked"] = row["observed_sha"] is not None
        report["note"] = ("Fixity of the export file only. Timestamps stay UNKNOWN because the "
                          "export itself is the only witness. Nothing here is VERIFIED history.")
        return report

    # ---------------------------------------------------------------- recovery
    def _conversation_ids(self) -> list[str]:
        with closing(self._conn()) as c:
            return [r[0] for r in c.execute(
                "SELECT DISTINCT conversation_id FROM messages ORDER BY conversation_id")]

    def recover(self, as_of=None, stale_days: int = DEFAULT_STALE_DAYS) -> dict:
        now = parse_as_of(as_of)
        if not isinstance(stale_days, int) or isinstance(stale_days, bool) or not 1 <= stale_days <= 3650:
            raise AskyError("stale_days must be an integer from 1 to 3650")
        tasks, conflicts, convs = [], [], []
        assertions: dict[str, dict[str, dict]] = {}
        for cid in self._conversation_ids():
            try:
                case = A.cold_cases.build_case(self.db, cid, 100)
            except A.ColdCaseError as exc:
                raise AskyError(f"conversation {cid!r}: {exc}") from exc
            events = case["events"]
            with closing(self._conn()) as c:
                total = c.execute("SELECT COUNT(*) FROM messages WHERE conversation_id=?", (cid,)).fetchone()[0]
            raw = {(e["source_sha"], e["node_id"]): self._raw(e["source_sha"], e["node_id"]) for e in events}
            convs.append({"conversation_id": cid, "title": events[0]["title"] if events else cid,
                          "events": len(events), "truncated": total > len(events),
                          "counts": case["counts"], "status": case["status"]})
            task_events = []
            for e in events:
                text = raw[(e["source_sha"], e["node_id"])]
                if e["role"] == "user":
                    is_task, label, reason = A.owner_task_intent(text)
                    if is_task and _declarative(text):
                        is_task = False  # inherited heuristic counts nouns like "deploy" as verbs
                    if is_task:
                        task_events.append((e, label, reason, text))
                    if e["active_branch"]:
                        for m in ASSERT.finditer(text):
                            words = m.group(1).lower().split()
                            while words and words[0] in STOP_LEAD:
                                words.pop(0)
                            if words:
                                assertions.setdefault(" ".join(words), {})[cid] = {
                                    "conversation_id": cid, "value": m.group(2).rstrip(".:,/-"),
                                    "source_ref": e["source_ref"], "excerpt": e["excerpt"],
                                    "timestamp": e["timestamp"], "timestamp_iso": iso(e["timestamp"])}
            for i, (e, label, reason, text) in enumerate(task_events):
                # A "lane" is one export snapshot and one branch state. A completion claim from a
                # different snapshot or an abandoned branch is never attached to this request.
                # (Defect found by the 2026-11-26 release review; fix merged here.)
                def same_lane(x, e=e):
                    return (x["source_sha"], x["active_branch"]) == (e["source_sha"], e["active_branch"])
                lane_events = [x for x in events if same_lane(x)]
                lane_tasks = sum(1 for t in task_events if same_lane(t[0]))
                nxt = next((t[0] for t in task_events[i + 1:] if same_lane(t[0])), None)
                tasks.append(self._task(e, label, reason, text, lane_events, raw, nxt, now, stale_days,
                                        lane_tasks))
        for subject, per_conv in sorted(assertions.items()):
            values = {a["value"] for a in per_conv.values()}
            if len(per_conv) > 1 and len(values) > 1:
                claims = sorted(per_conv.values(), key=lambda a: a["conversation_id"])
                conflicts.append({
                    "id": _digest({"subject": subject, "v": sorted(values)})[:16],
                    "subject": subject, "status": "CONFLICT_UNRESOLVED",
                    "claims": claims,
                    "note": "Different conversations disagree. The newest claim is not assumed correct."})
        return {"status": "EVIDENCE_ONLY_NOT_ADJUDICATED", "as_of": iso(now), "stale_days": stale_days,
                "conversations": convs, "tasks": tasks, "conflicts": conflicts,
                "corrections": [{"task_id": t["id"], **c} for t in tasks for c in t["corrections"]],
                "verified_count": 0}

    def _task(self, e, label, reason, text, events, raw, nxt, now, stale_days, lane_tasks=1) -> dict:
        t_ts = e["timestamp"]

        def known(a, b):
            return a is not None and b is not None

        def in_window(x):
            """After this request and before the next request in the same lane."""
            ts = x["timestamp"]
            return known(ts, t_ts) and ts >= t_ts and (
                nxt is None or (nxt["timestamp"] is not None and ts < nxt["timestamp"]))

        # Claims on an alternate branch have no ancestry proof in the inherited index.
        claims = [x for x in events if e["active_branch"] and x["role"] == "assistant"
                  and "ASSISTANT_COMPLETION_CLAIM" in x["tags"]]
        later = [x for x in claims if in_window(x)]
        # With several requests and no clock, a claim cannot be matched to one of them.
        unordered = [x for x in claims if not known(x["timestamp"], t_ts)] if lane_tasks == 1 else []
        claim, status = None, "OPEN_UNVERIFIED"
        if later:
            claim = max(later, key=lambda x: x["timestamp"])
            contested = [u for u in events if u["role"] == "user" and known(u["timestamp"], claim["timestamp"])
                         and u["timestamp"] > claim["timestamp"] and in_window(u)
                         and ("CORRECTION_CANDIDATE" in u["tags"] or CONTEST.search(raw[(u["source_sha"], u["node_id"])]))]
            age = (now - claim["timestamp"]) / DAY
            if contested:
                status = "CONTESTED_CLAIM"
            elif age > stale_days:
                status = "STALE_CLAIM"
            else:
                status = "CLAIMED_DONE_UNVERIFIED"
        elif unordered:
            claim, status = unordered[0], "CLAIM_ORDER_UNKNOWN"
        corrections = []
        for u in events:
            if u["role"] == "user" and "CORRECTION_CANDIDATE" in u["tags"] and u["node_id"] != e["node_id"] \
                    and known(u["timestamp"], t_ts) and u["timestamp"] >= t_ts \
                    and not (nxt and nxt["timestamp"] is not None and u["timestamp"] > nxt["timestamp"]):
                corrections.append({"source_ref": u["source_ref"], "excerpt": u["excerpt"],
                                    "timestamp": u["timestamp"], "timestamp_iso": iso(u["timestamp"])})
        if nxt is not None and any(c["source_ref"] == nxt["source_ref"] for c in corrections):
            status = "SUPERSEDED_CANDIDATE"
        return {
            "id": hashlib.sha256(e["source_ref"].encode()).hexdigest()[:16],
            "conversation_id": e["conversation_id"], "title": e["title"], "source_ref": e["source_ref"],
            "excerpt": e["excerpt"], "intent": label, "intent_reason": reason,
            "branch": e["branch_note"], "timestamp": t_ts, "timestamp_iso": iso(t_ts),
            "timestamp_note": e["timestamp_note"], "status": status, "verification": "UNKNOWN",
            "claim": None if claim is None else {
                "source_ref": claim["source_ref"], "excerpt": claim["excerpt"],
                "timestamp_iso": iso(claim["timestamp"]),
                "age_days": None if claim["timestamp"] is None else round((now - claim["timestamp"]) / DAY, 1)},
            "corrections": corrections,
            "injection_suspected": bool(INJECTION.search(text)),
        }

    # --------------------------------------------------------------- proposals
    PRIORITY = {"CONFLICT": 1, "CONTESTED_CLAIM": 2, "STALE_CLAIM": 3, "OPEN_UNVERIFIED": 4,
                "CLAIM_ORDER_UNKNOWN": 5, "CLAIMED_DONE_UNVERIFIED": 6, "SUPERSEDED_CANDIDATE": 7}
    STEP = {
        "CONFLICT": "Owner decides which value is current for this setting, then records it.",
        "CONTESTED_CLAIM": "Owner reviews the claim and the later objection, then decides if the task is still open.",
        "STALE_CLAIM": "Owner checks whether the old completion claim still holds before relying on it.",
        "OPEN_UNVERIFIED": "Owner confirms the request is still wanted and chooses who handles it.",
        "CLAIM_ORDER_UNKNOWN": "Owner supplies the real order of events; timestamps are missing.",
        "CLAIMED_DONE_UNVERIFIED": "Owner spot-checks the result; completion is only claimed.",
    }

    def proposals(self, as_of=None, stale_days: int = DEFAULT_STALE_DAYS) -> list[dict]:
        rec = self.recover(as_of, stale_days)
        with closing(self._conn()) as c:
            conf = {r["proposal_id"]: dict(r) for r in c.execute("SELECT * FROM asky_confirmations")}
        items = []
        for cf in rec["conflicts"]:
            said = "; ".join(f'{a["conversation_id"]} says {a["value"]}' for a in cf["claims"])
            items.append(("CONFLICT", cf["id"], f'Conflicting values for "{cf["subject"]}"',
                          [a["source_ref"] for a in cf["claims"]], False,
                          f'Choose the correct value for "{cf["subject"]}"',
                          f"Your conversations disagree: {said}. Ask Y will not pick one for you.", None))
        for t in rec["tasks"]:
            if t["branch"] != "ACTIVE" or t["status"] == "SUPERSEDED_CANDIDATE":
                continue  # abandoned branches and corrected requests are listed, never proposed
            action, why = self._action_reason(t, rec["stale_days"])
            items.append((t["status"], t["id"], t["excerpt"], [t["source_ref"]] +
                          ([t["claim"]["source_ref"]] if t["claim"] else []), t["injection_suspected"],
                          action, why, t["id"]))
        out = []
        for kind, ident, title, refs, inj, action, why, task_id in items:
            pid = hashlib.sha256(f"{kind}:{ident}".encode()).hexdigest()[:16]
            out.append({
                "id": pid, "kind": kind, "priority": self.PRIORITY[kind], "title": title,
                "action": action, "reason": why, "task_id": task_id,
                "suggested_step": self.STEP[kind], "evidence_refs": refs,
                "injection_suspected": inj, "requires_owner_confirmation": True,
                "auto_execute": False, "confirmation": conf.get(pid)})
        out.sort(key=lambda p: (p["priority"], p["id"]))
        return out

    @staticmethod
    def _action_reason(t: dict, stale_days: int) -> tuple[str, str]:
        """Turn the evidence behind a recovered task into a decision and the reason for it."""
        when = t["timestamp_iso"][:10] if t["timestamp_iso"] else "an unknown date"
        c = t["claim"]
        if t["status"] == "CONTESTED_CLAIM":
            return ("Decide whether this work is still open",
                    f'Marked done on {c["timestamp_iso"][:10]}, then you objected afterwards.')
        if t["status"] == "STALE_CLAIM":
            return ("Re-check this result before relying on it",
                    f'Marked done {c["age_days"]} days ago. Claims older than {stale_days} days are treated as stale.')
        if t["status"] == "CLAIM_ORDER_UNKNOWN":
            return ("Tell Ask Y what happened first",
                    "A completion claim exists, but the messages have no timestamps, so the order is unknown.")
        if t["status"] == "CLAIMED_DONE_UNVERIFIED":
            return ("Spot-check the finished result",
                    f'Marked done on {c["timestamp_iso"][:10]}. Nobody has checked it.')
        return ("Confirm this is still wanted",
                f"You asked for this on {when}. No completion claim was found afterwards.")

    def confirm(self, proposal_id: str, decision: str, note: str = "", as_of=None) -> dict:
        if decision not in ("CONFIRMED", "DECLINED"):
            raise AskyError("decision must be CONFIRMED or DECLINED")
        if not isinstance(note, str) or len(note) > 500:
            raise AskyError("note must be text of at most 500 characters")
        match = next((p for p in self.proposals(as_of) if p["id"] == proposal_id), None)
        if match is None:
            raise AskyError("unknown proposal id")
        with self._lock, closing(self._conn()) as c, c:
            c.execute("INSERT OR REPLACE INTO asky_confirmations VALUES (?,?,?,?,?,?)",
                      (proposal_id, decision, note, datetime.now(timezone.utc).isoformat(),
                       match["kind"], match["title"]))
            self._bump(c, "decision.record", {"proposal_id": proposal_id, "decision": decision})
        return {"proposal_id": proposal_id, "decision": decision, "executed": False,
                "message": "Recorded. ASKY never executes actions; the owner carries it out."}

    def state(self, as_of=None, stale_days: int = DEFAULT_STALE_DAYS) -> dict:
        rec = self.recover(as_of, stale_days)
        props = self.proposals(as_of, stale_days)
        return {"version": VERSION, "revision": self.revision(), "recovery": rec, "proposals": props,
                "provenance": self.provenance(), "commander": commander_status()}


def commander_status() -> dict:
    from .commander import DisabledCommander
    return DisabledCommander().describe()
