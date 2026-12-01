# Source lineage

## Inherited (disclosed, unmodified)

These five files came from the owner's earlier private KW pilot. They are copied source only, with no private data. `tests/test_asky.py::TestLineage` checks every hash on each test run.

| File | SHA256 | Origin |
|---|---|---|
| `inherited/living_stack.py` | 406CE87B123D284AAE480F9535CB6B95A52BA5B3DEB57E4E56B15062DCBBC799 | KW private pilot |
| `inherited/cold_cases.py` | 81412BABD3838043AD3B19D8137B884942C5C9825E4505124068D4A0B71A9910 | KW private pilot |
| `inherited/provenance_gate.py` | EFCEA66A3AF6B7194C1AB656A177D9439A78605A53C40D76B5B7E97E9034EA5F | KW private pilot |
| `inherited/kiro_task_intent.py` | FCE8DA973DFFE0B1BFD00E8C24AB0479BDF157C61D638B957F16AF949683E5A9 | KW private pilot, Kiro-generated classifier (2026-11-13) |
| `inherited/kw_owner_intent_corrections.py` | 57F9C8EDD7F835424F2D4672CD3069A5288CCFAA4BB0D738DE3DC48AB2C38D27 | KW private pilot |

`kw_owner_intent_corrections.py` describes itself as ChatGPT-authored; the other files carry their own docstrings.

## New for this competition edition (built 2026-11-25)

`asky/`, `web/`, `tests/`, `tools/`, `fixtures/`, `contracts/`, `.kiro/`, `README.md`, `docs/`, `.gitignore`.

New behaviour added on top of the inherited engines: task recovery statuses, statement guard, cross-conversation conflicts, stale and contested claim detection, injection flagging, full-length redaction for checkpoints, owner confirmation records, portable checkpoints, disabled Commander contract, HTTP server and UI.

## Established Ask Y interface (owner's existing app, Y13UG ASKY_PWA_v0.8)

Reused in the integrated edition (2026-11-30). Exact source hashes are in `docs/ESTABLISHED_UI_SOURCES.json`.
- Copied verbatim: `styles.css` (as `web/asky-base.css`), `x13-composer-continuity-v07.css`, `attachments-v06.css`, `presentation-v04.css`.
- Adapted, with attribution headers: `app.js` and `presentation-v04.js` (into `web/app.js`), `voice-v05.js` (into `web/voice.js`), `attachments-v06.js` (into `web/attachments.js`), `index.html`.

## Integrated edition additions (KW ASKY Integrated, 2026-11-30)

`asky/continuity.py`, `asky/assistant.py`, `asky/errors.py`, the extended server, `web/app.css`, `web/icon.svg`, `tests/test_operational.py`, `tools/` (acceptance runner, voice probe, browser test, checkpoint and staging tools), `.kiro/specs/askY-integrated-phase1/`. The task-association fix in `asky/core.py` merges a defect fix found by the 2026-11-26 release review.

## Owner X physical-acceptance corrections and themes (2026-12-01)

New reusable ShanX components in `web/shanx/`. The recognition logic in `web/shanx/recognition.js` is moved from Ask Y's `web/voice.js` (verified in White's receipt d8d0f2ac72cd48f3); its only change is the added "starting" state. `web/voice.js` is now the Ask Y adapter over these components. The Kiroween theme's ghost SVG, stitches and synthesised sound cues are original to this project; no third-party assets are used.

Credits as shown in the interface: "Ask Y · A ShanX Experience · By ShanX Services LLC · Built with Kiro".
- Owner X: product, the established Ask Y interface (ASKY_PWA_v0.8) and the KW framework.
- The five inherited engines keep their original authorship (above).
- Kiro: the earlier classifier (`inherited/kiro_task_intent.py`), plus the competition development and integration.
- White: independent reviews and acceptance findings (recorded in `docs/KIRO_USAGE.md`).

## Not included

The earlier UGREEN submission and the private KW pilot runtime, data, databases and configs are not part of this folder.
