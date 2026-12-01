"""Conversation, memory, preferences and checkpoints, with transactional revision tracking.

X13 R (RUN, RECOVER, RECONCILE, RESUME) applied to local state:
* Schema changes are versioned migrations (PRAGMA user_version). Each runs in one transaction,
  inspects the existing tables first, and an existing database is backed up before it changes.
* Every successful state change runs in one transaction that also advances a revision counter
  and writes a journal row. A failed or rolled-back operation leaves the revision unchanged.
* A request id is bound to a hash of its content. An identical retry returns the stored answer;
  different content under the same id is a conflict.
* A checkpoint is read from one consistent snapshot and names its workspace and revision.
* Restore = validate structure and privacy, plan (reconcile with the current state), apply in one
  transaction, then compare the actual stored content with the planned result.
* Deletions travel with checkpoints as deletion records holding a hash of the deleted content.
  A deleted item is never brought back silently. A deletion from another workspace removes a local
  item only if the local content is the same as what was deleted; otherwise it is reported.

This is a local record of the user's own session. It is not a task ledger or coordination
system and does not replace HemiSync, WQE or Infinity Sync.
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
import uuid
from contextlib import closing, contextmanager
from datetime import datetime, timezone

from . import adapters as A
from .errors import AskyError

VERSION = "0.3.0"
CHECKPOINT_FORMAT = "asky-checkpoint"
CHECKPOINT_VERSION = 1            # unchanged: older files still load
MAX_CHECKPOINT_BYTES = 20 * 1024 * 1024
ARCHIVE_CAPACITY_CHARS = 169_000  # X13²R established per-message archival capacity (tested)
MAX_MEMORY_CHARS = 2_000
MAX_META_BYTES = 400_000
MAX_ANSWER_BYTES = 400_000
PREFS = {"detail": ("brief", "standard", "detailed"), "speak_replies": ("on", "off")}
PREF_DEFAULTS = {"detail": "standard", "speak_replies": "off"}
CLIENT_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
ATTACHMENT_KINDS = {"image", "video", "audio", "pdf", "text", "archive"}
ATTACHMENT_STATUS = {"selected", "read", "preview", "importing", "imported", "failed"}
SCHEMA_VERSION = 3
BUSY_TIMEOUT_MS = 10_000


class Conflict(AskyError):
    """The request conflicts with something already stored (HTTP 409)."""


class Busy(AskyError):
    """The database is temporarily locked by another operation (HTTP 503, safe to retry)."""


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _digest(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=True).encode()).hexdigest()


def _str(v, name, maximum, required=False):
    if v is None and not required:
        return None
    if not isinstance(v, str) or (required and not v.strip()) or len(v) > maximum:
        raise AskyError(f"{name} must be text of at most {maximum:,} characters")
    return v


# ------------------------------------------------------------------ validation
def validate_meta(meta) -> dict:
    """Allow only known user-turn metadata with checked types and sizes. Strings are redacted."""
    if meta is None:
        return {}
    if not isinstance(meta, dict):
        raise AskyError("metadata must be an object")
    allowed = {"voice_original", "voice_suggested", "voice_changes", "attachments", "corrects_turn"}
    unknown = set(meta) - allowed
    if unknown:
        raise AskyError("unsupported metadata field: " + ", ".join(sorted(unknown)))
    out = {}
    for k in ("voice_original", "voice_suggested"):
        if meta.get(k) is not None:
            out[k] = _str(meta[k], k, ARCHIVE_CAPACITY_CHARS)
    if meta.get("voice_changes") is not None:
        ch = meta["voice_changes"]
        if not isinstance(ch, list) or len(ch) > 50 or not all(isinstance(x, str) and len(x) <= 200 for x in ch):
            raise AskyError("voice_changes must be a short list of text")
        out["voice_changes"] = list(ch)
    if meta.get("corrects_turn") is not None:
        out["corrects_turn"] = _str(meta["corrects_turn"], "corrects_turn", 64)
    if meta.get("attachments") is not None:
        att = meta["attachments"]
        if not isinstance(att, list) or len(att) > 8:
            raise AskyError("attachments must be a list of at most 8 file references")
        clean = []
        for a in att:
            if not isinstance(a, dict) or set(a) - {"name", "kind", "size", "status"}:
                raise AskyError("each attachment reference may only have name, kind, size and status")
            if a.get("kind") not in ATTACHMENT_KINDS or a.get("status", "selected") not in ATTACHMENT_STATUS:
                raise AskyError("attachment kind or status is not supported")
            size = a.get("size", 0)
            if not isinstance(size, int) or isinstance(size, bool) or size < 0:
                raise AskyError("attachment size must be a whole number")
            clean.append({"name": _str(a.get("name"), "attachment name", 160, True), "kind": a["kind"],
                          "size": size, "status": a.get("status", "selected")})
        out["attachments"] = clean
    out = A.redact_obj(out)
    if len(json.dumps(out)) > MAX_META_BYTES:
        raise AskyError("metadata is too large")
    return out


def validate_answer(ans) -> dict:
    if not isinstance(ans, dict):
        raise AskyError("stored answer must be an object")
    for k in ("title", "summary"):
        if not isinstance(ans.get(k, ""), str):
            raise AskyError("stored answer has an invalid " + k)
    if not isinstance(ans.get("items", []), list) or not isinstance(ans.get("actions", []), list):
        raise AskyError("stored answer has invalid lists")
    try:
        out = A.redact_obj(ans)
    except ValueError as exc:
        raise AskyError(str(exc)) from exc
    if len(json.dumps(out)) > MAX_ANSWER_BYTES:
        raise AskyError("stored answer is too large")
    return out


def request_hash(text, meta) -> str:
    """Identity of a request's content, computed before redaction so an identical retry matches."""
    return _digest({"text": text if isinstance(text, str) else "", "meta": meta or {}})


