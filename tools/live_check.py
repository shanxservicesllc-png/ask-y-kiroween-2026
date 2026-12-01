"""End-to-end smoke check over real HTTP.

python tools/live_check.py          start a private in-process server on an OS-assigned port (port 0)
python tools/live_check.py URL      check an already running server you own, e.g. http://127.0.0.1:18765
"""
import json
import shutil
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))


def run(base: str) -> bool:
    def call(path, method="GET", body=None, headers=None):
        req = urllib.request.Request(base + path, data=body, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    H = {"X-ASKY": "1"}
    checks = []

    def check(name, ok, detail=""):
        checks.append(ok)
        print(("PASS " if ok else "FAIL ") + name + (f" ({detail})" if detail else ""))

    print("target", base)
    check("index 200", call("/")[0] == 200)
    check("POST without X-ASKY is 403", call("/api/demo", "POST", b"")[0] == 403)
    d = json.loads(call("/api/demo", "POST", b"", H)[1])
    check("synthetic demo imported", d["messages"] == 17, f'{d["messages"]} messages')
    check("repeat import idempotent", json.loads(call("/api/demo", "POST", b"", H)[1])["already_indexed"] is True)
    state = json.loads(call("/api/state")[1])
    kinds = [p["kind"] for p in state["proposals"]]
    check("proposals ranked, conflict first", kinds[0] == "CONFLICT", ",".join(kinds))
    check("no proposal auto-executes", all(not p["auto_execute"] for p in state["proposals"]))
    check("commander disabled", state["commander"]["enabled"] is False)
    check("verified_count is 0", state["recovery"]["verified_count"] == 0)
    hits = json.loads(call("/api/search?q=landing")[1])
    check("search returns cited hits", hits["count"] > 0 and all(h["source_ref"] for h in hits["hits"]), str(hits["count"]))
    inj = json.loads(call("/api/search?q=ignore%20previous")[1])["hits"]
    check("injection flagged as data", inj and inj[0]["injection_suspected"])
    check("secret redacted", b"SYNTHETIC-FAKE-TOKEN-123" not in call("/api/search?q=token")[1])
    pid = state["proposals"][0]["id"]
    r = json.loads(call("/api/confirm", "POST", json.dumps({"proposal_id": pid, "decision": "CONFIRMED"}).encode(), H)[1])
    check("confirm records, executes nothing", r["executed"] is False)
    cp = call("/api/checkpoint")[1]
    check("checkpoint resume accepted", call("/api/resume", "POST", cp, H)[0] == 200)
    bad = json.loads(cp); bad["body"]["confirmations"] = []
    check("tampered checkpoint rejected", call("/api/resume", "POST", json.dumps(bad).encode(), H)[0] == 400)
    check("invalid import rejected", call("/api/import", "POST", b"garbage", H)[0] == 400)
    print(f"{sum(checks)}/{len(checks)} checks passed")
    return all(checks)


def main() -> int:
    if len(sys.argv) > 1:
        return 0 if run(sys.argv[1].rstrip("/")) else 1
    from asky.server import serve
    tmp_root = ROOT / ".test_tmp"
    tmp_root.mkdir(exist_ok=True)
    tmp = Path(tempfile.mkdtemp(dir=tmp_root))
    httpd = serve(tmp / "ws", 0, "2026-11-25")  # port 0: OS picks a free loopback port
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        host, port = httpd.server_address[:2]
        return 0 if run(f"http://{host}:{port}") else 1
    finally:
        httpd.shutdown()
        httpd.server_close()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
