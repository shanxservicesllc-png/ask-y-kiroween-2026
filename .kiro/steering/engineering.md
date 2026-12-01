---
inclusion: always
---
# Engineering rules
- Standard library only, Python 3.11+. No network calls from application code, no paid APIs.
- `inherited/` holds five read-only engines. Never edit them. Add behaviour in `asky/` adapters. `tests/test_asky.py` checks their SHA256 against `Inherited Source Manifest.json`.
- The Commander adapter stays disabled. It has no transport and imports no network module.
- The UI renders recovered text with `textContent` only. No `innerHTML`, no external assets.
- The server binds `127.0.0.1`, checks the Host header, and requires an `X-ASKY: 1` header on POST.
- Tests and smoke checks bind port 0 (OS-assigned). Never stop or reuse a server you did not start.
- Run the full acceptance suite before calling a change done: `python -B tools/run_checks.py <label> --ui` (unit, live HTTP, deterministic voice probe, browser). Test output stays under `.test_tmp/`. Diagnose a failure from its receipt before rerunning.
- Reusable interface pieces live in `web/shanx/` with the API documented in `docs/SHANX_COMPONENTS.md`. App-specific logic stays in `web/app.js`, `web/voice.js` and `web/asky-themes.js`. One recognition system, one playback system, one Y orb element.
- Voice: AUTO-FILL, NEVER AUTO-SEND. No dictation silence timeout. Never claim listening or speaking before the engine reports it. Never show playback times, durations or seekability the engine didn't provide. Never truncate typed, pasted, dictated or spoken text silently.
- Themes are presentation only (CSS variables, scoped CSS, label words). ShanX Classic is the approved default and has no overrides.
- Do not modify the original ASKY overlay or other ShanX apps from this workspace.
