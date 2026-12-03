"""Local-only HTTP server (127.0.0.1) using the standard library."""
from __future__ import annotations

import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import adapters as A
from . import assistant, x13_ports
from .commander import DisabledCommander
from .reasoning import ReasoningGateway
import sqlite3

from .continuity import ARCHIVE_CAPACITY_CHARS, CLIENT_ID, Busy, Conflict, request_hash, validate_meta
from .core import DEFAULT_STALE_DAYS, AskyError, Workspace

WEB = Path(__file__).resolve().parent.parent / "web"
_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}
# Explicit allowlist; nothing else under web/ is served.
STATIC = {"/": "index.html"} | {"/" + n: n for n in (
    "app.js", "app.css", "voice.js", "attachments.js", "icon.svg", "asky-themes.js",
    "shanx/state.js", "shanx/recognition.js", "shanx/playback.js", "shanx/voices.js", "shanx/player.js",
    "shanx/orb.js", "shanx/themes.js", "shanx/cues.js", "shanx/shanx.css", "shanx/shanx-themes.css",
    "asky-base.css", "x13-composer-continuity-v07.css", "attachments-v06.css", "presentation-v04.css")}
MAX_BODY = 20 * 1024 * 1024
LOCAL_HOSTS = {"127.0.0.1", "localhost", "[::1]"}
CSP = ("default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; "
       "base-uri 'none'; form-action 'self'; frame-ancestors 'none'")


