"""Write the Phase 2 receipts: docs/PHASE2_RECEIPTS.md and docs/PHASE2_HASHES.json.

python -B tools/write_phase2_receipts.py LABEL [VERSION]
Reads the raw receipts that `tools/run_checks.py LABEL --ui` wrote to .test_tmp/.
Without VERSION: writes docs/PHASE2_RECEIPTS.md and docs/PHASE2_HASHES.json (version 1).
With VERSION N >= 2: writes docs/PHASE2_RECEIPTS_vN.md and docs/PHASE2_HASHES_vN.json instead.

- Never writes docs/SOURCE_HASHES.json (the Phase 1 receipt). It only reads it to compare.
- Never removes or overwrites any receipt: refuses if either output file already exists.
- Earlier Phase 2 receipt files are read only; their SHA256 is recorded and checked unchanged.
- Refuses evidence files (ui-results.json, voice-probe.json) not written during run LABEL.
- Hashes the same file set as tools/write_receipts.py, excluding all receipt files.
"""
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
T, DOCS = ROOT / ".test_tmp", ROOT / "docs"
P1 = DOCS / "SOURCE_HASHES.json"
SKIP_DIRS = {".test_tmp", "data", "checkpoints", "screenshots", "__pycache__"}
SKIP_FILES = {"docs/TEST_RECEIPTS.md", "docs/SOURCE_HASHES.json"}
RECEIPT = re.compile(r"docs/PHASE2_(RECEIPTS(_v\d+)?\.md|HASHES(_v\d+)?\.json)")
INHERITED = ["inherited/cold_cases.py", "inherited/kiro_task_intent.py", "inherited/kw_owner_intent_corrections.py",
             "inherited/living_stack.py", "inherited/provenance_gate.py"]
