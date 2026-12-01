from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .core import AskyError, Workspace


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="asky", description="ASKY: synthetic-data recovery demo (local only)")
    p.add_argument("--data", default="data", help="workspace data directory (default ./data)")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve"); s.add_argument("--port", type=int, default=8765)
    s.add_argument("--as-of", default=None, help="fixed ISO date for repeatable demos")
    sub.add_parser("demo", help="import bundled synthetic export and print proposals")
    g = sub.add_parser("gen-fixture"); g.add_argument("out")
    i = sub.add_parser("import"); i.add_argument("path"); i.add_argument("--declare-synthetic", action="store_true")
    q = sub.add_parser("search"); q.add_argument("query"); q.add_argument("--limit", type=int, default=25)
    r = sub.add_parser("recover"); r.add_argument("--as-of", default=None)
    c = sub.add_parser("checkpoint"); c.add_argument("out")
    z = sub.add_parser("resume"); z.add_argument("path")
    a = p.parse_args(argv)
    try:
        if a.cmd == "gen-fixture":
            from .synthetic import write_fixture
            print(write_fixture(a.out)); return 0
        if a.cmd == "serve":
            from .server import serve
            httpd = serve(a.data, a.port, a.as_of)
            print(f"ASKY running at http://127.0.0.1:{a.port}/  (Ctrl+C to stop)", flush=True)
            try:
                httpd.serve_forever()
            except KeyboardInterrupt:
                pass
            return 0
        ws = Workspace(a.data)
        if a.cmd == "demo":
            print(json.dumps(ws.import_demo()))
            for pr in ws.proposals("2026-11-25"):
                print(f'[{pr["priority"]}] {pr["kind"]}: {pr["title"]}')
            return 0
        if a.cmd == "import":
            out = ws.import_export(a.path, a.declare_synthetic)
        elif a.cmd == "search":
            out = ws.search(a.query, a.limit)
        elif a.cmd == "recover":
            out = ws.recover(a.as_of)
        elif a.cmd == "checkpoint":
            Path(a.out).write_text(json.dumps(ws.checkpoint(), indent=1), encoding="utf-8")
            out = {"written": a.out}
        else:
            out = ws.resume(Path(a.path).read_bytes())
        print(json.dumps(out, indent=2, ensure_ascii=False))
        return 0
    except (AskyError, OSError) as exc:
        print(json.dumps({"error": type(exc).__name__, "message": str(exc)}), file=sys.stderr)
        return 2
