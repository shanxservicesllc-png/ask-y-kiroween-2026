"""The Living Stack: safe, local-only ChatGPT export indexer (Kiroween 2026).

No recovered chat text is ever executed. Public tests use invented fixtures only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import stat
import sys
import zipfile
from datetime import datetime, timezone
from contextlib import closing
from pathlib import Path, PurePosixPath

MAX_JSON_BYTES = 128 * 1024 * 1024
MAX_MEMBERS = 10000
MAX_RATIO = 500
MAX_TEXT_CHARS = 200000
DIRECTIVE = re.compile(r"(?:^|\n)\s*(STOP|GO|RUN ALL|REPORT|BRANCH LOCK)\b", re.I)
CORRECTION = re.compile(r"\b(?:correction|actually|instead|should be|not that|i meant)\b", re.I)
SECRETS = [
    re.compile(r"\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,})\b"),
    re.compile(r"\b(?:api[_ -]?key|password|token)\s*[:=]\s*\S+", re.I),
    re.compile(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b"),
]


class ExportError(ValueError):
    """Selected export is malformed, unsafe or outside bounded MVP support."""


def file_sha256(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def safe_member(info: zipfile.ZipInfo) -> None:
    name = info.filename.replace("\\", "/")
    parts = PurePosixPath(name).parts
    if not name or name.startswith("/") or ".." in parts or ":" in parts[0] or "\x00" in name:
        raise ExportError("Unsafe ZIP member path")
    if info.flag_bits & 1:
        raise ExportError("Encrypted ZIP member unsupported")
    unix_mode = (info.external_attr >> 16)
    if stat.S_IFMT(unix_mode) == stat.S_IFLNK:
        raise ExportError("ZIP links unsupported")


MAX_SHARDS = 64
MAX_TOTAL_EXPORT_BYTES = 512 * 1024 * 1024
SHARD_NAME = re.compile(r"^conversations-\d{3,5}\.json$", re.I)


def _select_conversation_files(names: list[str]) -> list[str]:
    choices = [n for n in names if Path(n.replace("\\", "/")).name.lower() == "conversations.json"
               or SHARD_NAME.fullmatch(Path(n.replace("\\", "/")).name)]
    main = [n for n in choices if Path(n.replace("\\", "/")).name.lower() == "conversations.json"]
    shards = [n for n in choices if SHARD_NAME.fullmatch(Path(n.replace("\\", "/")).name)]
    if main and shards:
        raise ExportError("Ambiguous export: both full and numbered conversation files")
    if len(main) == 1:
        return main
    if len(main) > 1:
        raise ExportError("Multiple conversations.json members are ambiguous")
    if not shards or len(shards) > MAX_SHARDS:
        raise ExportError("Expected exactly one conversations.json or 1..64 numbered shards")
    bases = [Path(n.replace("\\", "/")).name.lower() for n in shards]
    if len(bases) != len(set(bases)):
        raise ExportError("Duplicate numbered conversation shard")
    return sorted(shards, key=lambda n: Path(n.replace("\\", "/")).name.lower())


def _decode_conversations(data: bytes, member: str) -> list[dict]:
    if len(data) > MAX_JSON_BYTES:
        raise ExportError("Conversation JSON member exceeds bounded size limit")
    try:
        parsed = json.loads(data.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ExportError("Invalid conversation JSON") from exc
    if isinstance(parsed, dict):
        parsed = parsed.get("conversations")
    if not isinstance(parsed, list) or not all(isinstance(item, dict) for item in parsed):
        raise ExportError("Expected a list of conversation objects")
    for conv in parsed:
        conv["__source_member"] = member
    return parsed


def read_export(path: str | Path) -> tuple[list[dict], str, str]:
    """Read exactly one selected JSON, ZIP, or flat numbered-shard folder.

    Never scan parent directories. No ZIP extraction, no network, no command execution.
    """
    path = Path(path).resolve(strict=True)
    conversations: list[dict] = []
    if path.is_dir():
        # Explicitly selected folder, not a recursive search.
        files = [p for p in path.iterdir() if p.is_file() and not p.is_symlink()
                 and (p.name.lower() == "conversations.json" or SHARD_NAME.fullmatch(p.name))]
        selected = _select_conversation_files([p.name for p in files])
        by_name = {p.name: p for p in files}
        sha_state = hashlib.sha256()
        total = 0
        for name in selected:
            candidate = by_name[name]
            size = candidate.stat().st_size
            if size > MAX_JSON_BYTES or total + size > MAX_TOTAL_EXPORT_BYTES:
                raise ExportError("Selected folder exceeds bounded export size")
            payload = candidate.read_bytes()
            total += len(payload)
            sha_state.update(name.encode("utf-8") + b"\0")
            sha_state.update(hashlib.sha256(payload).digest())
            conversations.extend(_decode_conversations(payload, name))
        return conversations, sha_state.hexdigest(), "selected-shard-directory"
    if not path.is_file():
        raise ExportError("Select a regular file or flat shard directory")
    sha = file_sha256(path)
    if path.suffix.lower() == ".zip":
        try:
            with zipfile.ZipFile(path, "r") as archive:
                items = archive.infolist()
                if len(items) > MAX_MEMBERS:
                    raise ExportError("Too many ZIP members")
                for info in items:
                    safe_member(info)
                selected = _select_conversation_files([i.filename for i in items])
                by_name = {i.filename: i for i in items}
                total = 0
                for name in selected:
                    chosen = by_name[name]
                    if chosen.file_size > MAX_JSON_BYTES or total + chosen.file_size > MAX_TOTAL_EXPORT_BYTES:
                        raise ExportError("Conversation archive exceeds bounded size limit")
                    if chosen.file_size > MAX_RATIO * max(1, chosen.compress_size):
                        raise ExportError("Suspicious ZIP compression ratio")
                    with archive.open(chosen) as handle:
                        payload = handle.read(MAX_JSON_BYTES + 1)
                    total += len(payload)
                    conversations.extend(_decode_conversations(payload, name))
        except zipfile.BadZipFile as exc:
            raise ExportError("Invalid ZIP archive") from exc
        return conversations, sha, selected[0] if len(selected) == 1 else path.name
    if path.suffix.lower() == ".json":
        if path.stat().st_size > MAX_JSON_BYTES:
            raise ExportError("Export JSON exceeds bounded MVP limit")
        return _decode_conversations(path.read_bytes(), path.name), sha, path.name
    raise ExportError("Only selected .json, .zip or shard directory supported")


def text_from_content(content: object) -> str:
    if not isinstance(content, dict):
        return ""
    parts = content.get("parts")
    if not isinstance(parts, list):
        text = content.get("text", "")
        return text[:MAX_TEXT_CHARS] if isinstance(text, str) else ""
    chunks: list[str] = []
    for part in parts:
        if isinstance(part, str):
            chunks.append(part)
        elif isinstance(part, dict):
            t = part.get("text")
            if isinstance(t, str):
                chunks.append(t)
    return "\n".join(chunks)[:MAX_TEXT_CHARS]


def active_branch(mapping: dict, current_node: object) -> set[str]:
    result: set[str] = set()
    seen: set[str] = set()
    cursor = str(current_node) if current_node is not None else ""
    while cursor and cursor in mapping and cursor not in seen:
        result.add(cursor)
        seen.add(cursor)
        node = mapping[cursor]
        parent = node.get("parent") if isinstance(node, dict) else None
        cursor = str(parent) if parent is not None else ""
    return result


def record_messages(conversations: list[dict], source_sha: str, member: str):
    for ix, conv in enumerate(conversations):
        conv_id = str(conv.get("id") or f"unknown-conversation-{ix}")
        title = str(conv.get("title") or "Untitled")
        mapping = conv.get("mapping")
        if not isinstance(mapping, dict):
            continue
        active = active_branch(mapping, conv.get("current_node"))
        for node_key, node in mapping.items():
            if not isinstance(node, dict):
                continue
            message = node.get("message")
            if not isinstance(message, dict):
                continue
            author = message.get("author")
            role = str(author.get("role", "unknown")) if isinstance(author, dict) else "unknown"
            content = text_from_content(message.get("content"))
            if not content.strip():
                continue
            node_id = str(node_key)
            time_value = message.get("create_time")
            try:
                ts = float(time_value) if time_value is not None else None
            except (ValueError, TypeError, OverflowError):
                ts = None
            tags = []
            if role == "user":
                tags.extend(x.upper() for x in DIRECTIVE.findall(content))
                if CORRECTION.search(content):
                    tags.append("CORRECTION_CANDIDATE")
            if role == "assistant" and re.search(r"\b(?:done|finished|completed|fixed)\b", content, re.I):
                tags.append("ASSISTANT_COMPLETION_CLAIM")
            yield {
                "source_sha": source_sha, "source_member": str(conv.get("__source_member", member)),
                "conversation_id": conv_id, "title": title,
                "node_id": node_id, "message_id": str(message.get("id") or node_id),
                "role": role, "timestamp": ts, "active_branch": int(node_id in active),
                "content": content, "tags": sorted(set(tags)),
            }


def redacted_excerpt(text: str, limit: int = 260) -> str:
    for expression in SECRETS:
        text = expression.sub("[REDACTED]", text)
    compact = " ".join(text.split())
    return compact[:limit] + ("…" if len(compact) > limit else "")


SCHEMA = """
CREATE TABLE IF NOT EXISTS sources (
  sha TEXT PRIMARY KEY, basename TEXT NOT NULL, imported_utc TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  source_sha TEXT NOT NULL,
  source_member TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  title TEXT NOT NULL,
  node_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL,
  timestamp REAL,
  active_branch INTEGER NOT NULL,
  content TEXT NOT NULL,
  tags TEXT NOT NULL,
  PRIMARY KEY(source_sha, conversation_id, node_id)
);
CREATE INDEX IF NOT EXISTS idx_messages_role ON messages(role);
CREATE INDEX IF NOT EXISTS idx_messages_title ON messages(title);
"""


def index_export(selected_path: str | Path, db_path: str | Path) -> dict:
    conversations, sha, member = read_export(selected_path)
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db_path)) as db:
        db.executescript(SCHEMA)
        already = db.execute("SELECT 1 FROM sources WHERE sha=?", (sha,)).fetchone() is not None
        if already:
            count = db.execute("SELECT COUNT(*) FROM messages WHERE source_sha=?", (sha,)).fetchone()[0]
            return {"sha256": sha, "conversations": len(conversations), "messages": count, "already_indexed": True}
        rows = list(record_messages(conversations, sha, member))
        with db:
            db.execute(
                "INSERT INTO sources VALUES (?, ?, ?)",
                (sha, Path(selected_path).name, datetime.now(timezone.utc).isoformat()),
            )
            db.executemany(
                "INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (r["source_sha"], r["source_member"], r["conversation_id"], r["title"],
                     r["node_id"], r["message_id"], r["role"], r["timestamp"],
                     r["active_branch"], r["content"], json.dumps(r["tags"]))
                    for r in rows
                ],
            )
    return {"sha256": sha, "conversations": len(conversations), "messages": len(rows), "already_indexed": False}


def search_index(db_path: str | Path, query: str, limit: int = 25) -> list[dict]:
    if not query.strip():
        raise ExportError("Search must contain text")
    limit = max(1, min(int(limit), 100))
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    with closing(sqlite3.connect(db_path)) as db:
        db.row_factory = sqlite3.Row
        matches = db.execute(
            """SELECT source_sha, source_member, conversation_id, title, node_id,
                      message_id, role, timestamp, active_branch, content, tags
               FROM messages WHERE content LIKE ? ESCAPE '\\'
                  OR title LIKE ? ESCAPE '\\'
               ORDER BY timestamp, conversation_id, node_id LIMIT ?""",
            (f"%{escaped}%", f"%{escaped}%", limit),
        ).fetchall()
    return [
        {**{key: row[key] for key in ("source_sha", "source_member", "conversation_id",
                                      "title", "node_id", "message_id", "role",
                                      "timestamp", "active_branch")},
         "tags": json.loads(row["tags"]), "excerpt": redacted_excerpt(row["content"])}
        for row in matches
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description="Local-first ChatGPT export evidence indexer")
    modes = parser.add_subparsers(dest="action", required=True)
    inspect = modes.add_parser("inspect", help="Read selected export and print aggregate facts only")
    inspect.add_argument("source")
    index = modes.add_parser("index", help="Index selected export locally")
    index.add_argument("source")
    index.add_argument("--db", default="private/living_stack.sqlite3")
    search = modes.add_parser("search", help="Search an existing private SQLite index")
    search.add_argument("query")
    search.add_argument("--db", default="private/living_stack.sqlite3")
    search.add_argument("--limit", type=int, default=25)
    args = parser.parse_args()
    try:
        if args.action == "inspect":
            chats, sha, member = read_export(args.source)
            counts = sum(1 for _ in record_messages(chats, sha, member))
            result = {"sha256": sha, "conversations": len(chats), "messages": counts}
        elif args.action == "index":
            result = index_export(args.source, args.db)
        else:
            result = {"matches": search_index(args.db, args.query, args.limit)}
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 0
    except (ExportError, OSError, sqlite3.Error) as exc:
        print(json.dumps({"error": type(exc).__name__, "message": str(exc)}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
