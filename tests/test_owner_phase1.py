"""Regression tests for Owner X's Phase 1 physical-test corrections and the theme addendum.

Browser behaviour is covered by tools/ui_check.cjs (sections "owner: …" and "addendum: …") and the
deterministic playback/recognition probe tools/voice_probe.cjs. These tests lock down the source
and server facts those depend on.
"""
import json
import re
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))

from asky import assistant  # noqa: E402
from asky.core import Workspace  # noqa: E402

COMPONENTS = {  # file → the API it must define (docs/SHANX_COMPONENTS.md)
    "shanx/state.js": ["ShanX.createBus", "ShanX.voiceBus", "ShanX.RECOGNITION_ACTIVE"],
    "shanx/recognition.js": ["ShanX.createRecognition", "ShanX.createNormalizer"],
    "shanx/playback.js": ["ShanX.createPlayback", "toggle", "seek", "skip", "setRate"],
    "shanx/voices.js": ["ShanX.createVoices", "unavailable"],
    "shanx/player.js": ["ShanX.mountPlayer"],
    "shanx/orb.js": ["ShanX.mountOrb", "ShanX.placeOrb"],
    "shanx/themes.js": ["ShanX.createThemes"],
    "shanx/cues.js": ["ShanX.createCues"],
}


def read(rel):
    return (WEB / rel).read_text(encoding="utf-8")