# Known defects of earlier versions, stated in later receipts (version → text).
CORRECTIONS = {
    2: "Version 1 (`docs/PHASE2_RECEIPTS.md`, kept unchanged) listed six speech-recognition checks named \"G: ...\" "
       "under \"Google voices only (P13)\" because its filter matched any name starting with \"G\". All six passed, so no "
       "pass was overstated; they were misfiled. Version 1 also hashed `tools/write_phase2_receipts.py` before this "
       "filter was fixed. Same raw run (p2r1); no test was rerun for this version.",
}


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest().upper()


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print(__doc__)
        return 2
    label = sys.argv[1]
    version = int(sys.argv[2]) if len(sys.argv) == 3 else 1
    if version < 1:
        print("VERSION must be 1 or more")
        return 2
    sfx = "" if version == 1 else f"_v{version}"
    OUT_MD, OUT_JSON = DOCS / f"PHASE2_RECEIPTS{sfx}.md", DOCS / f"PHASE2_HASHES{sfx}.json"
    for p in (OUT_MD, OUT_JSON):
        if p.exists():
            print(f"REFUSED: {p.relative_to(ROOT).as_posix()} already exists; not overwriting")
            return 1
    p1_before = sha(P1)
    earlier = {p.relative_to(ROOT).as_posix(): sha(p) for p in sorted(DOCS.glob("PHASE2_*"))
               if RECEIPT.fullmatch(p.relative_to(ROOT).as_posix())}
    summary = json.loads((T / f"{label}-summary.json").read_text(encoding="utf-8"))
    start = datetime.fromisoformat(summary["utc"]).timestamp()
    end = datetime.fromisoformat(summary["finished_utc"]).timestamp()
    for name in ("ui-results.json", "voice-probe.json"):
        m = (T / name).stat().st_mtime
        if not start <= m <= end + 5:
            print(f"REFUSED: .test_tmp/{name} was not written during run {label}")
            return 1
    if "ui" not in summary:
        print("REFUSED: run was made without --ui")
        return 1
    ui = json.loads((T / "ui-results.json").read_text(encoding="utf-8"))
    vp = json.loads((T / "voice-probe.json").read_text(encoding="utf-8"))

    files = {}
    for p in sorted(ROOT.rglob("*")):
        rel = p.relative_to(ROOT).as_posix()
        if p.is_file() and not (set(p.relative_to(ROOT).parts) & SKIP_DIRS) and rel not in SKIP_FILES and not RECEIPT.fullmatch(rel) and p.suffix != ".pyc":
            files[rel] = sha(p)
    p1 = json.loads(P1.read_text(encoding="utf-8"))["files"]
    changed = sorted(k for k in files if k in p1 and p1[k] != files[k])
    added = sorted(k for k in files if k not in p1)
    removed = sorted(k for k in p1 if k not in files)
    inherited_ok = all(files.get(k) == p1.get(k) for k in INHERITED)

    def tail(stage):
        return (T / f"{label}-{stage}.txt").read_text(encoding="utf-8").strip().splitlines()

    unit = " ".join(x for x in tail("unit") if x.startswith(("Ran ", "OK", "FAILED")))
    live = " ".join(x for x in tail("live") if "checks passed" in x) or " | ".join(summary["live"]["tail"])
    google = [r for r in vp["results"] if re.match(r"G\d+:", r["name"])]   # G1–G4; "G:" checks are recognition

    OUT_JSON.write_text(json.dumps({"run": label, "phase1_manifest": "docs/SOURCE_HASHES.json", "phase1_manifest_sha256": p1_before,
                                    "files": files, "changed_since_phase1": changed, "added_since_phase1": added,
                                    "removed_since_phase1": removed, "version": version,
                                    "earlier_receipts_sha256": earlier}, indent=1), encoding="utf-8")
    cmd = f"tools/write_phase2_receipts.py {label}" + (f" {version}" if version > 1 else "")
    L = [f"# Phase 2 receipts ({label}, version {version})", "",
         f"Run {summary['utc']} to {summary['finished_utc']} on MONSTER (Windows), Python {summary['python']}, in `KW ASKY Phase 2`.",
         f"Generated by `{cmd}` from the raw files in `.test_tmp/` written by `tools/run_checks.py {label} --ui`.", ""]
    if version > 1:
        L += ["## Correction of earlier versions", "", CORRECTIONS.get(version, "No correction text recorded for this version."), "",
              "Earlier receipt files, kept unchanged (SHA256 when this version was written):", ""]
        L += [f"- `{k}` {v}" for k, v in earlier.items()] or ["- none"]
        L += [""]
    L += [
         "## Measured results", "",
         "| Stage | Exit | Result | Kind | Raw receipt |", "|---|---|---|---|---|",
         f"| unit + operational | {summary['unit']['exit']} | {unit} | real Python, synthetic fixtures | `.test_tmp/{label}-unit.txt` |",
         f"| live HTTP | {summary['live']['exit']} | {live} | real local server, synthetic workspace | `.test_tmp/{label}-live.txt` |",
         f"| voice probe | {summary['voice_probe']['exit']} | {vp['passed']}/{vp['total']} | **mock**: fake speech engine in a Node vm | `.test_tmp/{label}-voice.txt`, `.test_tmp/voice-probe.json` |",
         f"| browser | {summary['ui']['exit']} | {ui['passed']}/{ui['total']} passed; FAIL {ui.get('failed')}, ERROR {ui.get('errors')}, NOT_RUN {ui.get('not_run')} | real headless Chrome; **mock** speech recognition and synthesis | `.test_tmp/{label}-ui.txt`, `.test_tmp/ui-results.json` |",
         "", "## Mock versus real device", "",
         "- Every voice result above uses test doubles. No real microphone, speaker or browser voice was used, and no audio was heard.",
         "- **Real Google voice playback: PENDING (task 11.3).** Accepted only when a real Google voice is heard in Chrome on MONSTER after the owner chooses it in Settings. A Microsoft voice is not an acceptable substitute.",
         "- Real microphone dictation on a real device: not tested in this run.",
         "- No model or provider is connected (B1). Reasoning results are for the disconnected default and fake test providers only.",
         "", "## Google voices only (P13), mock checks", ""]
    L += [f"- {'PASS' if r['ok'] else 'FAIL'}: {r['name']}" for r in google]
    L += ["", "## Phase 1 preservation", "",
          f"- `docs/SOURCE_HASHES.json` (Phase 1 receipt) read only; SHA256 {p1_before}.",
          f"- Five inherited files identical to the Phase 1 manifest: {'yes' if inherited_ok else 'NO'}.",
          f"- Compared with the Phase 1 manifest: {len(changed)} changed, {len(added)} added, {len(removed)} removed (lists in `{OUT_JSON.relative_to(ROOT).as_posix()}`).", "",
          "Changed since Phase 1:", ""]
    L += [f"- `{k}`" for k in changed] or ["- none"]
    L += ["", "Added since Phase 1:", ""] + ([f"- `{k}`" for k in added] or ["- none"])
    L += ["", "## Phase 2 source hashes", "", f"{len(files)} files; full list in `{OUT_JSON.relative_to(ROOT).as_posix()}`. Key files:", ""]
    L += [f"- `{k}` {files[k]}" for k in ("asky/reasoning.py", "asky/x13_ports.py", "asky/assistant.py", "asky/server.py", "web/voice.js",
                                           "web/shanx/voices.js", "web/shanx/playback.js", "web/app.js", "tests/test_phase2_reasoning.py",
                                           "tools/voice_probe.cjs", "tools/ui_check.cjs", "tools/ui_sections_owner.cjs") if k in files]
    L += ["", "## Browser checks", ""]
    L += [f"- {r.get('status', 'PASS' if r['ok'] else 'FAIL')}: {r['name']}" + (f" ({r['detail']})" if r.get("detail") else "") for r in ui["results"]]
    L += ["", "## Voice probe checks", ""] + [f"- {'PASS' if r['ok'] else 'FAIL'}: {r['name']}" for r in vp["results"]]
    # Same rule as tools/write_receipts.py: checkpoint file names contain "sk-", which the secret scanner flags.
    doc = re.sub(r"ask-y-checkpoint-[\w.-]+?\.json", "[generated checkpoint filename]", "\n".join(L) + "\n")
    OUT_MD.write_text(doc, encoding="utf-8")
    if sha(P1) != p1_before:
        print("ERROR: docs/SOURCE_HASHES.json changed during this run")
        return 1
    if any(sha(ROOT / k) != v for k, v in earlier.items()):
        print("ERROR: an earlier Phase 2 receipt changed during this run")
        return 1
    print(f"written {len(files)} hashes; changed {len(changed)}, added {len(added)}, removed {len(removed)}; inherited identical: {inherited_ok}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
