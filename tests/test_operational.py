"""Operational regression tests for defects found in independent review (White, 2026-11-30).

Each class names the defect it locks down. Voice and browser behaviour are covered by
tools/ui_check.cjs with simulated recognition events.
"""
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))

from asky import continuity as C  # noqa: E402
from asky.core import AskyError, Workspace, _digest  # noqa: E402

TMP_ROOT = ROOT / ".test_tmp"
SECRET = "sk-" + "SYNTHETICFAKEKEY" + "1234567890"   # visibly fake, built at runtime
answer = lambda s="ok": {"intent": "x", "title": "t", "summary": s, "items": [], "actions": []}


class Base(unittest.TestCase):
    def setUp(self):
        TMP_ROOT.mkdir(exist_ok=True)
        self.dir = Path(tempfile.mkdtemp(dir=TMP_ROOT, prefix="op-"))
        # Defect 16: temporary resources must be removable, i.e. no connection left open.
        self.addCleanup(lambda: shutil.rmtree(self.dir))

    def ws(self, name="a"):
        return Workspace(self.dir / name)

    def ex(self, w, cid, text, meta=None):
        return w.record_exchange(cid, text, meta or {}, answer(), C.request_hash(text, meta or {}))


class TestMigration(Base):
    """Defect: OperationalError 'no such column: client_id' on a database from the earlier build."""

    def old_db(self):
        d = self.dir / "old"
        d.mkdir()
        with sqlite3.connect(d / "asky.sqlite3") as c:
            c.executescript("""
CREATE TABLE asky_chat (turn_id TEXT PRIMARY KEY, utc TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, meta TEXT NOT NULL);
CREATE TABLE asky_memory (memory_id TEXT PRIMARY KEY, text TEXT NOT NULL, origin TEXT NOT NULL, created_utc TEXT NOT NULL,
  corrected_text TEXT, corrected_utc TEXT, status TEXT NOT NULL);
CREATE TABLE asky_prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_utc TEXT NOT NULL);
CREATE TABLE asky_checkpoints (digest TEXT NOT NULL, created_utc TEXT NOT NULL, counts TEXT NOT NULL);
INSERT INTO asky_chat VALUES ('t2','2026-11-29T10:00:00Z','assistant','second','{"answer": {"title": "a"}}');
INSERT INTO asky_chat VALUES ('t1','2026-11-29T09:00:00Z','user','first','{"voice_original": "first"}');
INSERT INTO asky_chat VALUES ('t3','2026-11-29T11:00:00Z','user','third','{}');
INSERT INTO asky_memory VALUES ('m1','likes green','You told Ask Y','2026-11-29T09:00:00Z',NULL,NULL,'USER_STATED_UNVERIFIED');
""")
        c.close()
        return d

    def test_old_schema_migrates_without_data_loss(self):
        d = self.old_db()
        w = Workspace(d)
        self.assertEqual(C.SCHEMA_VERSION, w.schema_version())
        turns = w.chat()
        self.assertEqual(["t1", "t2", "t3"], [t["turn_id"] for t in turns])       # order kept (by time)
        self.assertEqual(["user", "assistant", "user"], [t["role"] for t in turns])  # authorship kept
        self.assertEqual({"voice_original": "first"}, turns[0]["meta"])            # metadata kept
        self.assertEqual("likes green", w.memory()[0]["text"])
        backups = list(d.glob("asky.pre-schema-v*.sqlite3"))
        self.assertEqual(1, len(backups))                                           # rollback point
        with sqlite3.connect(backups[0]) as b:
            self.assertEqual(3, b.execute("SELECT count(*) FROM asky_chat").fetchone()[0])
            self.assertNotIn("client_id", {r[1] for r in b.execute("PRAGMA table_info(asky_chat)")})
        b.close()
        # new operations work after migration, and migration is repeatable
        self.ex(w, "after-migration-1", "hello")
        Workspace(d)
        self.assertEqual(5, len(Workspace(d).chat()))
        self.assertEqual(1, len(list(d.glob("asky.pre-schema-v*.sqlite3"))))

    def test_partial_intermediate_schema(self):
        d = self.dir / "mid"
        d.mkdir()
        with sqlite3.connect(d / "asky.sqlite3") as c:
            c.executescript("""
CREATE TABLE asky_chat (turn_id TEXT PRIMARY KEY, utc TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, meta TEXT NOT NULL,
  client_id TEXT, seq INTEGER NOT NULL DEFAULT 0);
CREATE TABLE asky_tombstones (kind TEXT NOT NULL, item_id TEXT NOT NULL, utc TEXT NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY (kind, item_id));
INSERT INTO asky_chat VALUES ('x','2026-11-30T00:00:00Z','user','kept','{}','abcdefgh',1);
INSERT INTO asky_tombstones VALUES ('memory','gone','2026-11-30T00:00:00Z',1);
""")
        c.close()
        w = Workspace(d)
        self.assertEqual("kept", w.chat()[0]["text"])
        with sqlite3.connect(w.db) as c:
            self.assertIn("deleted_hash", {r[1] for r in c.execute("PRAGMA table_info(asky_tombstones)")})
        c.close()

    def test_failed_migration_rolls_back(self):
        d = self.old_db()
        original = C.MIGRATIONS[3]
        C.MIGRATIONS[3] = lambda c: (_ for _ in ()).throw(sqlite3.OperationalError("simulated failure"))
        try:
            with self.assertRaises(sqlite3.OperationalError):
                Workspace(d)
        finally:
            C.MIGRATIONS[3] = original
        with sqlite3.connect(d / "asky.sqlite3") as c:
            self.assertEqual(0, c.execute("PRAGMA user_version").fetchone()[0])
            self.assertNotIn("client_id", {r[1] for r in c.execute("PRAGMA table_info(asky_chat)")})
        c.close()
        self.assertEqual(3, len(Workspace(d).chat()))   # retry after the fault succeeds