class TestSourceFacts(unittest.TestCase):
    def test_composer_has_no_length_cap(self):
        html = read("index.html")
        tag = re.search(r"<textarea[^>]*id=\"question\"[^>]*>", html).group(0)
        self.assertNotIn("maxlength", tag)

    def test_single_orb_no_floating_controls(self):
        html = read("index.html")
        self.assertEqual(1, html.count('id="voice-orb"'))
        self.assertNotIn("speech-dock", html)
        self.assertNotIn('class="voice-orb"', html)
        self.assertIn('id="orb-slot-wide"', html)
        self.assertIn('id="orb-slot-narrow"', html)
        self.assertIn('id="player-slot"', html)

    def test_no_speech_truncation(self):
        for rel in ["voice.js", "app.js"] + list(COMPONENTS):
            self.assertNotRegex(read(rel), r"slice\(0,\s*3500\)", rel)
        a = assistant._answer("x", "t", "s" * 5000)
        self.assertEqual(5000, len(a["speech"]))

    def test_branding_and_attribution(self):
        html = read("index.html")
        for s in ("A ShanX Experience", "By ShanX Services LLC · Built with Kiro",
                  "Ask Y · A ShanX Experience · By ShanX Services LLC · Built with Kiro", "Pick up where"):
            self.assertIn(s, html)

    def test_components_define_their_api_and_are_safe(self):
        for rel, names in COMPONENTS.items():
            src = read(rel)
            for n in names:
                self.assertIn(n, src, f"{rel} missing {n}")
        for p in WEB.rglob("*.js"):
            src = p.read_text(encoding="utf-8")
            for banned in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("):
                self.assertNotIn(banned, src, f"{p.name} uses {banned}")
            self.assertIsNone(re.search(r"fetch\(\s*[\"']https?://", src), f"{p.name} fetches a remote URL")

    def test_speech_never_uses_an_unspecified_voice(self):
        # White probe 4dbb635e02ab4c89: an utterance without a voice lets the browser pick its default,
        # which may be online. Every utterance must carry an explicitly resolved voice.
        src = read("shanx/playback.js")
        self.assertIn("if (!r.voice) { end(sess,", src)
        self.assertIn("u.voice = r.voice;", src)
        self.assertNotIn("u.lang = navigator.language", src)
        voices = read("shanx/voices.js")
        self.assertIn("v.localService === true", voices)
        self.assertNotIn("localService !== false && ", voices)

    def test_recognition_has_no_timeout_and_no_submit(self):
        src = read("shanx/recognition.js")
        self.assertNotIn("setTimeout", src)
        for word in ("submit(", "fetch(", "/api/ask"):
            self.assertNotIn(word, src)

    def test_notice_classes_do_not_collide_with_panel(self):
        # Root cause of the oversized listening display: notice type "info" matched the panel's .info.
        app = read("app.js")
        self.assertIn('" notice-info"', app)
        self.assertNotRegex(app, r"\"notice\"\s*\+\s*\(type === \"info\" \? \" info\"")

    def test_classic_theme_has_no_overrides(self):
        css = read("shanx/shanx-themes.css")
        body = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        for block in re.findall(r"([^{}]+)\{", body):
            sel = block.strip()
            if not sel or sel.startswith(("@", "0%", "60%", "100%", "from", "to")) or re.match(r"^[\d%,\s]+$", sel):
                continue
            for part in sel.split(","):
                part = part.strip()
                self.assertTrue(part.startswith('html[data-theme="kiroween"]') or part == ".theme-only-kiroween", part)
        self.assertNotIn("url(http", css)

    def test_physical_acceptance_corrections_in_source(self):
        # Owner X physical acceptance, Dec 1 (corrections 2, 5, 10, 11, 12); behaviour is in ui_sections_physical.cjs.
        html, app = read("index.html"), read("app.js")
        self.assertIn('id="draft-clear"', html)
        self.assertRegex(html, r'<button type="button" class="sx-voice-status" id="orb-label"')
        self.assertIn('orbLabel.addEventListener("click", orbAction)', app)
        self.assertIn('if (returned) setView("ask");', app)
        self.assertIn('startIn: "downloads"', app)
        self.assertIn("inp.click();", app)                                    # standard chooser fallback
        self.assertNotIn("cp.created_utc.slice(0, 19)", app)                  # file name no longer UTC
        self.assertIn("localStamp(created)", app)
        runner = (ROOT / "tools" / "run_checks.py").read_text(encoding="utf-8")
        self.assertIn("CREATE_NO_WINDOW", runner)

    def test_owner_facing_times_are_local(self):
        from datetime import datetime, timezone
        iso = "2026-11-18T03:30:00Z"
        local = datetime(2026, 11, 18, 3, 30, tzinfo=timezone.utc).astimezone()
        self.assertEqual(local.strftime("%Y-%m-%d"), assistant._local_date(iso))
        self.assertTrue(assistant._local_time(iso).startswith(local.strftime("%Y-%m-%d %H:%M")))
        self.assertNotIn("T03:30", assistant._local_time(iso))
        self.assertEqual("2026-11-25", assistant._local_date("2026-11-25"))   # date only: unchanged
        self.assertEqual("Date unknown", assistant._local_date(None, "Date unknown"))
        self.assertEqual("time unknown", assistant._local_time(None))

    def test_theme_component_falls_back(self):
        src = read("shanx/themes.js")
        self.assertIn("valid(id) ? id : fallback", src)


class TestServer(unittest.TestCase):
    def setUp(self):
        tmp = ROOT / ".test_tmp"
        tmp.mkdir(exist_ok=True)
        self.dir = Path(tempfile.mkdtemp(dir=tmp, prefix="owner-"))
        self.addCleanup(lambda: shutil.rmtree(self.dir))

    def test_connectivity_is_separate_and_truthful(self):
        ws = Workspace(self.dir / "w")
        c = assistant.connectivity(ws)
        self.assertTrue(c["app"]["connected"])
        self.assertFalse(c["history"]["connected"])
        self.assertFalse(c["reasoning"]["connected"])
        self.assertIsNone(c["reasoning"]["provider"])
        self.assertFalse(c["x13"]["connected"])
        ws.import_demo()
        self.assertEqual(6, assistant.connectivity(ws)["history"]["conversations"])

    def test_components_are_served_and_status_reports_connectivity(self):
        from asky.server import serve
        httpd = serve(self.dir / "srv", 0, "2026-11-25")
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            base = f"http://127.0.0.1:{httpd.server_address[1]}"
            for rel in list(COMPONENTS) + ["shanx/shanx.css", "shanx/shanx-themes.css", "asky-themes.js"]:
                with urllib.request.urlopen(base + "/" + rel, timeout=10) as r:
                    self.assertEqual(200, r.status, rel)
                    self.assertIn("javascript" if rel.endswith(".js") else "css", r.headers["Content-Type"])
            with urllib.request.urlopen(base + "/api/status", timeout=10) as r:
                st = json.loads(r.read())
            self.assertFalse(st["connectivity"]["reasoning"]["connected"])
            with urllib.request.urlopen(base + "/", timeout=10) as r:
                self.assertIn("media-src 'self' blob:", r.headers["Content-Security-Policy"])
        finally:
            httpd.shutdown()
            httpd.server_close()


if __name__ == "__main__":
    unittest.main()