def content_hash(kind: str, row: dict) -> str:
    if kind == "chat":
        return _digest({"role": row["role"], "text": row["text"], "meta": row["meta"]})
    if kind == "memory":
        return _digest({"text": row["text"], "corrected_text": row.get("corrected_text")})
    raise ValueError(kind)


# ------------------------------------------------------------------ migrations
def _cols(c, table) -> set[str]:
    return {r[1] for r in c.execute(f"PRAGMA table_info({table})")}


def _m1(c):
    """Base continuity tables (created by v0.2 builds without a schema version)."""
    # Separate execute() calls: executescript() would commit and break the migration transaction.
    c.execute("""CREATE TABLE IF NOT EXISTS asky_chat (turn_id TEXT PRIMARY KEY, utc TEXT NOT NULL, role TEXT NOT NULL,
                 text TEXT NOT NULL, meta TEXT NOT NULL)""")
    c.execute("""CREATE TABLE IF NOT EXISTS asky_memory (memory_id TEXT PRIMARY KEY, text TEXT NOT NULL, origin TEXT NOT NULL,
                 created_utc TEXT NOT NULL, corrected_text TEXT, corrected_utc TEXT, status TEXT NOT NULL)""")
    c.execute("CREATE TABLE IF NOT EXISTS asky_prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_utc TEXT NOT NULL)")


def _m2(c):
    """Request identity and ordering on chat; revision counter and journal."""
    have = _cols(c, "asky_chat")
    if "client_id" not in have:
        c.execute("ALTER TABLE asky_chat ADD COLUMN client_id TEXT")
    if "seq" not in have:
        c.execute("ALTER TABLE asky_chat ADD COLUMN seq INTEGER NOT NULL DEFAULT 0")
        # Keep the existing order: by time, then by insertion order.
        for i, (rowid,) in enumerate(c.execute("SELECT rowid FROM asky_chat ORDER BY utc, rowid").fetchall(), 1):
            c.execute("UPDATE asky_chat SET seq=? WHERE rowid=?", (i, rowid))
    if "request_sha" not in have:
        c.execute("ALTER TABLE asky_chat ADD COLUMN request_sha TEXT")
    c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_client ON asky_chat(client_id, role) WHERE client_id IS NOT NULL")
    c.execute("CREATE TABLE IF NOT EXISTS asky_revision (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL)")
    c.execute("INSERT OR IGNORE INTO asky_revision VALUES (1, 0)")
    c.execute("CREATE TABLE IF NOT EXISTS asky_journal (rev INTEGER PRIMARY KEY, utc TEXT NOT NULL, op TEXT NOT NULL, detail TEXT NOT NULL)")


def _m3(c):
    """Workspace identity, content-addressed deletion records, checkpoint log with verification."""
    c.execute("CREATE TABLE IF NOT EXISTS asky_workspace (id INTEGER PRIMARY KEY CHECK (id = 1), workspace_id TEXT NOT NULL, created_utc TEXT NOT NULL)")
    c.execute("INSERT OR IGNORE INTO asky_workspace VALUES (1, ?, ?)", (uuid.uuid4().hex, _now()))
    if "asky_tombstones" in {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}:
        have = _cols(c, "asky_tombstones")
        for col in ("deleted_hash", "origin_workspace"):
            if col not in have:
                c.execute(f"ALTER TABLE asky_tombstones ADD COLUMN {col} TEXT")
    else:
        c.execute("""CREATE TABLE asky_tombstones (kind TEXT NOT NULL, item_id TEXT NOT NULL, utc TEXT NOT NULL,
                     rev INTEGER NOT NULL, deleted_hash TEXT, origin_workspace TEXT, PRIMARY KEY (kind, item_id))""")
    c.execute("""CREATE TABLE IF NOT EXISTS asky_checkpoint_log (digest TEXT PRIMARY KEY, revision INTEGER NOT NULL,
                 created_utc TEXT NOT NULL, counts TEXT NOT NULL, verified_utc TEXT)""")


MIGRATIONS = {1: _m1, 2: _m2, 3: _m3}


