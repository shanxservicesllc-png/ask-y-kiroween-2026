# Public-safety manifest (release candidate, not published)

| Check | State | Evidence |
|---|---|---|
| Data is synthetic only | Yes | `asky/synthetic.py` generates every message; `fixtures/synthetic_export.json` must equal its output (`test_committed_fixture_matches_generator`) |
| Fake secrets are visibly fake | Yes | `token=SYNTHETIC-FAKE-TOKEN-123`, `attacker@example.invalid` (reserved `.invalid` domain) |
| No real secret shapes in source | Checked | `test_no_real_secret_shapes_outside_allowlist` scans for `sk-`, `ghp_`, `AKIA`, private keys |
| No network calls from app code | Checked | `test_no_execution_primitives_in_app_code`; server binds `127.0.0.1` only |
| No command execution | Checked | no `subprocess`, `os.system`, `eval`, `exec` in `asky/` |
| Commander cannot send | Checked | `TestCommander` |
| Spoken replies never use an unspecified (possibly online) browser voice | Checked | `voice_probe` N1–N10, `ui_check` "owner: no implicit online voice…", `test_speech_never_uses_an_unspecified_voice`; online voices only by explicit user choice, disclosed |
| No remote assets or fetches in the interface | Checked | `test_components_define_their_api_and_are_safe`; theme art is inline and original, cues are synthesised |
| Inherited files unmodified | Checked | `TestLineage` hash check |
| Runtime data excluded | Yes | `.gitignore` excludes `data/`, `.test_tmp/`, bytecode |
| Private paths | None in shipped files | README uses relative paths only |
| License | MIT authorized by Owner X, December 1, 2026 |
| Publication, Devpost submission, video upload | Video published; repository and application verification tracked separately |

Files intended for the public repository: `asky/`, `web/`, `inherited/`, `tests/`, `tools/`, `fixtures/`, `contracts/`, `.kiro/`, `docs/`, `README.md`, `.gitignore`, `Inherited Source Manifest.json`.

Exclude `BUILD BRIEF.md` unless the owner wants it public, since it describes internal project names.

**Exclude everything else in the folder.** Other workers added `ASKY Release Review 20261126/`, `Task Association Acceptance 20261126/` and two `Prepare ... 20261126.py` scripts on 2026-11-26. These are not part of this build. `Task Association Acceptance 20261126/` holds a Chrome browser profile (cookies, `Login Data`, history files), which must never be published. `.gitignore` excludes these paths.
