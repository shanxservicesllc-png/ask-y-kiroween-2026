# Ask Y (ASKY): pick up where you left off (Kiroween 2026, Frankenstein category)

Ask Y reads a chat export and answers "what did I ask for that never got finished?" It finds unfinished requests, your corrections, stale or disputed "done" claims, and settings that different conversations disagree on. Every finding cites its source message. Ask Y suggests next steps; you confirm or decline. Ask Y never carries out work.

The Frankenstein part: five engines from an earlier private pilot (indexer, evidence timeline, provenance gate, intent classifier, intent guard) run unmodified behind new adapters, under the established Ask Y interface (green, black and gold; + on the left, microphone beside Send; floating voice orb).

**Ask Y · A ShanX Experience · By ShanX Services LLC · Built with Kiro.** "Built with Kiro" credits Kiro's development and integration work. Kiro is not the runtime AI model, and it isn't the sole author of the inherited engines or the established Ask Y interface.

**Status: Phase 2 competition update.** Phase 1 remains the accepted baseline. This update adds provider-neutral reasoning status, all browser voices with explicit online selection and playback, and history-grounded answer refinements. The model is disconnected by default; private X13 integrations are disabled. Automated checks: 115 unit, 15 HTTP, 93 mocked voice and 166 browser checks in the original Phase 2 run; owner exercised real dictation, playback and checkpoint resume.

## Run it

Python 3.11 or newer. No packages, no accounts, no paid services.

```
python -m asky --data data serve --port 8765 --as-of 2026-11-25
```

Open http://127.0.0.1:8765/ and press **Load sample history** (made-up data). If the port is occupied, check whether an existing ASKY instance can be reused; stop temporary test instances after use. `--as-of` pins "today" so the stale-claim example is repeatable.

## Using it

- **Conversation.** Ask in plain words: "What's unfinished?", "Any conflicting information?", "What should I do next?", "Remember that …". Answers come only from your imported history; when there is no answer, Ask Y says so. No AI model is connected.
- **Sending.** Press Send, or Enter, to send. Shift+Enter adds a new line. While dictation is running, Send and Enter are blocked. A question sent from any page brings you back to the conversation when its answer arrives. The small ✕ in the message box empties it; a cleared box stays empty after a refresh. An unsent draft comes back after a refresh at the size it had.
- **The Y orb** sits in the brand position: top of the navigation on computers and tablets, top of the header on phones. It and the microphone beside Send control the same dictation; either one starts or stops it. Its colours show what's really happening: green/gold idle, electric blue while listening, amber if interrupted, gold while speaking. During a spoken reply, tapping it pauses or resumes.
- **Voice input (microphone or orb).** Speech fills the message box; it is **never sent automatically**. Dictation runs until you stop it; there is no silence timeout. If the browser's speech service drops, Ask Y keeps your words, tries to reconnect once, and if that fails shows "interrupted" so you can continue with one tap. Suggested fixes for project terms (Kiro, KW, Kiroween, Ask Y, ASKY, HemiSync, Infinity Sync) are shown with an undo, and the words as heard are stored with the message. Speech-to-text is done by your browser's speech service, which in some browsers is an online service.
- **Spoken replies.** Answers to spoken questions are read aloud using your browser's voices; Settings can turn this on for typed questions. 🔊 on a reply plays it; pressing it again pauses, and again resumes. Nothing restarts. A compact player in the header has play/pause, back/forward, a draggable seek bar, speed and ✕ (stop and close). The status chip beside the microphone also responds ("Speaking. Tap to pause"). The whole reply is spoken, however long, line by line with pauses between sentences and list items; short source codes are shown on screen but not read out. Browser voices have no time timeline, so the player shows "Part N of M" rather than times. Genuine time-based seeking works for real audio files; a natural-voice engine that produces them needs Owner X's decision (`docs/AUDIO_AND_VOICE_OPTIONS.md`).
- **Voice settings.** Choose any voice your browser offers, preview it, and set speed and pitch. The choice is saved on this device. If it disappears, Ask Y says so and uses the best local voice. Online voices are labelled, because they send the reply text to their service, and they are used only if you pick one. If no local voice is available (none installed, still loading, or only online voices offered), Ask Y doesn't speak the reply and says why. It never lets the browser pick a default voice, which could be online. Text works as normal.
- **Themes.** Settings → Theme: ShanX Classic (default) or Kiroween (stitched accents, a faint ghost, "Ghosts of the Past" for history, a "Resurrection" glow after a verified restore, optional quiet electric clicks). Switching is instant and changes only the look.
- **What's connected.** The status panel lists, separately, the app, your imported history, AI reasoning (not connected: answers come from your history only) and X13 systems (not connected yet).
- **Attachments.** Files stay in the browser tab. Text files are quoted literally; photos, video, audio and PDFs are previewed but not analyzed. Image thumbnails are not cropped; tap one to see the whole image. A chat export can be imported from its card.
- **Times** shown to you are local to this device, including the checkpoint file name; stored data keeps UTC.
- **Your work is kept.** Drafts are saved while you type and when the page is hidden. A failed or unconfirmed send keeps the text in the box; a retry is never stored twice. Messages up to 169,000 characters are stored exactly; longer ones are refused before sending, with the text kept.
- **Memory.** "Remember that …" stores your statement (not a checked fact). Corrections keep the original; forgotten items do not come back from older checkpoints unless you choose so.
- **Checkpoints.** "Save checkpoint" downloads the server's exact file. It counts as a backup only after "Verify a saved file". Where the browser supports it, the verify/resume picker opens in Downloads first and then in the last folder you used. "Resume from file" shows a plan (newer corrections kept, removed items kept removed, deletions from another workspace applied only if content matches) and then reports whether the stored result matches the plan.
- **Layout.** Navigation (left) and Details (right) collapse; on tablets the Details panel and on phones both panels become drawers. Technical detail (provenance, change log, engine hashes, raw data) is under Advanced.

