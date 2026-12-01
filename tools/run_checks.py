"""Run the full acceptance suite; save receipts under .test_tmp/.

python -B tools/run_checks.py LABEL [--ui]

Stages: unit + operational tests, live HTTP check, deterministic voice probe, and (with --ui) the
headless browser test. Writes .test_tmp/LABEL-<stage>.txt and LABEL-summary.json, so results survive
even when the calling terminal cannot display output.

Child output is decoded as UTF-8. (Defect fixed 2026-12-01: decoding with the Windows code page
failed on a curly quote in the browser output, so stdout became None and the runner crashed before
writing the browser receipt and the summary.)
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / ".test_tmp"
ENV = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONDONTWRITEBYTECODE": "1"}


# Windows: run every stage without opening a console window (Node already starts the test server and
# Chrome with windowsHide). Elsewhere this flag does not exist and nothing changes.
HIDE = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}


def run(cmd, name, label, timeout=900, keep=3):
    p = subprocess.run(cmd, cwd=ROOT, capture_output=True, encoding="utf-8", errors="replace", env=ENV, timeout=timeout,
                       stdin=subprocess.DEVNULL, **HIDE)
    text = (p.stdout or "") + (p.stderr or "")
    (OUT / f"{label}-{name}.txt").write_text(text, encoding="utf-8")
    return {"exit": p.returncode, "tail": [line for line in text.splitlines() if line.strip()][-keep:]}


def main() -> int:
    label = sys.argv[1] if len(sys.argv) > 1 else "run"
    OUT.mkdir(exist_ok=True)
    s = {"utc": datetime.now(timezone.utc).isoformat(), "python": sys.version.split()[0],
         "unit": run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-v"], "unit", label),
         "live": run([sys.executable, "-B", "tools/live_check.py"], "live", label),
         "voice_probe": run(["node", "tools/voice_probe.cjs"], "voice", label, timeout=120, keep=1)}
    if "--ui" in sys.argv[2:]:
        s["ui"] = run(["node", "tools/ui_check.cjs"], "ui", label)
    s["finished_utc"] = datetime.now(timezone.utc).isoformat()
    (OUT / f"{label}-summary.json").write_text(json.dumps(s, indent=1), encoding="utf-8")
    print(json.dumps(s))
    return 0 if all(v["exit"] == 0 for v in s.values() if isinstance(v, dict)) else 1


if __name__ == "__main__":
    sys.exit(main())
