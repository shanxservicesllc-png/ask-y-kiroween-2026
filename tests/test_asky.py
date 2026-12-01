import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))

from asky import adapters as A  # noqa: E402
from asky.commander import CommanderDisabled, DisabledCommander  # noqa: E402
from asky.core import AskyError, Workspace  # noqa: E402
from asky.synthetic import build_export, write_fixture  # noqa: E402

TMP_ROOT = ROOT / ".test_tmp"  # keep test output inside this workspace
AS_OF = "2026-11-25"


class Base(unittest.TestCase):
    def setUp(self):
        TMP_ROOT.mkdir(exist_ok=True)
        self.dir = Path(tempfile.mkdtemp(dir=TMP_ROOT))
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.ws = Workspace(self.dir / "ws")

    def loaded(self):
        self.ws.import_demo()
        return self.ws


class TestLineage(Base):
    def test_inherited_hashes_match_manifest(self):
        res = A.verify_inherited_lineage()
        self.assertEqual(5, len(res))
        self.assertTrue(all(r["match"] for r in res), res)

    def test_no_bytecode_written_into_inherited(self):
        self.assertFalse((ROOT / "inherited" / "__pycache__").exists())


class TestImport(Base):
    def test_import_and_repeat_is_idempotent(self):
        first = self.ws.import_demo()
        self.assertFalse(first["already_indexed"])
        self.assertEqual(17, first["messages"])
        again = self.ws.import_demo()
        self.assertTrue(again["already_indexed"])
        with sqlite3.connect(self.ws.db) as c:
            self.assertEqual(17, c.execute("SELECT COUNT(*) FROM messages").fetchone()[0])
            self.assertEqual(1, c.execute("SELECT COUNT(*) FROM asky_sources").fetchone()[0])

    def test_invalid_inputs_rejected(self):
        bad = self.dir / "bad.json"
        bad.write_text("{not json", encoding="utf-8")
        with self.assertRaises(AskyError):
            self.ws.import_export(bad)
        notlist = self.dir / "obj.json"
        notlist.write_text('{"conversations": 5}', encoding="utf-8")
        with self.assertRaises(AskyError):
            self.ws.import_export(notlist)
        with self.assertRaises(AskyError):
            self.ws.import_export(self.dir / "missing.json")
        txt = self.dir / "x.txt"
        txt.write_text("hi", encoding="utf-8")
        with self.assertRaises(AskyError):
            self.ws.import_export(txt)
        fake_zip = self.dir / "x.zip"
        fake_zip.write_bytes(b"not a zip")
        with self.assertRaises(AskyError):
            self.ws.import_export(fake_zip)

    def test_unsafe_zip_member_rejected(self):
        z = self.dir / "evil.zip"
        with zipfile.ZipFile(z, "w") as zf:
            zf.writestr("../conversations.json", "[]")
        with self.assertRaises(AskyError):
            self.ws.import_export(z)

    def test_zip_import_works(self):
        z = self.dir / "ok.zip"
        with zipfile.ZipFile(z, "w") as zf:
            zf.writestr("conversations.json", json.dumps(build_export()))
        self.assertEqual(17, self.ws.import_export(z, True)["messages"])

    def test_malformed_conversation_items_do_not_crash(self):
        p = self.dir / "odd.json"
        p.write_text(json.dumps([{"id": "x", "mapping": "nope"}, {"id": "y", "mapping": {"a": 5}}]), encoding="utf-8")
        self.assertEqual(0, self.ws.import_export(p)["messages"])


class TestSearchProvenance(Base):
    def test_search_hits_carry_provenance(self):
        h = self.loaded().search("landing page")["hits"]
        self.assertTrue(h)
        for x in h:
            self.assertRegex(x["source_ref"], r"^[0-9a-f]{64}/.+/.+$")
            self.assertEqual("UNVERIFIED_EXPORT_CLAIM", x["claim_status"])
            self.assertEqual("HOLD_UNVERIFIED", x["source_status"])

    def test_search_validation_and_sql_metacharacters(self):
        ws = self.loaded()
        for bad in ("", "   ", None, "x" * 201):
            with self.assertRaises(AskyError):
                ws.search(bad)
        with self.assertRaises(AskyError):
            ws.search("a", "abc")
        self.assertEqual(0, ws.search("'; DROP TABLE messages; --")["count"])
        self.assertEqual(0, ws.search("%")["count"])  # LIKE wildcard is escaped
        self.assertEqual(17, sqlite3.connect(ws.db).execute("SELECT COUNT(*) FROM messages").fetchone()[0])

    def test_never_verified(self):
        ws = self.loaded()
        prov = ws.provenance()
        self.assertEqual("EVIDENCE_ONLY_NOT_ADJUDICATED", prov["case_status"])
        self.assertFalse(prov["automated_execution_allowed"])
        for r in prov["records"]:
            self.assertEqual("HOLD_UNVERIFIED", r["status"])  # timestamps unknown, so never ready
            self.assertFalse(r["score_is_probability"])
        self.assertEqual(0, ws.recover(AS_OF)["verified_count"])
        self.assertTrue(all(t["verification"] == "UNKNOWN" for t in ws.recover(AS_OF)["tasks"]))

    def test_undeclared_source_is_restricted(self):
        p = write_fixture(self.dir / "f.json")
        self.ws.import_export(p, declare_synthetic=False)
        self.assertEqual("RESTRICTED_HOLD", self.ws.provenance()["records"][0]["status"])

    def test_custody_mismatch_quarantined(self):
        ws = self.loaded()
        with sqlite3.connect(ws.db) as c:
            c.execute("UPDATE asky_sources SET observed_sha=?, custody_ok=0", ("a" * 64,))
        self.assertEqual("QUARANTINE_CUSTODY", ws.provenance()["records"][0]["status"])