## Test it

```
python -B tools/run_checks.py mylabel --ui
```

Runs, in order, and writes receipts to `.test_tmp/mylabel-*.txt` and `.test_tmp/mylabel-summary.json`:

| Stage | What | Count |
|---|---|---|
| unit | `tests/test_asky.py` (original 36), `tests/test_operational.py` (migration, request identity, concurrency, revisions, restore verification, deletions across workspaces, restore privacy, 169,000-character archive, checkpoint bytes, resources) and `tests/test_owner_phase1.py` (components, single orb, no caps or truncation, branding, connectivity, themes, voice contract, physical-acceptance facts, local times) | 74 |
| live | `tools/live_check.py`, HTTP on an OS-assigned port | 15 |
| voice probe | `tools/voice_probe.cjs`, deterministic, in Node, on the real component files: recognition lifecycle and recovery, playback pause/resume/seek/speed/X, stale callbacks, real-media timeline, voice choice, no implicit online voice, segmentation by line and sentence, part seeking | 88 |
| browser | `tools/ui_check.cjs` + `tools/ui_sections.cjs` + `tools/ui_sections_owner.cjs` + `tools/ui_sections_physical.cjs`, headless Chrome with simulated speech and a generated real WAV; desktop, tablet, phone; themes. Sections report PASS / FAIL / ERROR / NOT_RUN; acceptance needs all declared checks to pass | 166 |

The browser test uses its own server, workspace and Chrome profile under `.test_tmp` and deletes the profile afterwards. Latest receipts: `docs/TEST_RECEIPTS.md`.

## Limitations (Phase 1)

- Voice was tested only with simulated recognition and speech engines, plus a generated WAV for the real-audio player. Real microphone input was accepted on the preceding candidate; actual playback on the final candidate was reviewed by the owner. Physical microphone regression on the final corrected build is not independently verified. Browser-voice pause on Android is reported to act like cancel; untested here.
- The browser voice can't seek by time. Real-time seeking needs an audio-producing engine (Owner X decision).
- No AI reasoning, no media analysis, no HemiSync, WQE, Infinity Sync or Commander connection. The interface marks these "Not connected" / "Turned off".
- Redaction is pattern-based and cannot catch every secret.
- A checkpoint digest detects damage; it does not prove who made the file.
- Only the first 100 messages of a conversation are analysed for tasks (inherited engine limit); all messages are searchable.
- This competition source is released under MIT. Original authorship and inherited component lineage remain documented.

## Layout of the source

```
asky/        competition code: adapters, core, continuity (revisions, checkpoints, migrations), assistant, server, CLI, disabled Commander contract
web/         Ask Y interface; established v0.8 stylesheets copied verbatim, scripts adapted (see docs/ESTABLISHED_UI_SOURCES.json)
web/shanx/   reusable ShanX components: Y orb, dictation/recognition, playback, player, voices, state, themes, cues (docs/SHANX_COMPONENTS.md)
inherited/   five read-only engines from the earlier pilot, hash-checked by tests
tests/       unit and operational regression tests
tools/       acceptance runner, live check, voice probe, browser test, checkpoint and staging tools
.kiro/       specs (asky-recovery, askY-integrated-phase1), steering and hook
docs/        lineage, Kiro usage, public-safety manifest, receipts, screenshots, Devpost draft, video script
```

## Lineage

See `docs/SOURCE_LINEAGE.md` and `docs/ESTABLISHED_UI_SOURCES.json`.

## Competition demo

[Phase 1 video](https://youtu.be/yHL6GSbxviE). The optional judge_demo.py adapter runs the same recovery engine in separate, bounded, synthetic-history workspaces. It does not expose the private X13 system. This hosted preview limits imports and checkpoint restoration to sample history and checkpoints generated by the preview. The original local version retains its full import capabilities. Do not enter private data into a public demonstration.