class ContinuityMixin:
    """Mixed into Workspace. Requires self.db, self._lock, self.data_dir."""

    # ---- connections ----
    def _conn(self):
        c = sqlite3.connect(self.db, timeout=BUSY_TIMEOUT_MS / 1000)
        c.row_factory = sqlite3.Row
        c.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
        return c

    @contextmanager
    def _tx(self, immediate: bool = True):
        """One write transaction on a connection that is always closed afterwards."""
        c = sqlite3.connect(self.db, timeout=BUSY_TIMEOUT_MS / 1000, isolation_level=None)
        c.row_factory = sqlite3.Row
        try:
            c.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
            c.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
            try:
                yield c
                c.execute("COMMIT")
            except BaseException:
                c.execute("ROLLBACK")
                raise
        except sqlite3.OperationalError as exc:
            if "locked" in str(exc) or "busy" in str(exc):
                raise Busy("Ask Y's database is busy with another operation. Nothing was lost; try again.") from exc
            raise
        finally:
            c.close()

    # ---- migrations ----
    def _init_continuity(self):
        with closing(self._conn()) as c:
            current = c.execute("PRAGMA user_version").fetchone()[0]
            tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            has_data = bool(tables & {"asky_chat", "asky_memory"}) or (
                "messages" in tables and c.execute("SELECT count(*) FROM messages").fetchone()[0] > 0)
        if current >= SCHEMA_VERSION:
            return
        self.migration_backup = None
        if has_data:  # RECOVER point before changing an existing database
            dest = self.db.with_name(f"{self.db.stem}.pre-schema-v{SCHEMA_VERSION}-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.sqlite3")
            if not dest.exists():
                with closing(sqlite3.connect(self.db)) as src, closing(sqlite3.connect(dest)) as dst:
                    src.backup(dst)
            self.migration_backup = dest
        with self._tx() as c:
            v = c.execute("PRAGMA user_version").fetchone()[0]   # re-read inside the lock
            for n in range(v + 1, SCHEMA_VERSION + 1):
                MIGRATIONS[n](c)
            c.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    def schema_version(self) -> int:
        with closing(self._conn()) as c:
            return c.execute("PRAGMA user_version").fetchone()[0]

    def workspace_id(self) -> str:
        with closing(self._conn()) as c:
            return c.execute("SELECT workspace_id FROM asky_workspace WHERE id=1").fetchone()[0]

    # ---- revision journal ----
    @staticmethod
    def _bump(c, op: str, detail: dict) -> int:
        """Advance the revision inside the caller's open transaction."""
        c.execute("UPDATE asky_revision SET rev = rev + 1 WHERE id = 1")
        rev = c.execute("SELECT rev FROM asky_revision WHERE id = 1").fetchone()[0]
        c.execute("INSERT INTO asky_journal VALUES (?,?,?,?)", (rev, _now(), op, json.dumps(A.redact_obj(detail))))
        return rev

    def revision(self) -> int:
        with closing(self._conn()) as c:
            return c.execute("SELECT rev FROM asky_revision WHERE id = 1").fetchone()[0]

    def journal(self, limit: int = 50) -> list[dict]:
        with closing(self._conn()) as c:
            rows = c.execute("SELECT * FROM asky_journal ORDER BY rev DESC LIMIT ?", (int(limit),)).fetchall()
        return [{**dict(r), "detail": json.loads(r["detail"])} for r in rows]

    # ---- conversation ----
    @staticmethod
    def _turn(r) -> dict:
        d = dict(r)
        d["meta"] = json.loads(d["meta"])
        return d

    def find_exchange(self, client_id: str, req_sha: str | None = None) -> dict | None:
        """Return the stored exchange for this id. Raise Conflict if the content differs."""
        with closing(self._conn()) as c:
            rows = c.execute("SELECT * FROM asky_chat WHERE client_id = ? ORDER BY seq", (client_id,)).fetchall()
        if not rows:
            return None
        turns = [self._turn(r) for r in rows]
        stored = next((t.get("request_sha") for t in turns if t["role"] == "user"), None)
        if req_sha is not None and stored != req_sha:
            raise Conflict("This message id was already used for a different message. Nothing was stored; "
                           "send it again as a new message.")
        return {"turns": turns, "answer": next((t["meta"].get("answer") for t in turns if t["role"] == "assistant"), None)}

    def record_exchange(self, client_id: str, text: str, meta: dict, answer: dict, req_sha: str) -> dict:
        """Store a user message and Ask Y's answer together, exactly once per client_id."""
        if not isinstance(client_id, str) or not CLIENT_ID.match(client_id):
            raise AskyError("client_id must be 8 to 64 letters, digits, '-' or '_'")
        _str(text, "message", ARCHIVE_CAPACITY_CHARS, True)
        meta = validate_meta(meta)
        answer = validate_answer(answer)
        try:
            with self._lock, self._tx() as c:
                if c.execute("SELECT 1 FROM asky_chat WHERE client_id=?", (client_id,)).fetchone():
                    raise _Exists()
                seq = c.execute("SELECT coalesce(max(seq), 0) FROM asky_chat").fetchone()[0]
                utc, turns = _now(), []
                for i, (role, body, m) in enumerate((("user", A.redact_text(text), meta),
                                                     ("assistant", answer.get("summary") or answer.get("title") or "-",
                                                      {"answer": answer}))):
                    tid = hashlib.sha256(f"{client_id}:{role}".encode()).hexdigest()[:16]
                    c.execute("INSERT INTO asky_chat (turn_id, utc, role, text, meta, client_id, seq, request_sha) "
                              "VALUES (?,?,?,?,?,?,?,?)",
                              (tid, utc, role, body, json.dumps(m), client_id, seq + i + 1,
                               req_sha if role == "user" else None))
                    turns.append({"turn_id": tid, "utc": utc, "role": role, "text": body, "meta": m,
                                  "client_id": client_id, "seq": seq + i + 1})
                rev = self._bump(c, "chat.add", {"client_id": client_id, "chars": len(text)})
        except (_Exists, sqlite3.IntegrityError):
            # Another request with this id won the race; return that one (or a conflict).
            return {**self.find_exchange(client_id, req_sha), "duplicate": True}
        return {"turns": turns, "answer": answer, "duplicate": False, "revision": rev}

    def chat(self, limit: int = 500) -> list[dict]:
        with closing(self._conn()) as c:
            rows = c.execute("SELECT * FROM asky_chat ORDER BY seq DESC LIMIT ?", (int(limit),)).fetchall()
        return [self._turn(r) for r in reversed(rows)]

    def _tombstone(self, c, kind, item_id, row, rev):
        c.execute("INSERT OR REPLACE INTO asky_tombstones (kind, item_id, utc, rev, deleted_hash, origin_workspace) "
                  "VALUES (?,?,?,?,?,?)", (kind, item_id, _now(), rev, content_hash(kind, row), self.workspace_id()))

    def clear_chat(self) -> dict:
        with self._lock, self._tx() as c:
            rows = [self._turn(r) for r in c.execute("SELECT * FROM asky_chat")]
            if not rows:
                return {"removed": 0, "revision": self.revision()}
            rev = self._bump(c, "chat.clear", {"removed": len(rows)})
            for t in rows:
                self._tombstone(c, "chat", t["turn_id"], t, rev)
            c.execute("DELETE FROM asky_chat")
        return {"removed": len(rows), "revision": rev}

    # ---- memory ----
    def memory(self) -> list[dict]:
        with closing(self._conn()) as c:
            return [dict(r) for r in c.execute("SELECT * FROM asky_memory ORDER BY created_utc, memory_id")]

    def _memory_text(self, text) -> str:
        text = _str(text, "memory text", MAX_MEMORY_CHARS, True)
        return A.redact_text(" ".join(text.split()))

    def remember(self, text: str, origin: str = "You told Ask Y") -> dict:
        text = self._memory_text(text)
        origin = _str(origin, "origin", 200, True)
        with self._lock:
            for m in self.memory():
                if (m["corrected_text"] or m["text"]).lower() == text.lower():
                    return {**m, "duplicate": True}
            mid = uuid.uuid4().hex[:16]
            with self._tx() as c:
                c.execute("INSERT INTO asky_memory VALUES (?,?,?,?,?,?,?)",
                          (mid, text, origin, _now(), None, None, "USER_STATED_UNVERIFIED"))
                self._bump(c, "memory.add", {"memory_id": mid})
        return {**next(m for m in self.memory() if m["memory_id"] == mid), "duplicate": False}

    def correct_memory(self, memory_id: str, text: str) -> dict:
        text = self._memory_text(text)
        with self._lock, self._tx() as c:
            n = c.execute("UPDATE asky_memory SET corrected_text=?, corrected_utc=?, status=? WHERE memory_id=?",
                          (text, _now(), "USER_CORRECTED_UNVERIFIED", memory_id)).rowcount
            if not n:
                raise AskyError("unknown memory id")
            self._bump(c, "memory.correct", {"memory_id": memory_id})
        return next(m for m in self.memory() if m["memory_id"] == memory_id)

    def forget(self, memory_id: str) -> dict:
        with self._lock, self._tx() as c:
            row = c.execute("SELECT * FROM asky_memory WHERE memory_id=?", (memory_id,)).fetchone()
            if not row:
                raise AskyError("unknown memory id")
            rev = self._bump(c, "memory.forget", {"memory_id": memory_id})
            self._tombstone(c, "memory", memory_id, dict(row), rev)
            c.execute("DELETE FROM asky_memory WHERE memory_id=?", (memory_id,))
        return {"memory_id": memory_id, "forgotten": True}

    # ---- preferences ----
    def prefs(self) -> dict:
        with closing(self._conn()) as c:
            stored = {r["key"]: r["value"] for r in c.execute("SELECT key, value FROM asky_prefs")}
        return {k: stored.get(k, v) for k, v in PREF_DEFAULTS.items()}

    def set_pref(self, key: str, value: str) -> dict:
        if key not in PREFS or value not in PREFS[key]:
            raise AskyError("unknown preference or value")
        with self._lock, self._tx() as c:
            old = c.execute("SELECT value FROM asky_prefs WHERE key=?", (key,)).fetchone()
            if old is None or old[0] != value:
                c.execute("INSERT OR REPLACE INTO asky_prefs VALUES (?,?,?)", (key, value, _now()))
                self._bump(c, "prefs.set", {"key": key, "value": value})
        return self.prefs()

    # ---- checkpoints ----
    def _snapshot(self) -> tuple[int, dict]:
        """Read everything inside one read transaction so the parts match each other."""
        c = sqlite3.connect(self.db, timeout=BUSY_TIMEOUT_MS / 1000, isolation_level=None)
        c.row_factory = sqlite3.Row
        try:
            c.execute("BEGIN")
            rev = c.execute("SELECT rev FROM asky_revision WHERE id = 1").fetchone()[0]
            wid = c.execute("SELECT workspace_id FROM asky_workspace WHERE id = 1").fetchone()[0]
            q = lambda sql: [dict(r) for r in c.execute(sql)]
            body = {
                "sources": q("SELECT s.sha, s.basename, s.imported_utc, a.declared_synthetic, a.origin_group, a.origin "
                             "FROM sources s JOIN asky_sources a ON a.sha=s.sha ORDER BY s.sha"),
                "messages": q("SELECT source_sha, source_member, conversation_id, title, node_id, message_id, role, "
                              "timestamp, active_branch, content, tags FROM messages "
                              "ORDER BY source_sha, conversation_id, node_id"),
                "confirmations": q("SELECT * FROM asky_confirmations ORDER BY proposal_id"),
                "chat": q("SELECT turn_id, utc, role, text, meta, client_id, seq, request_sha FROM asky_chat ORDER BY seq"),
                "memory": q("SELECT * FROM asky_memory ORDER BY created_utc, memory_id"),
                "prefs": q("SELECT * FROM asky_prefs ORDER BY key"),
                "tombstones": q("SELECT kind, item_id, utc, deleted_hash, coalesce(origin_workspace, '') AS origin_workspace "
                                "FROM asky_tombstones ORDER BY kind, item_id"),
            }
            c.execute("COMMIT")
        finally:
            c.close()
        for m in body["messages"]:
            m["content"] = A.redact_text(m["content"])
        body = A.redact_obj(body)
        body["revision"] = rev
        body["workspace_id"] = wid
        return rev, body

    def checkpoint(self, record: bool = False) -> dict:
        rev, body = self._snapshot()
        digest = _digest(body)
        created = _now()
        if record:
            counts = {k: len(v) for k, v in body.items() if isinstance(v, list)}
            with self._lock, self._tx() as c:
                c.execute("INSERT OR IGNORE INTO asky_checkpoint_log VALUES (?,?,?,?,NULL)",
                          (digest, rev, created, json.dumps(counts)))
        return {"format": CHECKPOINT_FORMAT, "version": CHECKPOINT_VERSION, "app_version": VERSION,
                "created_utc": created, "revision": rev, "workspace_id": body["workspace_id"],
                "body": body, "digest": digest,
                "note": ("Complete archive of this Ask Y workspace at the revision shown. The digest detects "
                         "accidental damage; it does not prove who made the file. Text is redacted with "
                         "pattern-based secret detection, which cannot catch every secret.")}

    def continuity(self) -> dict:
        rev = self.revision()
        with closing(self._conn()) as c:
            log = [dict(r) for r in c.execute("SELECT * FROM asky_checkpoint_log ORDER BY created_utc DESC LIMIT 10")]
        for h in log:
            h["counts"] = json.loads(h["counts"])
        verified = next((h for h in log if h["verified_utc"]), None)
        return {"revision": rev, "workspace_id": self.workspace_id(), "last_created": log[0] if log else None,
                "last_verified": verified, "unverified_changes": rev - (verified["revision"] if verified else 0),
                "history": log}

    # ---- restore: validate → plan → apply → verify ----
    @staticmethod
    def _load_checkpoint(data) -> dict:
        if isinstance(data, (bytes, str)):
            raw = data if isinstance(data, bytes) else data.encode()
            if len(raw) > MAX_CHECKPOINT_BYTES:
                raise AskyError("checkpoint exceeds size limit")
            try:
                data = json.loads(raw.decode("utf-8-sig"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise AskyError("checkpoint is not valid JSON") from exc
        if not isinstance(data, dict) or data.get("format") != CHECKPOINT_FORMAT:
            raise AskyError("not an ASKY checkpoint")
        if data.get("version") != CHECKPOINT_VERSION:
            raise AskyError("unsupported checkpoint version")
        body = data.get("body")
        if not isinstance(body, dict) or any(not isinstance(body.get(k), list)
                                             for k in ("sources", "messages", "confirmations")):
            raise AskyError("checkpoint body is malformed")
        for k in ("chat", "memory", "prefs", "tombstones"):
            if k in body and not isinstance(body[k], list):
                raise AskyError("checkpoint body is malformed")
        if data.get("digest") != _digest(body):
            raise AskyError("checkpoint digest mismatch: file was altered or corrupted")
        return data

    @staticmethod
    def _clean_body(body) -> tuple[dict, int]:
        """Validate every row and apply privacy handling. Returns (clean rows, items changed by redaction)."""
        changed = 0

        def need(row, keys, name):
            if not isinstance(row, dict) or any(k not in row for k in keys):
                raise AskyError(f"checkpoint {name} entry is missing required fields")

        def red(s, name, maximum):
            nonlocal changed
            if not isinstance(s, str) or len(s) > maximum:
                raise AskyError(f"checkpoint {name} has invalid text")
            r = A.redact_text(s)
            changed += r != s
            return r

        out = {"sources": [], "messages": [], "confirmations": [], "chat": [], "memory": [], "prefs": [], "tombstones": []}
        for s in body["sources"]:
            need(s, ("sha", "basename", "imported_utc", "declared_synthetic", "origin_group", "origin"), "source")
            if not re.fullmatch(r"[0-9a-fA-F]{64}", str(s["sha"])):
                raise AskyError("checkpoint source has an invalid SHA256")
            out["sources"].append({k: s[k] for k in ("sha", "basename", "imported_utc", "declared_synthetic", "origin_group", "origin")})
        for m in body["messages"]:
            need(m, ("source_sha", "source_member", "conversation_id", "title", "node_id", "message_id", "role",
                     "timestamp", "active_branch", "content", "tags"), "message")
            if not isinstance(m["tags"], str) or not isinstance(json.loads(m["tags"]), list):
                raise AskyError("checkpoint message has invalid tags")
            if m["timestamp"] is not None and not isinstance(m["timestamp"], (int, float)):
                raise AskyError("checkpoint message has an invalid timestamp")
            out["messages"].append({**{k: m[k] for k in ("source_sha", "source_member", "conversation_id", "node_id",
                                                         "message_id", "role", "timestamp", "active_branch", "tags")},
                                    "title": red(m["title"], "message title", 2000),
                                    "content": red(m["content"], "message", 2_000_000)})
        for f in body["confirmations"]:
            need(f, ("proposal_id", "decision", "note", "decided_utc", "kind", "title"), "decision")
            if f["decision"] not in ("CONFIRMED", "DECLINED"):
                raise AskyError("checkpoint decision is invalid")
            out["confirmations"].append({**f, "note": red(f["note"], "decision note", 500), "title": red(f["title"], "decision title", 2000)})
        for t in body.get("chat", []):
            need(t, ("turn_id", "utc", "role", "text", "meta"), "conversation")
            if t["role"] not in ("user", "assistant") or not isinstance(t["meta"], str):
                raise AskyError("checkpoint conversation entry is invalid")
            try:
                meta = json.loads(t["meta"])
            except json.JSONDecodeError as exc:
                raise AskyError("checkpoint conversation metadata is not valid JSON") from exc
            if t["role"] == "user":
                clean = validate_meta(meta)
            else:
                if not isinstance(meta, dict) or set(meta) - {"answer"}:
                    raise AskyError("checkpoint assistant metadata is invalid")
                clean = {"answer": validate_answer(meta["answer"])} if "answer" in meta else {}
            changed += clean != meta
            cid = t.get("client_id")
            if cid is not None and not CLIENT_ID.match(str(cid)):
                raise AskyError("checkpoint conversation has an invalid request id")
            out["chat"].append({"turn_id": str(t["turn_id"]), "utc": t["utc"], "role": t["role"],
                                "text": red(t["text"], "conversation text", ARCHIVE_CAPACITY_CHARS),
                                "meta": clean, "client_id": cid, "seq": t.get("seq"), "request_sha": t.get("request_sha")})
        for m in body.get("memory", []):
            need(m, ("memory_id", "text", "origin", "created_utc", "corrected_text", "corrected_utc", "status"), "memory")
            out["memory"].append({**m, "text": red(m["text"], "memory", MAX_MEMORY_CHARS),
                                  "corrected_text": None if m["corrected_text"] is None else red(m["corrected_text"], "memory", MAX_MEMORY_CHARS),
                                  "origin": red(m["origin"], "memory origin", 200)})
        for p in body.get("prefs", []):
            need(p, ("key", "value", "updated_utc"), "preference")
            if p["key"] in PREFS and p["value"] in PREFS[p["key"]]:
                out["prefs"].append(p)
        for d in body.get("tombstones", []):
            need(d, ("kind", "item_id"), "deletion record")
            if d["kind"] not in ("chat", "memory"):
                raise AskyError("checkpoint deletion record has an unknown kind")
            out["tombstones"].append({"kind": d["kind"], "item_id": str(d["item_id"]), "utc": d.get("utc") or _now(),
                                      "deleted_hash": d.get("deleted_hash"), "origin_workspace": d.get("origin_workspace") or "UNKNOWN"})
        return out, changed

    def _plan(self, clean: dict, restore_removed: bool) -> dict:
        """RECONCILE: decide, row by row, what the state should be after restoring."""
        with closing(self._conn()) as c:
            local_tomb = {(r["kind"], r["item_id"]): dict(r) for r in c.execute("SELECT * FROM asky_tombstones")}
            chat_now = {r["turn_id"]: self._turn(r) for r in c.execute("SELECT * FROM asky_chat")}
            mem_now = {r["memory_id"]: dict(r) for r in c.execute("SELECT * FROM asky_memory")}
            msg_now = {(r["source_sha"], r["conversation_id"], r["node_id"]): r["content"]
                       for r in c.execute("SELECT source_sha, conversation_id, node_id, content FROM messages")}
            conf_now = {r["proposal_id"]: r["decision"] for r in c.execute("SELECT proposal_id, decision FROM asky_confirmations")}
        incoming_tomb = {(d["kind"], d["item_id"]): d for d in clean["tombstones"]}
        plan = {"insert_chat": [], "insert_memory": [], "delete": [], "add_tombstones": [], "kept_current": [],
                "skipped_removed": [], "deletion_conflicts": [], "restored_removed": 0,
                "expected": {"chat": {}, "memory": {}, "messages": {}}}
        now_rows = {"chat": chat_now, "memory": mem_now}
        for kind, rows, key in (("chat", clean["chat"], "turn_id"), ("memory", clean["memory"], "memory_id")):
            for row in rows:
                k = (kind, row[key])
                cur = now_rows[kind].get(row[key])
                removed_here = k in local_tomb and cur is None
                removed_there = k in incoming_tomb
                if cur is not None:
                    if content_hash(kind, cur) != content_hash(kind, row):
                        plan["kept_current"].append({"kind": kind, "id": row[key]})  # newer local value wins
                    plan["expected"][kind][row[key]] = content_hash(kind, cur)
                elif (removed_here or removed_there) and not restore_removed:
                    plan["skipped_removed"].append({"kind": kind, "id": row[key]})
                else:
                    plan["restored_removed"] += bool(removed_here or removed_there)
                    plan["insert_" + kind].append(row)
                    plan["expected"][kind][row[key]] = content_hash(kind, row)
        # deletions made in the checkpoint's workspace
        for k, d in incoming_tomb.items():
            kind, item = k
            if k not in local_tomb:
                plan["add_tombstones"].append(d)
            cur = now_rows[kind].get(item)
            if cur is None:
                continue
            if d.get("deleted_hash") and d["deleted_hash"] == content_hash(kind, cur):
                plan["delete"].append({"kind": kind, "id": item})
                plan["expected"][kind].pop(item, None)
            else:
                plan["deletion_conflicts"].append({"kind": kind, "id": item,
                                                   "reason": "deleted elsewhere, but changed here or deletion content unknown"})
        for m in clean["messages"]:
            key = (m["source_sha"], m["conversation_id"], m["node_id"])
            if key in msg_now and msg_now[key] != m["content"]:
                plan["kept_current"].append({"kind": "message", "id": "/".join(key)})
            plan["expected"]["messages"][key] = msg_now.get(key, m["content"])
        plan["expected"]["confirmations"] = {f["proposal_id"]: conf_now.get(f["proposal_id"], f["decision"])
                                             for f in clean["confirmations"]}
        return plan

    def resume(self, data, restore_removed: bool = False, preview: bool = False) -> dict:
        """RECOVER and RECONCILE a checkpoint, then RESUME (apply) unless preview is requested."""
        data = self._load_checkpoint(data)
        body = data["body"]
        clean, redacted = self._clean_body(body)   # rejects the whole file before anything changes
        plan = self._plan(clean, restore_removed)
        cp_rev, cp_ws = body.get("revision"), body.get("workspace_id")
        report = {
            "integrity": "DIGEST_OK",
            "checkpoint_revision": cp_rev, "checkpoint_workspace": cp_ws or "UNKNOWN",
            "same_workspace": cp_ws == self.workspace_id() if cp_ws else None,
            "current_revision": self.revision(),
            # Revisions only compare within one workspace.
            "older_than_current": (cp_rev < self.revision()) if (cp_ws == self.workspace_id() and cp_rev is not None) else None,
            "redacted_on_restore": redacted,
            "kept_current": len(plan["kept_current"]), "skipped_removed": len(plan["skipped_removed"]),
            "deletions_applied": len(plan["delete"]), "deletion_conflicts": plan["deletion_conflicts"],
            "removed_since": {"chat": sum(x["kind"] == "chat" for x in plan["skipped_removed"]),
                              "memory": sum(x["kind"] == "memory" for x in plan["skipped_removed"])},
            "kept_newer_corrections": sum(x["kind"] == "memory" for x in plan["kept_current"]),
        }
        if preview:
            with self._lock, self._tx() as c:
                n = c.execute("UPDATE asky_checkpoint_log SET verified_utc=? WHERE digest=? AND verified_utc IS NULL",
                              (_now(), data["digest"])).rowcount
            known = bool(n) or self._known(data["digest"])
            return {**report, "applied": False, "known_checkpoint": known,
                    "backup_verified": known,
                    "note": "The file is intact and readable. A digest detects damage; it does not prove who made the file."}
        added = {"messages": 0, "confirmations": 0, "chat": 0, "memory": 0, "prefs": 0}
        try:
            with self._lock, self._tx() as c:
                for s in clean["sources"]:
                    c.execute("INSERT OR IGNORE INTO sources VALUES (?,?,?)", (s["sha"], s["basename"], s["imported_utc"]))
                    c.execute("INSERT OR IGNORE INTO asky_sources VALUES (?,?,?,?,?,?,?)",
                              (s["sha"], int(bool(s["declared_synthetic"])), None, None,
                               s["origin_group"], s["origin"], s["imported_utc"]))
                for m in clean["messages"]:
                    added["messages"] += c.execute(
                        "INSERT OR IGNORE INTO messages VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                        (m["source_sha"], m["source_member"], m["conversation_id"], m["title"], m["node_id"],
                         m["message_id"], m["role"], m["timestamp"], int(m["active_branch"]), m["content"],
                         m["tags"])).rowcount
                for f in clean["confirmations"]:
                    added["confirmations"] += c.execute(
                        "INSERT OR IGNORE INTO asky_confirmations VALUES (?,?,?,?,?,?)",
                        (f["proposal_id"], f["decision"], f["note"], f["decided_utc"], f["kind"], f["title"])).rowcount
                base = c.execute("SELECT coalesce(max(seq), 0) FROM asky_chat").fetchone()[0]
                for i, t in enumerate(sorted(plan["insert_chat"], key=lambda t: (t["seq"] or 0, t["utc"]))):
                    added["chat"] += c.execute(
                        "INSERT INTO asky_chat (turn_id, utc, role, text, meta, client_id, seq, request_sha) VALUES (?,?,?,?,?,?,?,?)",
                        (t["turn_id"], t["utc"], t["role"], t["text"], json.dumps(t["meta"]), t["client_id"],
                         base + i + 1, t["request_sha"])).rowcount
                for m in plan["insert_memory"]:
                    added["memory"] += c.execute("INSERT INTO asky_memory VALUES (?,?,?,?,?,?,?)",
                                                 (m["memory_id"], m["text"], m["origin"], m["created_utc"],
                                                  m["corrected_text"], m["corrected_utc"], m["status"])).rowcount
                for p in clean["prefs"]:
                    added["prefs"] += c.execute("INSERT OR IGNORE INTO asky_prefs VALUES (?,?,?)",
                                                (p["key"], p["value"], p["updated_utc"])).rowcount
                for d in plan["delete"]:
                    table, col = ("asky_chat", "turn_id") if d["kind"] == "chat" else ("asky_memory", "memory_id")
                    c.execute(f"DELETE FROM {table} WHERE {col}=?", (d["id"],))
                rev_needed = any(added.values()) or plan["delete"] or plan["add_tombstones"]
                rev = self._bump(c, "checkpoint.restore", {"digest": data["digest"][:16], **added,
                                                           "deleted": len(plan["delete"])}) if rev_needed else None
                for d in plan["add_tombstones"]:
                    c.execute("INSERT OR IGNORE INTO asky_tombstones (kind, item_id, utc, rev, deleted_hash, origin_workspace) "
                              "VALUES (?,?,?,?,?,?)", (d["kind"], d["item_id"], d["utc"], rev or 0,
                                                       d["deleted_hash"], d["origin_workspace"]))
                if restore_removed:
                    for x in plan["insert_chat"] + plan["insert_memory"]:
                        kind = "chat" if "turn_id" in x else "memory"
                        c.execute("DELETE FROM asky_tombstones WHERE kind=? AND item_id=?", (kind, x.get("turn_id") or x["memory_id"]))
        except sqlite3.IntegrityError as exc:
            raise AskyError(f"checkpoint contents rejected: {exc}") from exc
        mismatches = self._verify(plan)
        exact = not (redacted or plan["kept_current"] or plan["skipped_removed"] or plan["deletion_conflicts"] or plan["delete"])
        return {**report, "applied": True,
                "verified": not mismatches,           # stored content equals the reconciled plan
                "content_mismatches": mismatches,
                "missing_after_restore": len(mismatches),
                "restored_exactly_as_file": exact and not mismatches,
                "messages_added": added["messages"], "confirmations_added": added["confirmations"],
                "chat_added": added["chat"], "memory_added": added["memory"], "prefs_added": added["prefs"],
                "restored_removed": plan["restored_removed"],
                "sources": len(clean["sources"]), "revision": self.revision()}

    def _verify(self, plan) -> list[dict]:
        """Compare the actual stored content with what the plan says it should be."""
        bad = []
        with closing(self._conn()) as c:
            chat = {r["turn_id"]: self._turn(r) for r in c.execute("SELECT * FROM asky_chat")}
            mem = {r["memory_id"]: dict(r) for r in c.execute("SELECT * FROM asky_memory")}
            msgs = {(r["source_sha"], r["conversation_id"], r["node_id"]): r["content"]
                    for r in c.execute("SELECT source_sha, conversation_id, node_id, content FROM messages")}
            conf = {r["proposal_id"]: r["decision"] for r in c.execute("SELECT proposal_id, decision FROM asky_confirmations")}
        for kind, have in (("chat", chat), ("memory", mem)):
            for item, h in plan["expected"][kind].items():
                if item not in have:
                    bad.append({"kind": kind, "id": item, "problem": "missing"})
                elif content_hash(kind, have[item]) != h:
                    bad.append({"kind": kind, "id": item, "problem": "content differs"})
        for d in plan["delete"]:
            if d["id"] in (chat if d["kind"] == "chat" else mem):
                bad.append({**d, "problem": "should have been deleted"})
        for key, content in plan["expected"]["messages"].items():
            if msgs.get(key) != content:
                bad.append({"kind": "message", "id": "/".join(key), "problem": "missing" if key not in msgs else "content differs"})
        for pid, dec in plan["expected"]["confirmations"].items():
            if conf.get(pid) != dec:
                bad.append({"kind": "decision", "id": pid, "problem": "missing or different"})
        return bad

    def _known(self, digest: str) -> bool:
        with closing(self._conn()) as c:
            return c.execute("SELECT 1 FROM asky_checkpoint_log WHERE digest=?", (digest,)).fetchone() is not None


class _Exists(Exception):
    pass
