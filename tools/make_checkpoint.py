"""Create and verify recoverable checkpoints of a project folder.

  python tools/make_checkpoint.py private SOURCE_DIR DEST_DIR
      Complete private rollback. Every file is kept: .git history (if present), .kiro specs,
      steering and hooks, docs, tests, test output, runtime databases and browser-profile
      fixtures. DEST_DIR must not exist yet. Never distribute this output.

  python tools/make_checkpoint.py dist SOURCE_DIR OUT_ZIP
      Distributable source checkpoint. Keeps source, .kiro, docs, tests and prior test
      receipts. Excludes browser profiles, SQLite workspaces, uploads, cookies and login
      stores, test fixture folders, bytecode and .git internals (Git history, if present,
      goes in as a `git bundle` only after the owner reviews it; see --with-git-bundle).
      OUT_ZIP must not exist yet. The script fails if any excluded marker or a real secret
      shape is still found inside the archive.

Both modes:
  * refuse to overwrite an existing checkpoint (exit 3),
  * write a manifest with the SHA256 and size of every file,
  * restore the checkpoint into a new folder and compare every restored file to the source
    manifest byte for byte, then report the result as JSON.

Standard library only. Read-only on SOURCE_DIR.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

# ---- distributable exclusion rules -------------------------------------------------------
SENSITIVE_DIR_MARKERS = ("Chrome synthetic fixture", "HTTP candidate fixture",
                         "Synthetic association fixture", "__pycache__", "uploads", "profile")
SENSITIVE_FILE_NAMES = {"cookies", "cookies-journal", "login data", "login data-journal",
                        "login data for account", "login data for account-journal", "web data",
                        "history", "local state", "devtoolsactiveport"}
SENSITIVE_SUFFIXES = {".sqlite3", ".sqlite3-journal", ".sqlite3-wal", ".db", ".db-journal",
                      ".db-wal", ".pyc", ".log", ".ldb"}
TOP_LEVEL_EXCLUDED = {".git", "data"}
TEST_TMP_EVIDENCE = {"unit.txt", "live.txt", "out.txt"}  # prior test receipts are kept
SECRET_SHAPES = re.compile(rb"(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}"
                           rb"|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[baprs]-[A-Za-z0-9-]{10,})")


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest().upper()


def stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def dist_reason(rel: Path) -> str | None:
    """Return why a file is excluded from the distributable archive, or None to keep it."""
    parts = rel.parts
    low = [p.lower() for p in parts]
    if parts[0] in TOP_LEVEL_EXCLUDED:
        return "git internals or runtime data"
    if parts[0] == ".test_tmp":
        return None if len(parts) == 2 and parts[1] in TEST_TMP_EVIDENCE else "temporary test workspace"
    if any(m.lower() in p for p in low[:-1] for m in SENSITIVE_DIR_MARKERS):
        return "browser profile, upload or fixture workspace"
    if low[-1] in SENSITIVE_FILE_NAMES:
        return "browser credential or history store"
    if rel.suffix.lower() in SENSITIVE_SUFFIXES:
        return "database, log or bytecode"
    return None


def collect(src: Path):
    for f in sorted(src.rglob("*")):
        if f.is_file() and not f.is_symlink():
            yield f.relative_to(src), f


def write_manifest(path: Path, meta: dict) -> None:
    if path.exists():
        raise FileExistsError(path)
    path.write_text(json.dumps(meta, indent=1), encoding="utf-8")


def compare_tree(restored: Path, files: dict) -> list[str]:
    errors = []
    found = {p.relative_to(restored).as_posix() for p in restored.rglob("*") if p.is_file()}
    for rel in sorted(set(files) - found):
        errors.append("missing " + rel)
    for rel in sorted(found - set(files)):
        errors.append("unexpected " + rel)
    for rel, m in files.items():
        p = restored / rel
        if p.is_file() and sha(p.read_bytes()) != m["sha256"]:
            errors.append("hash mismatch " + rel)
    return errors


def git_info(src: Path) -> dict:
    if not (src / ".git").exists():
        return {"present": False}
    try:
        head = subprocess.run(["git", "-C", str(src), "rev-parse", "HEAD"], capture_output=True,
                              text=True, timeout=60).stdout.strip()
        count = subprocess.run(["git", "-C", str(src), "rev-list", "--all", "--count"],
                               capture_output=True, text=True, timeout=60).stdout.strip()
        return {"present": True, "head": head, "commits": count}
    except (OSError, subprocess.SubprocessError) as exc:
        return {"present": True, "error": type(exc).__name__}


# ---- private complete rollback -------------------------------------------------------------
def private(src: Path, dest: Path) -> dict:
    if dest.exists():
        raise FileExistsError(dest)
    dest.mkdir(parents=True)
    tree = dest / "tree"
    files = {}
    for rel, f in collect(src):
        data = f.read_bytes()
        files[rel.as_posix()] = {"sha256": sha(data), "bytes": len(data)}
        out = tree / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(data)
        shutil.copystat(f, out)
    zpath = dest / (src.name + ".zip")
    with zipfile.ZipFile(zpath, "x", zipfile.ZIP_DEFLATED) as z:
        for rel in files:
            z.write(tree / rel, rel)
    meta = {"kind": "PRIVATE_COMPLETE_ROLLBACK_DO_NOT_DISTRIBUTE", "source": str(src),
            "created_utc": datetime.now(timezone.utc).isoformat(), "git": git_info(src),
            "kiro_files": sorted(r for r in files if r.startswith(".kiro/")),
            "zip": zpath.name, "zip_sha256": sha(zpath.read_bytes()), "files": files}
    write_manifest(dest / "MANIFEST.json", meta)
    errors = compare_tree(tree, files)
    restore = dest / ("restore-check-" + stamp())
    with zipfile.ZipFile(zpath) as z:
        z.extractall(restore)
    errors += ["zip: " + e for e in compare_tree(restore, files)]
    errors += ["source changed: " + e for e in compare_tree(src, files)]
    shutil.rmtree(restore)
    return {"mode": "private", "dest": str(dest), "files": len(files),
            "bytes": sum(m["bytes"] for m in files.values()), "zip_sha256": meta["zip_sha256"],
            "git": meta["git"], "kiro_files": len(meta["kiro_files"]), "verify_errors": errors}


# ---- distributable source checkpoint ---------------------------------------------------------
def dist(src: Path, out: Path, with_git_bundle: bool) -> dict:
    if out.exists():
        raise FileExistsError(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    files, excluded = {}, {}
    for rel, f in collect(src):
        why = dist_reason(rel)
        if why:
            excluded[why] = excluded.get(why, 0) + 1
            continue
        files[rel.as_posix()] = f
    meta_files = {}
    secret_hits = []
    with zipfile.ZipFile(out, "x", zipfile.ZIP_DEFLATED) as z:
        for rel, f in files.items():
            data = f.read_bytes()
            if SECRET_SHAPES.search(data):
                secret_hits.append(rel)
            meta_files[rel] = {"sha256": sha(data), "bytes": len(data)}
            z.writestr(rel, data)
        g = git_info(src)
        if g["present"] and with_git_bundle:
            bundle = out.with_name(out.stem + ".git.bundle")
            subprocess.run(["git", "-C", str(src), "bundle", "create", str(bundle), "--all"],
                           check=True, timeout=600)
            data = bundle.read_bytes()
            meta_files["_history/repo.git.bundle"] = {"sha256": sha(data), "bytes": len(data)}
            z.writestr("_history/repo.git.bundle", data)
            bundle.unlink()
    meta = {"kind": "DISTRIBUTABLE_SOURCE_CHECKPOINT", "source": src.name,
            "created_utc": datetime.now(timezone.utc).isoformat(), "git": git_info(src),
            "git_history_included": bool(git_info(src)["present"] and with_git_bundle),
            "kiro_files": sorted(r for r in meta_files if r.startswith(".kiro/")),
            "excluded_counts": excluded, "zip_sha256": sha(out.read_bytes()), "files": meta_files}
    write_manifest(out.with_name(out.name + ".manifest.json"), meta)
    errors = []
    restore = out.with_name(out.stem + "-restore-check-" + stamp())
    with zipfile.ZipFile(out) as z:
        for name in z.namelist():
            if dist_reason(Path(name)) and not name.startswith("_history/"):
                errors.append("sensitive member present " + name)
        z.extractall(restore)
    errors += compare_tree(restore, meta_files)
    errors += ["secret-shaped content " + r for r in secret_hits]
    return {"mode": "dist", "zip": str(out), "zip_sha256": meta["zip_sha256"], "files": len(meta_files),
            "excluded_counts": excluded, "kiro_files": len(meta["kiro_files"]), "git": meta["git"],
            "restore_dir": str(restore), "verify_errors": errors}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["private", "dist"])
    ap.add_argument("source")
    ap.add_argument("dest")
    ap.add_argument("--with-git-bundle", action="store_true")
    a = ap.parse_args()
    src = Path(a.source).resolve(strict=True)
    try:
        r = private(src, Path(a.dest)) if a.mode == "private" else dist(src, Path(a.dest), a.with_git_bundle)
    except FileExistsError as exc:
        print(json.dumps({"error": "checkpoint already exists, refusing to overwrite", "path": str(exc)}))
        return 3
    print(json.dumps(r, indent=1))
    return 1 if r["verify_errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