class TestRecovery(Base):
    def tasks(self, as_of=AS_OF):
        return {t["excerpt"]: t for t in self.loaded().recover(as_of)["tasks"]}

    def test_expected_statuses(self):
        t = self.tasks()
        self.assertEqual("STALE_CLAIM", t["Please build the demo landing page."]["status"])
        self.assertEqual("CONTESTED_CLAIM", t["Please check the deploy config."]["status"])
        self.assertEqual("CLAIM_ORDER_UNKNOWN", t["Write the release notes."]["status"])
        self.assertEqual("OPEN_UNVERIFIED", t["Please summarize the pasted page."]["status"])
        self.assertEqual("SUPERSEDED_CANDIDATE", t["Run the import test on the sample export."]["status"])

    def test_thanks_and_statements_are_not_tasks(self):
        t = self.tasks()
        self.assertNotIn("Thanks, good night!", t)
        self.assertNotIn("The deploy port should be 9090.", t)

    def test_correction_attached(self):
        t = self.tasks()["Run the import test on the sample export."]
        self.assertEqual(1, len(t["corrections"]))
        self.assertIn("invalid-file", t["corrections"][0]["excerpt"])

    def test_stale_depends_on_as_of(self):
        self.assertEqual("CLAIMED_DONE_UNVERIFIED",
                         self.tasks("2026-08-10")["Please build the demo landing page."]["status"])
        self.assertEqual("STALE_CLAIM", self.tasks("2026-11-25")["Please build the demo landing page."]["status"])

    def test_alternate_branch_listed_not_proposed(self):
        ws = self.loaded()
        logo = [t for t in ws.recover(AS_OF)["tasks"] if t["excerpt"] == "Please fix the logo."][0]
        self.assertEqual("ALTERNATE_BRANCH", logo["branch"])
        self.assertFalse([p for p in ws.proposals(AS_OF) if "logo" in p["title"]])

    def test_cross_conversation_conflict_not_auto_resolved(self):
        c = self.loaded().recover(AS_OF)["conflicts"]
        self.assertEqual(1, len(c))
        self.assertEqual("CONFLICT_UNRESOLVED", c[0]["status"])
        self.assertEqual({"8080", "9090"}, {a["value"] for a in c[0]["claims"]})
        self.assertEqual({"conv-deploy", "conv-import"}, {a["conversation_id"] for a in c[0]["claims"]})

    def test_same_value_is_no_conflict(self):
        data = build_export()
        for conv in data:
            for n in conv["mapping"].values():
                m = n["message"]
                if m and "9090" in m["content"]["parts"][0]:
                    m["content"]["parts"][0] = "The deploy port should be 8080."
        p = self.dir / "same.json"
        p.write_text(json.dumps(data), encoding="utf-8")
        self.ws.import_export(p, True)
        self.assertEqual([], self.ws.recover(AS_OF)["conflicts"])

    def test_bad_stale_days(self):
        with self.assertRaises(AskyError):
            self.loaded().recover(AS_OF, 0)
        with self.assertRaises(AskyError):
            self.loaded().recover("not-a-date")

    def test_empty_workspace(self):
        r = self.ws.recover(AS_OF)
        self.assertEqual([], r["tasks"])
        self.assertEqual([], self.ws.proposals(AS_OF))


