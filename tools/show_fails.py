"""Write failing browser checks from .test_tmp/ui-results.json to .test_tmp/ui-fails.txt."""
import json
from pathlib import Path

T = Path(__file__).resolve().parent.parent / ".test_tmp"
d = json.loads((T / "ui-results.json").read_text(encoding="utf-8"))
lines = [f'{d["utc"]} {d["passed"]}/{d["total"]}'] + [f'FAIL {r["name"]} :: {r["detail"]}' for r in d["results"] if not r["ok"]]
(T / "ui-fails.txt").write_text("\n".join(lines), encoding="utf-8")