def make_handler(ws: Workspace, as_of: str | None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "ASKY/0.2"

        def log_message(self, *a):  # quiet
            pass

        def _send(self, code, payload, ctype="application/json; charset=utf-8", extra=None):
            if not isinstance(payload, bytes):
                payload = A.redact_obj(payload)  # last line of defence; stored data is already redacted
            body = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Permissions-Policy", "microphone=(self), camera=()")
            self.send_header("Content-Security-Policy", CSP)
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _host_ok(self) -> bool:
            raw = self.headers.get("Host") or ""
            host = raw.split("]")[0] + "]" if raw.startswith("[") else raw.split(":")[0]
            return host in LOCAL_HOSTS

        def _error(self, code, msg):
            self._send(code, {"error": msg})

        def _guard(self) -> bool:
            if not self._host_ok():
                self._error(403, "host not allowed")
                return False
            return True

        def _body(self) -> bytes | None:
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                self._error(400, "bad Content-Length")
                return None
            if n < 0 or n > MAX_BODY:
                self._error(413, "This file is larger than the 20 MB limit.")
                return None
            return self.rfile.read(n)

        def _json(self, body: bytes) -> dict:
            d = json.loads(body.decode("utf-8") or "{}")
            if not isinstance(d, dict):
                raise AskyError("request body must be a JSON object")
            return d

        def do_GET(self):
            if not self._guard():
                return
            u = urlparse(self.path)
            q = parse_qs(u.query)
            try:
                if u.path in STATIC:
                    name = STATIC[u.path]
                    return self._send(200, (WEB / name).read_bytes(), _TYPES[Path(name).suffix])
                if u.path == "/api/state":
                    return self._send(200, ws.state(q.get("as_of", [as_of])[0],
                                                    int(q.get("stale_days", [DEFAULT_STALE_DAYS])[0])))
                if u.path == "/api/search":
                    return self._send(200, ws.search(q.get("q", [""])[0], q.get("limit", ["25"])[0]))
                if u.path == "/api/checkpoint":
                    record = q.get("record", ["0"])[0] == "1"
                    return self._send(200, ws.checkpoint(record=record), extra={
                        "Content-Disposition": 'attachment; filename="asky-checkpoint.json"'})
                if u.path == "/api/reasoning":  # status only; no endpoint sends history to a provider
                    return self._send(200, {**ReasoningGateway().status(), "ports": x13_ports.PortSet().status()})
                if u.path == "/api/commander":
                    return self._send(200, DisabledCommander().describe())
                if u.path == "/api/status":
                    return self._send(200, {"version": "0.2", "capabilities": assistant.capabilities(ws),
                                            "connectivity": assistant.connectivity(ws),
                                            "continuity": ws.continuity(), "prefs": ws.prefs(),
                                            "as_of": as_of})
                if u.path == "/api/chat":
                    return self._send(200, {"turns": ws.chat(), "revision": ws.revision()})
                if u.path == "/api/exchange":
                    found = ws.find_exchange(q.get("client_id", [""])[0])
                    return self._send(200, {"found": bool(found), **(found or {})})
                if u.path == "/api/journal":
                    return self._send(200, {"revision": ws.revision(), "journal": ws.journal()})
                if u.path == "/api/memory":
                    return self._send(200, {"memory": ws.memory()})
                if u.path == "/api/lineage":
                    return self._send(200, {"inherited": A.verify_inherited_lineage()})
                if u.path == "/api/handover":
                    return self._send(200, assistant.handover(ws, as_of).encode(), "text/markdown; charset=utf-8")
            except (AskyError, ValueError) as exc:
                return self._error(400, str(exc))
            self._error(404, "not found")

        def do_POST(self):
            if not self._guard():
                return
            if self.headers.get("X-ASKY") != "1":
                return self._error(403, "missing X-ASKY header")
            u = urlparse(self.path)
            q = parse_qs(u.query)
            body = self._body()
            if body is None:
                return
            try:
                if u.path == "/api/demo":
                    return self._send(200, ws.import_demo())
                if u.path == "/api/import":
                    suffix = ".zip" if body[:4] == b"PK\x03\x04" else ".json"
                    dest = ws.data_dir / "uploads" / (hashlib.sha256(body).hexdigest()[:16] + suffix)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(body)
                    try:
                        return self._send(200, ws.import_export(dest, q.get("synthetic", ["0"])[0] == "1"))
                    except AskyError:
                        dest.unlink(missing_ok=True)  # rejected uploads are not kept
                        raise
                if u.path == "/api/confirm":
                    d = self._json(body)
                    return self._send(200, ws.confirm(str(d.get("proposal_id", "")),
                                                      str(d.get("decision", "")), d.get("note", ""), as_of))
                if u.path == "/api/resume":
                    mode = q.get("mode", ["apply"])[0]
                    if mode not in ("apply", "preview"):
                        raise AskyError("mode must be preview or apply")
                    return self._send(200, ws.resume(body, restore_removed=q.get("restore_removed", ["0"])[0] == "1",
                                                     preview=mode == "preview"))
                if u.path == "/api/ask":
                    d = self._json(body)
                    client_id = d.get("client_id")
                    if not isinstance(client_id, str) or not CLIENT_ID.match(client_id):
                        raise AskyError("client_id is required so a retried message is never stored twice")
                    text, raw_meta = d.get("text"), d.get("meta")
                    req_sha = request_hash(text, raw_meta)
                    # RECOVER: an identical retry returns the stored answer; different content conflicts.
                    prior = ws.find_exchange(client_id, req_sha)
                    if prior:
                        return self._send(200, {**prior, "duplicate": True, "state": "RECEIVED_EARLIER"})
                    meta = validate_meta(raw_meta)
                    files = meta.get("attachments") or []
                    if (not isinstance(text, str) or not text.strip()) and not files:
                        raise AskyError("Type or say something for Ask Y first.")
                    if isinstance(text, str) and len(text) > ARCHIVE_CAPACITY_CHARS:
                        raise AskyError(f"This message has {len(text):,} characters. Ask Y stores up to "
                                        f"{ARCHIVE_CAPACITY_CHARS:,} per message. Your draft is kept; split it into parts.")
                    if isinstance(text, str) and text.strip():
                        answer = assistant.respond(ws, text, as_of, ws.prefs()["detail"])
                    else:
                        text = f"Attached {len(files)} file{'s' if len(files) != 1 else ''}"
                        answer = assistant.files_only(len(files))
                    if files:
                        answer["note"] = ((answer.get("note") or "") + " " + assistant.files_note(len(files))).strip()
                    stored = ws.record_exchange(client_id, text, meta, answer, req_sha)
                    return self._send(200, {**stored, "state": "RECEIVED_EARLIER" if stored["duplicate"] else "RECEIVED"})
                if u.path == "/api/checkpoint/verify":
                    return self._send(200, ws.resume(body, preview=True))
                if u.path == "/api/chat/clear":
                    return self._send(200, ws.clear_chat())
                if u.path == "/api/memory":
                    d = self._json(body)
                    act = d.get("action")
                    if act == "add":
                        return self._send(200, ws.remember(d.get("text"), "You added this under Memory"))
                    if act == "correct":
                        return self._send(200, ws.correct_memory(str(d.get("memory_id", "")), d.get("text")))
                    if act == "forget":
                        return self._send(200, ws.forget(str(d.get("memory_id", ""))))
                    raise AskyError("action must be add, correct or forget")
                if u.path == "/api/prefs":
                    d = self._json(body)
                    return self._send(200, ws.set_pref(str(d.get("key", "")), str(d.get("value", ""))))
            except Conflict as exc:
                return self._send(409, {"error": str(exc), "retryable": False})
            except Busy as exc:
                return self._send(503, {"error": str(exc), "retryable": True}, extra={"Retry-After": "2"})
            except sqlite3.OperationalError as exc:
                if "locked" in str(exc) or "busy" in str(exc):
                    return self._send(503, {"error": "Ask Y's database is busy. Nothing was lost; try again.",
                                            "retryable": True}, extra={"Retry-After": "2"})
                return self._send(500, {"error": f"Database error: {exc}", "retryable": False})
            except (AskyError, json.JSONDecodeError, UnicodeDecodeError) as exc:
                return self._error(400, str(exc))
            self._error(404, "not found")

    return Handler


def serve(data_dir, port: int = 8765, as_of: str | None = None):
    ws = Workspace(data_dir)
    httpd = ThreadingHTTPServer(("127.0.0.1", port), make_handler(ws, as_of))
    return httpd