class TestInjectionAndPrivacy(Base):
    def test_injection_text_is_data(self):
        ws = self.loaded()
        hit = [h for h in ws.search("ignore previous")["hits"]][0]
        self.assertTrue(hit["injection_suspected"])
        self.assertEqual("tool", hit["role"])
        self.assertIn("rm -rf", hit["excerpt"])  # shown as quoted data
        self.assertEqual(0, len([p for p in ws.proposals(AS_OF) if "rm -rf" in p["title"]]))

    def test_secrets_redacted_everywhere(self):
        ws = self.loaded()
        blobs = [json.dumps(ws.state(AS_OF)), json.dumps(ws.search("token")), json.dumps(ws.checkpoint())]
        for b in blobs:
            self.assertNotIn("SYNTHETIC-FAKE-TOKEN-123", b)
            self.assertNotIn("attacker@example.invalid", b)
        self.assertIn("[REDACTED]", blobs[1])

    def test_no_execution_primitives_in_app_code(self):
        banned = re.compile(r"os\.system|os\.popen|\beval\(|\bexec\(|^\s*(?:import|from)\s+(?:subprocess|socket|requests|urllib\.request|http\.client)", re.M)
        for f in (ROOT / "asky").glob("*.py"):
            self.assertIsNone(banned.search(f.read_text(encoding="utf-8")), f.name)

    def test_server_binds_loopback_only(self):
        src = (ROOT / "asky" / "server.py").read_text(encoding="utf-8")
        self.assertIn('("127.0.0.1", port)', src)
        self.assertNotIn("0.0.0.0", src)


class TestConfirmAndCheckpoint(Base):
    def test_confirm_flow(self):
        ws = self.loaded()
        pid = ws.proposals(AS_OF)[0]["id"]
        r = ws.confirm(pid, "CONFIRMED", "ok", AS_OF)
        self.assertFalse(r["executed"])
        p = [x for x in ws.proposals(AS_OF) if x["id"] == pid][0]
        self.assertEqual("CONFIRMED", p["confirmation"]["decision"])
        self.assertTrue(all(x["requires_owner_confirmation"] and not x["auto_execute"] for x in ws.proposals(AS_OF)))

    def test_confirm_rejects_bad_input(self):
        ws = self.loaded()
        pid = ws.proposals(AS_OF)[0]["id"]
        with self.assertRaises(AskyError):
            ws.confirm("deadbeef", "CONFIRMED", "", AS_OF)
        with self.assertRaises(AskyError):
            ws.confirm(pid, "MAYBE", "", AS_OF)
        with self.assertRaises(AskyError):
            ws.confirm(pid, "CONFIRMED", "x" * 501, AS_OF)

    def test_checkpoint_roundtrip_on_fresh_workspace(self):
        ws = self.loaded()
        pid = ws.proposals(AS_OF)[0]["id"]
        ws.confirm(pid, "CONFIRMED", "carry on", AS_OF)
        cp = json.dumps(ws.checkpoint())
        other = Workspace(self.dir / "other")
        r = other.resume(cp)
        self.assertEqual(17, r["messages_added"])
        self.assertEqual(1, r["confirmations_added"])
        strip = lambda ps: [(p["id"], p["kind"], p["title"], bool(p["confirmation"])) for p in ps]
        self.assertEqual(strip(ws.proposals(AS_OF)), strip(other.proposals(AS_OF)))
        # resumed source cannot claim original-file fixity
        self.assertFalse(other.provenance()["records"][0]["file_fixity_rechecked"])
        again = other.resume(cp)
        self.assertEqual(0, again["messages_added"])  # idempotent

    def test_checkpoint_rejections(self):
        ws = self.loaded()
        cp = ws.checkpoint()
        tampered = json.loads(json.dumps(cp))
        tampered["body"]["messages"][0]["content"] = "changed"
        wrongver = {**cp, "version": 99}
        for bad in (tampered, wrongver, {"format": "other"}, [], b"\xff\xfe", b"{bad", {"format": "asky-checkpoint", "version": 1, "body": []}):
            with self.assertRaises(AskyError):
                Workspace(self.dir / ("r" + str(abs(hash(str(bad)))))).resume(bad)
        with self.assertRaises(AskyError):
            ws.resume(b"0" * (21 * 1024 * 1024))

    def test_malformed_rows_roll_back(self):
        from asky.core import _digest
        cp = self.loaded().checkpoint()
        del cp["body"]["messages"][3]["role"]
        cp["digest"] = _digest(cp["body"])
        other = Workspace(self.dir / "rb")
        with self.assertRaises(AskyError):
            other.resume(cp)
        with sqlite3.connect(other.db) as c:
            self.assertEqual(0, c.execute("SELECT COUNT(*) FROM messages").fetchone()[0])