class TestRequestIdentity(Base):
    """Defect: reusing a client_id with different content returned an unrelated earlier answer."""

    def test_identical_retry_and_conflict(self):
        w = self.ws()
        first = self.ex(w, "request-0001", "what's unfinished?")
        again = self.ex(w, "request-0001", "what's unfinished?")
        self.assertTrue(again["duplicate"])
        self.assertEqual(first["answer"], again["answer"])
        with self.assertRaises(C.Conflict):
            self.ex(w, "request-0001", "something else entirely")
        with self.assertRaises(C.Conflict):
            w.find_exchange("request-0001", C.request_hash("what's unfinished?", {"voice_original": "x"}))
        self.assertEqual(2, len(w.chat()))

    def test_concurrent_identical_requests_store_once(self):
        w = self.ws()
        results, errors = [], []

        def go():
            try:
                results.append(self.ex(w, "concurrent-1", "same text"))
            except Exception as e:  # noqa: BLE001
                errors.append(e)
        threads = [threading.Thread(target=go) for _ in range(12)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual([], errors)
        self.assertEqual(2, len(w.chat()))
        self.assertEqual(11, sum(r["duplicate"] for r in results))
        self.assertEqual(1, w.revision())

    def test_concurrent_distinct_requests_all_stored_in_order(self):
        w = self.ws()
        threads = [threading.Thread(target=lambda i=i: self.ex(w, f"distinct-{i:04d}", f"m{i}")) for i in range(10)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        turns = w.chat()
        self.assertEqual(20, len(turns))
        self.assertEqual(list(range(1, 21)), [t["seq"] for t in turns])
        self.assertEqual(10, w.revision())

    def test_interrupted_transaction_leaves_no_trace(self):
        w = self.ws()
        orig = C.ContinuityMixin.__dict__["_bump"]   # keep the staticmethod wrapper itself
        C.ContinuityMixin._bump = staticmethod(lambda c, op, d: (_ for _ in ()).throw(RuntimeError("power cut")))
        try:
            with self.assertRaises(RuntimeError):
                self.ex(w, "interrupt-01", "will not stick")
        finally:
            C.ContinuityMixin._bump = orig
        self.assertEqual([], w.chat())
        self.assertEqual(0, w.revision())
        self.assertFalse(self.ex(w, "interrupt-01", "will not stick")["duplicate"])  # clean retry


class TestRevisions(Base):
    def test_every_change_advances_and_failures_do_not(self):
        w = self.ws()
        m = w.remember("first fact")
        r1 = w.revision()
        w.correct_memory(m["memory_id"], "first fact, corrected")
        w.set_pref("detail", "brief")
        w.set_pref("detail", "brief")            # no change: no new revision
        w.forget(m["memory_id"])
        self.ex(w, "rev-test-01", "hi")
        w.clear_chat()
        self.assertEqual(r1 + 5, w.revision())
        before = w.revision()
        for bad in (lambda: w.forget("nope"), lambda: w.correct_memory("nope", "x"), lambda: w.set_pref("detail", "loud")):
            with self.assertRaises(AskyError):
                bad()
        self.assertEqual(before, w.revision())
        ops = [j["op"] for j in w.journal()]
        self.assertEqual(["chat.clear", "chat.add", "memory.forget", "prefs.set", "memory.correct", "memory.add"], ops)

    def test_download_request_is_not_a_verified_backup(self):
        w = self.ws()
        w.remember("x")
        cp = w.checkpoint(record=True)
        cont = w.continuity()
        self.assertIsNone(cont["last_verified"])
        self.assertEqual(cp["revision"], cont["last_created"]["revision"])
        self.assertEqual(1, cont["unverified_changes"])
        self.assertTrue(w.resume(json.dumps(cp), preview=True)["backup_verified"])
        self.assertEqual(0, w.continuity()["unverified_changes"])
        w.remember("y")
        self.assertEqual(1, w.continuity()["unverified_changes"])


class TestRestoreVerification(Base):
    """Defect: restore returned verified=true despite a content mismatch."""

    def test_newer_correction_is_kept_and_reported(self):
        a, b = self.ws("a"), self.ws("b")
        m = a.remember("port is 8080")
        cp = json.dumps(a.checkpoint())
        b.resume(cp)
        b.correct_memory(m["memory_id"], "port is 9090")
        r = b.resume(cp)
        self.assertTrue(r["verified"])                 # stored state equals the reconciled plan
        self.assertFalse(r["restored_exactly_as_file"])
        self.assertEqual(1, r["kept_newer_corrections"])
        self.assertEqual("port is 9090", b.memory()[0]["corrected_text"])

    def test_real_content_mismatch_is_not_verified(self):
        a, b = self.ws("a"), self.ws("b")
        a.remember("exact words")
        self.ex(a, "mismatch-01", "keep me exactly")
        cp = json.dumps(a.checkpoint())
        with sqlite3.connect(b.db) as c:   # simulate storage that silently changes what is written
            c.execute("CREATE TRIGGER corrupt AFTER INSERT ON asky_memory BEGIN "
                      "UPDATE asky_memory SET text = 'changed' WHERE memory_id = NEW.memory_id; END")
        c.close()
        r = b.resume(cp)
        self.assertTrue(r["applied"])
        self.assertFalse(r["verified"])
        self.assertEqual([{"kind": "memory", "id": a.memory()[0]["memory_id"], "problem": "content differs"}],
                         r["content_mismatches"])

    def test_old_checkpoint_without_new_sections_still_restores(self):
        a = self.ws("a")
        a.import_demo()
        cp = a.checkpoint()
        body = {k: cp["body"][k] for k in ("sources", "messages", "confirmations")}
        old = {"format": "asky-checkpoint", "version": 1, "body": body, "digest": _digest(body)}
        r = self.ws("b").resume(json.dumps(old))
        self.assertTrue(r["verified"])
        self.assertEqual(17, r["messages_added"])
        self.assertIsNone(r["older_than_current"])


class TestDeletionAcrossWorkspaces(Base):
    """Defect: deleted memory reappeared when checkpoints moved between workspaces."""

    def setUp(self):
        super().setUp()
        self.a = self.ws("a")
        self.m = self.a.remember("private note to delete")
        self.cp1 = json.dumps(self.a.checkpoint())
        self.a.forget(self.m["memory_id"])
        self.cp2 = json.dumps(self.a.checkpoint())

    def test_deletion_propagates_and_is_not_resurrected(self):
        b = self.ws("b")
        b.resume(self.cp1)
        self.assertEqual(1, len(b.memory()))
        r = b.resume(self.cp2)
        self.assertEqual(1, r["deletions_applied"])
        self.assertTrue(r["verified"])
        self.assertEqual([], b.memory())
        r = b.resume(self.cp1)                         # older file must not bring it back
        self.assertEqual(1, r["skipped_removed"])
        self.assertEqual([], b.memory())

    def test_newer_file_first_then_older(self):
        c = self.ws("c")
        c.resume(self.cp2)
        c.resume(self.cp1)
        self.assertEqual([], c.memory())
        r = c.resume(self.cp1, restore_removed=True)  # only when the user explicitly asks
        self.assertEqual(1, r["restored_removed"])
        self.assertEqual(1, len(c.memory()))

    def test_changed_elsewhere_is_a_conflict_not_a_silent_delete(self):
        b = self.ws("b")
        b.resume(self.cp1)
        b.correct_memory(self.m["memory_id"], "edited after copying")
        r = b.resume(self.cp2)
        self.assertEqual(1, len(r["deletion_conflicts"]))
        self.assertEqual(1, len(b.memory()))

    def test_original_workspace_deletion_survives_its_own_old_checkpoint(self):
        r = self.a.resume(self.cp1)
        self.assertEqual(1, r["skipped_removed"])
        self.assertEqual([], self.a.memory())


class TestRestorePrivacy(Base):
    """Defect: restored metadata bypassed the redaction applied to new submissions."""

    def crafted(self, chat_rows):
        w = self.ws("src")
        cp = w.checkpoint()
        cp["body"]["chat"] = chat_rows
        cp["digest"] = _digest(cp["body"])
        return json.dumps(cp)

    def test_nested_secrets_are_redacted_and_reported(self):
        rows = [{"turn_id": "u1", "utc": "2026-11-30T00:00:00Z", "role": "user", "text": "hi",
                 "meta": json.dumps({"voice_original": "my key is " + SECRET,
                                     "attachments": [{"name": "token=abc123secret.txt", "kind": "text", "size": 3, "status": "read"}]}),
                 "client_id": "crafted-01", "seq": 1, "request_sha": "x"},
                {"turn_id": "a1", "utc": "2026-11-30T00:00:00Z", "role": "assistant", "text": "ok",
                 "meta": json.dumps({"answer": {"title": "t", "summary": "s",
                                                "items": [{"text": "x", "details": {"deep": [{"v": "password: hunter2"}]}}], "actions": []}}),
                 "client_id": "crafted-01", "seq": 2, "request_sha": None}]
        b = self.ws("b")
        r = b.resume(self.crafted(rows))
        self.assertTrue(r["verified"])
        self.assertGreater(r["redacted_on_restore"], 0)
        self.assertFalse(r["restored_exactly_as_file"])
        dumped = json.dumps(b.chat()) + json.dumps(b.checkpoint())
        for leak in (SECRET, "abc123secret", "hunter2"):
            self.assertNotIn(leak, dumped)

    def test_invalid_structure_rejects_whole_file(self):
        bad = [{"turn_id": "u1", "utc": "x", "role": "user", "text": "hi",
                "meta": json.dumps({"voice_original": "x", "unexpected": {"a": 1}})}]
        b = self.ws("b")
        b.remember("existing")
        before = b.revision()
        with self.assertRaises(AskyError):
            b.resume(self.crafted(bad))
        for rows in ([{"turn_id": "u1", "role": "user"}], [{"turn_id": "u1", "utc": "x", "role": "admin", "text": "", "meta": "{}"}],
                     [{"turn_id": "u1", "utc": "x", "role": "user", "text": "x", "meta": "not json"}]):
            with self.assertRaises(AskyError):
                b.resume(self.crafted(rows))
        self.assertEqual(before, b.revision())
        self.assertEqual([], b.chat())


class TestArchivalCapacity(Base):
    """X13²R: complete 169,000-character messages, through HTTP, storage, checkpoint and restore."""

    def test_full_capacity_round_trip(self):
        from asky.server import serve
        httpd = serve(self.dir / "srv", 0, "2026-11-25")
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{httpd.server_address[1]}"
            text = ("Line of a long instruction. " * 7000)[:C.ARCHIVE_CAPACITY_CHARS - 5] + " END."
            self.assertEqual(C.ARCHIVE_CAPACITY_CHARS, len(text))

            def post(path, body):
                req = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST",
                                             headers={"X-ASKY": "1", "content-type": "application/json"})
                try:
                    with urllib.request.urlopen(req, timeout=30) as r:
                        return r.status, json.loads(r.read())
                except urllib.error.HTTPError as e:
                    return e.code, json.loads(e.read())
            code, d = post("/api/ask", {"client_id": "capacity-001", "text": text})
            self.assertEqual(200, code)
            code, d2 = post("/api/ask", {"client_id": "capacity-001", "text": text})
            self.assertTrue(d2["duplicate"])
            code, d3 = post("/api/ask", {"client_id": "capacity-001", "text": text + "!"})
            self.assertEqual(409, code)
            code, d4 = post("/api/ask", {"client_id": "capacity-002", "text": text + "x"})
            self.assertEqual(400, code)
            self.assertIn("169,000", d4["error"])
            with urllib.request.urlopen(base + "/api/chat", timeout=30) as r:
                stored = json.loads(r.read())["turns"]
            self.assertEqual(text, stored[0]["text"])
            with urllib.request.urlopen(base + "/api/checkpoint", timeout=30) as r:
                cp = r.read()
        finally:
            httpd.shutdown()
            httpd.server_close()
        other = self.ws("restored")
        self.assertTrue(other.resume(cp)["verified"])
        self.assertEqual(text, other.chat()[0]["text"])

    def test_sixteen_thousand_characters(self):
        w = self.ws()
        text = "x" * 16_000
        self.ex(w, "sixteen-k-01", text)
        self.assertEqual(16_000, len(w.chat()[0]["text"]))


class TestCheckpointBytes(Base):
    """Defect: the browser re-serialized checkpoints, turning 1794992400.0 into 1794992400 (receipt 9fe47ab57da94153)."""

    def export_with_timestamps(self):
        from asky.synthetic import _linear
        conv = _linear("ts", "Timestamps", [("user", "Please check integral time.", None),
                                            ("assistant", "Done.", None)])
        conv["mapping"]["ts-n1"]["message"]["create_time"] = 1794992400.0     # integral float
        conv["mapping"]["ts-n2"]["message"]["create_time"] = 1794992400.25    # fractional
        p = self.dir / "ts.json"
        p.write_text(json.dumps([conv]), encoding="utf-8")
        return p

    @staticmethod
    def js_roundtrip(raw: bytes) -> bytes:
        """What JSON.parse + JSON.stringify does to whole-number floats."""
        def fix(v):
            if isinstance(v, float) and v.is_integer():
                return int(v)
            if isinstance(v, dict):
                return {k: fix(x) for k, x in v.items()}
            if isinstance(v, list):
                return [fix(x) for x in v]
            return v
        return json.dumps(fix(json.loads(raw)), separators=(",", ":"), ensure_ascii=False).encode()

    def test_exact_server_bytes_verify_and_reserialized_bytes_do_not(self):
        a = self.ws("a")
        a.import_export(self.export_with_timestamps(), True)
        raw = json.dumps(a.checkpoint(record=True), ensure_ascii=False).encode()  # what the server sends
        self.assertIn(b"1794992400.0", raw)
        self.assertIn(b"1794992400.25", raw)
        self.assertTrue(a.resume(raw, preview=True)["backup_verified"])
        with self.assertRaises(AskyError):         # digest validation is NOT weakened
            self.ws("b").resume(self.js_roundtrip(raw))
        c = self.ws("c")
        self.assertTrue(c.resume(raw)["verified"])
        stamps = sorted(m["timestamp"] for m in c.checkpoint()["body"]["messages"])
        self.assertEqual([1794992400.0, 1794992400.25], stamps)

    def test_download_endpoint_bytes_round_trip(self):
        from asky.server import serve
        httpd = serve(self.dir / "srv", 0, "2026-11-25")
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{httpd.server_address[1]}"
            body = self.export_with_timestamps().read_bytes()
            req = urllib.request.Request(base + "/api/import?synthetic=1", data=body, method="POST", headers={"X-ASKY": "1"})
            urllib.request.urlopen(req, timeout=30).read()
            with urllib.request.urlopen(base + "/api/checkpoint?record=1", timeout=30) as r:
                downloaded = r.read()
            req = urllib.request.Request(base + "/api/resume?mode=preview", data=downloaded, method="POST", headers={"X-ASKY": "1"})
            with urllib.request.urlopen(req, timeout=30) as r:
                plan = json.loads(r.read())
            self.assertTrue(plan["backup_verified"])
        finally:
            httpd.shutdown()
            httpd.server_close()


class TestResources(Base):
    def test_connections_are_closed(self):
        w = self.ws()
        w.import_demo()
        self.ex(w, "resource-01", "what's unfinished?")
        w.remember("a")
        w.recover("2026-11-25")
        w.resume(json.dumps(w.checkpoint(record=True)), preview=True)
        moved = w.db.with_name("moved.sqlite3")
        os.replace(w.db, moved)          # fails on Windows if any connection is still open
        os.replace(moved, w.db)

    def test_busy_database_is_reported_as_retryable(self):
        w = self.ws()
        old = C.BUSY_TIMEOUT_MS
        C.BUSY_TIMEOUT_MS = 200
        hold = sqlite3.connect(w.db, isolation_level=None)
        try:
            hold.execute("BEGIN IMMEDIATE")
            with self.assertRaises(C.Busy):
                w.remember("blocked for now")
        finally:
            hold.execute("ROLLBACK")
            hold.close()
            C.BUSY_TIMEOUT_MS = old
        self.assertEqual("blocked for now", w.remember("blocked for now")["text"])  # recovers afterwards


if __name__ == "__main__":
    unittest.main()