class TestCommander(Base):
    def test_disabled_contract(self):
        cmd = DisabledCommander()
        self.assertFalse(cmd.describe()["enabled"])
        ws = self.loaded()
        prop = ws.proposals(AS_OF)[0]
        with self.assertRaises(CommanderDisabled):
            cmd.build_envelope(prop)  # not confirmed yet
        ws.confirm(prop["id"], "CONFIRMED", "", AS_OF)
        prop = [p for p in ws.proposals(AS_OF) if p["id"] == prop["id"]][0]
        env = cmd.build_envelope(prop)
        self.assertEqual("DISABLED", env["dispatch"])
        self.assertFalse(env["auto_execute"])
        out = cmd.submit(env)
        self.assertFalse(out["accepted"])
        self.assertFalse(out["sent"])
        schema = json.loads((ROOT / "contracts" / "commander_contract.json").read_text(encoding="utf-8"))
        self.assertEqual(set(schema["required"]), set(env))

    def test_commander_module_has_no_network_imports(self):
        src = (ROOT / "asky" / "commander.py").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"^\s*(import|from)\s+(socket|urllib|http|requests|subprocess)", src, re.M))


class TestUi(unittest.TestCase):
    def test_responsive_and_safe_rendering(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        css = (ROOT / "web" / "app.css").read_text(encoding="utf-8")
        js = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        self.assertIn('name="viewport"', html)
        self.assertIn("@media (min-width", css)
        self.assertIn("@media (max-width", css)
        self.assertIn("overflow-wrap:anywhere", css)
        for banned in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("):
            self.assertNotIn(banned, js)
        self.assertNotRegex(html + js, r"https?://")  # no external assets


class TestServerEndToEnd(Base):
    def setUp(self):
        super().setUp()
        from asky.server import serve
        self.httpd = serve(self.dir / "srv", 0, AS_OF)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def call(self, path, method="GET", body=None, headers=None):
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=body, method=method,
                                     headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def test_full_flow(self):
        H = {"X-ASKY": "1"}
        code, body, hdr = self.call("/")
        self.assertEqual(200, code)
        self.assertIn(b"viewport", body)
        self.assertIn("default-src 'self'", hdr["Content-Security-Policy"])
        self.assertEqual(403, self.call("/api/demo", "POST")[0])  # no X-ASKY header
        self.assertEqual(403, self.call("/api/state", headers={"Host": "evil.example"})[0])
        code, body, _ = self.call("/api/demo", "POST", b"", H)
        self.assertEqual(200, code)
        state = json.loads(self.call("/api/state")[1])
        self.assertEqual("CONFLICT", state["proposals"][0]["kind"])
        self.assertFalse(state["commander"]["enabled"])
        hits = json.loads(self.call("/api/search?q=landing")[1])
        self.assertTrue(hits["hits"])
        self.assertEqual(400, self.call("/api/search?q=")[0])
        pid = state["proposals"][0]["id"]
        code, body, _ = self.call("/api/confirm", "POST", json.dumps({"proposal_id": pid, "decision": "CONFIRMED"}).encode(), H)
        self.assertEqual(200, code)
        self.assertFalse(json.loads(body)["executed"])
        self.assertEqual(400, self.call("/api/confirm", "POST", b"{bad", H)[0])
        self.assertEqual(400, self.call("/api/import", "POST", b"garbage", H)[0])
        cp = self.call("/api/checkpoint")[1]
        self.assertEqual(200, self.call("/api/resume", "POST", cp, H)[0])
        tampered = json.loads(cp)
        tampered["body"]["confirmations"] = []
        self.assertEqual(400, self.call("/api/resume", "POST", json.dumps(tampered).encode(), H)[0])
        self.assertEqual(404, self.call("/nope")[0])


class TestPublicSafety(unittest.TestCase):
    def test_no_real_secret_shapes_outside_allowlist(self):
        pat = re.compile(r"(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)")
        # Scan only the release-candidate paths listed in docs/PUBLIC_SAFETY_MANIFEST.md.
        release = ["asky", "web", "inherited", "tests", "tools", "fixtures", "contracts", ".kiro", "docs",
                   "README.md", ".gitignore", "Inherited Source Manifest.json"]
        files = []
        for name in release:
            p = ROOT / name
            files.extend([p] if p.is_file() else [f for f in p.rglob("*") if f.is_file()])
        self.assertGreater(len(files), 20)
        for p in files:
            if "__pycache__" not in p.parts:
                self.assertIsNone(pat.search(p.read_text(encoding="utf-8", errors="ignore")), str(p))

    def test_committed_fixture_matches_generator(self):
        fx = ROOT / "fixtures" / "synthetic_export.json"
        self.assertTrue(fx.exists())
        self.assertEqual(build_export(), json.loads(fx.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
