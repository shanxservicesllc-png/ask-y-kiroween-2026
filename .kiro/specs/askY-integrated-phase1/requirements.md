# Requirements: Ask Y integrated, Phase 1 (interface and operational reliability)

Source of requirements: owner Phase 1 brief (2026-11-30), White's operational corrections and reliability review (2026-11-30), established Ask Y v0.7 continuity record (46 px composer controls, + left, mic beside Send), and the 13 research-derived categories referenced by HemiSync record `x13-assistant-rabbitry-operational-requirements-20261130` rev 1. That record was not readable from this workspace, so this spec uses the categories as written in the owner brief.

Format: EARS. Every requirement names the test that enforces it. Acceptance runs `python -B tools/run_checks.py <label> --ui`; it fails if any listed test fails.

## A. Voice (AUTO-FILL, NEVER AUTO-SEND)
- A1. WHEN voice input produces text, THE SYSTEM SHALL put it into the editable composer AND SHALL NOT submit it. No event (result, pause, stop, completion, disconnection, term fix, recovery, orb tap) submits. (`ui_check`: "AUTO-FILL NEVER AUTO-SEND", "stop fills the composer and does not send", "orb stop fills…", "tapping the orb in review keeps dictating…", "Enter while dictating does not send")
- A2. THE SYSTEM SHALL submit only when the user presses Send or Enter (owner-approved for typing; Shift+Enter is a new line), and never while dictation is running or recovering. (`ui_check`: "explicit Send submits…"; `app.js` `submit()` source guard)
- A3. THE SYSTEM SHALL NOT impose any silence timeout; the user ends dictation. (`ui_check`: "15 s natural pause: still listening")
- A4. IF the browser ends a recognition session unexpectedly, THEN THE SYSTEM SHALL keep all words, enter the `recovering` state (not `listening`), and make exactly one recovery attempt. Recovery is confirmed only when the CURRENT instance proves healthy: it delivered a result, or it started and heard audio, in either callback order. IF the attempt does not become healthy, THEN THE SYSTEM SHALL show `interrupted`, keep the words, and wait for the user to continue. After a confirmed recovery, a later unexpected end again gets exactly one attempt. (`voice_probe` A–F; `ui_check`: "[sync] one replacement…", "failing service: exactly one recovery attempt…", "interrupted: words kept…")
- A4a. Callbacks from a replaced recognition instance SHALL be ignored: they cannot change text, state, health or instance count. (`voice_probe` C; `ui_check`: "stale callbacks…")
- A4b. Defect history: White receipt a86951428bf14ad3 showed that a result arriving before onstart left recovery unconfirmed, giving the next failure zero attempts. Fixed in `web/voice.js` (`healthy()` accepts results alone); locked down by `voice_probe` B.
- A5. THE SYSTEM SHALL rebuild the transcript from the full result list, so interim text becoming final is never duplicated. (`ui_check`: "interim→final replaces…", "continued dictation adds words…")
- A6. WHEN dictation starts, THE SYSTEM SHALL keep existing typed text; continuing an interrupted dictation SHALL append. (`ui_check`: "interim words appear after typed text", "resume dictation after interruption…")
- A7. THE SYSTEM SHALL suggest project-term fixes (Kiro, KW, Kiroween, Ask Y, ASKY, HemiSync, Infinity Sync) only in context, show each fix with an undo, and store the original wording with the message. (`ui_check`: "terms fixed in context", "user can keep the word as heard", "legitimate words are not replaced", "original wording kept")
- A8. Mic and orb SHALL show the real state: idle, listening, processing_speech, recovering, interrupted, review, responding, speaking, paused, error. (`ui_check`: "mic shows listening state", "pause shows 'still listening'", "orb shows listening", "no speech recognition: clear message…")
- A9. THE SYSTEM SHALL state that speech-to-text is done by the browser's speech service, which may be online. (`voice.js` `where`, shown in Settings and the status panel)

## B. Conversation and drafts
- B1. Drafts SHALL be saved while typing (250 ms) and immediately when the page is hidden or closed. (`ui_check`: "mobile interruption: draft saved immediately", "browser refresh: draft restored")
- B2. IF a submission fails or its response is lost, THEN the text SHALL stay in the composer and draft, and a retry SHALL NOT be stored twice. (`ui_check`: "failed send…", "lost response…", "retry after lost response…"; `test_operational.TestRequestIdentity`)
- B3. A request id SHALL be bound to a hash of its content. Identical retry returns the stored result; different content under the same id returns 409. (`TestRequestIdentity.test_identical_retry_and_conflict`, `TestArchivalCapacity` 409 check)
- B4. Concurrent identical requests SHALL be stored once; concurrent distinct requests SHALL all be stored, in order. (`test_concurrent_identical_requests_store_once`, `test_concurrent_distinct_requests_all_stored_in_order`)
- B5. AFTER a refresh, crash or server restart, THE SYSTEM SHALL reconcile an unconfirmed message with the server and restore conversation and draft. (`ui_check`: "session recovery…", "server restart…")
- B6. Message states shown SHALL be: sending, received, received earlier. Executed/verified are not applicable and are never shown.

## C. No silent truncation (X13²R)
- C1. THE SYSTEM SHALL store, return, export and restore messages up to 169,000 characters exactly. (`TestArchivalCapacity.test_full_capacity_round_trip`, `test_sixteen_thousand_characters`, `ui_check`: "16,000-character message…")
- C2. IF a message exceeds 169,000 characters, THEN THE SYSTEM SHALL say so before sending, keep the full draft, and the server SHALL reject it with the limit stated. (`ui_check`: "over capacity…", `TestArchivalCapacity` 400 check)

## D. Revisions and checkpoints (X13 R)
- D1. Every successful state change SHALL advance one revision in the same transaction; failures and no-op changes SHALL NOT. (`TestRevisions.test_every_change_advances_and_failures_do_not`, `test_interrupted_transaction_leaves_no_trace`)
- D2. A checkpoint SHALL name its workspace and revision and be read from one snapshot.
- D3. Creating or downloading a checkpoint SHALL NOT count as a backup; only verifying the saved file does. (`test_download_request_is_not_a_verified_backup`, `ui_check`: "created checkpoint is not counted…", "saved file verified…")
- D4. Restore SHALL report separately: integrity (digest), applied, reconciled differences (kept newer, skipped removed, deletion conflicts, redactions), verified (stored content equals the reconciled plan) and restored_exactly_as_file. (`TestRestoreVerification`)
- D5. Verification SHALL compare actual stored content, not only ids. (`test_real_content_mismatch_is_not_verified`)
- D6. Newer local corrections SHALL NOT be overwritten by an older checkpoint. (`test_newer_correction_is_kept_and_reported`)
- D7. Checkpoints made before revisions existed SHALL still restore. (`test_old_checkpoint_without_new_sections_still_restores`)

## E. Deletions across workspaces
- E1. Deletion records SHALL travel in checkpoints with a hash of the deleted content and the origin workspace. (`TestDeletionAcrossWorkspaces`)
- E2. A deleted item SHALL NOT come back from any checkpoint unless the user explicitly chooses "bring back removed items". (`test_deletion_propagates_and_is_not_resurrected`, `test_newer_file_first_then_older`, `test_original_workspace_deletion_survives_its_own_old_checkpoint`)
- E3. A deletion from another workspace SHALL remove a local item only if its content equals what was deleted; otherwise it is reported as a conflict and kept. Revisions from different workspaces are never compared. (`test_changed_elsewhere_is_a_conflict_not_a_silent_delete`)

## F. Privacy and validation
- F1. Metadata SHALL be limited to known fields with checked types and sizes, on submission and on restore. (`TestRestorePrivacy.test_invalid_structure_rejects_whole_file`)
- F2. Redaction SHALL apply to nested metadata, voice transcripts, answers, attachment references, memory, journal, exports and restores, and restore SHALL report how many items it changed. Pattern-based redaction cannot catch every secret. (`test_nested_secrets_are_redacted_and_reported`, `test_asky.test_secrets_redacted_everywhere`)
- F3. An invalid checkpoint SHALL be rejected whole, before anything changes. (`test_invalid_structure_rejects_whole_file`, `test_asky.test_malformed_rows_roll_back`)

## G. Database
- G1. Schema changes SHALL be versioned (PRAGMA user_version), inspect existing columns first, run in one transaction, and back up an existing database before changing it. (`TestMigration`)
- G2. Migration SHALL keep records, order, ids, authorship and metadata. (`test_old_schema_migrates_without_data_loss`, `test_partial_intermediate_schema`)
- G3. A failed migration SHALL roll back completely and succeed on retry. (`test_failed_migration_rolls_back`)
- G4. Connections SHALL always be closed. (`TestResources.test_connections_are_closed`; every operational test removes its temp folder without ignoring errors)
- G5. Lock contention SHALL be reported as temporary (HTTP 503, retryable) and SHALL NOT lose data. (`test_busy_database_is_reported_as_retryable`)

## H. Interface (Phase 1 brief)
- H1. Left navigation and right details panel collapse independently; on tablet the details panel and on phone both become drawers; Escape and outside tap close them. (`ui_check` layout checks)
- H2. Composer controls are 46 px, + on the left, mic immediately left of Send. (`ui_check`: "composer…", "phone: composer controls…")
- H3. Next actions are decisions with reasons, not repeated task text. (`ui_check`: "next actions are decisions…")
- H4. Lists are compact, filterable and expandable. (`ui_check`: "Unfinished work view…", "filter narrows…")
- H5. Technical detail (provenance, change log, raw data, engine hashes) is in Advanced, on request. (`ui_check`: "advanced: change log…")

## I. Owner X physical acceptance corrections (2026-12-01)
Owner X approved the overall look and direction, then found these defects on physical review. The earlier requirement A8 (floating orb) is superseded by I3; everything else above still applies.
- I1. Reusable components: orb, dictation/recognition, playback, player, voices, shared state, themes and cues live in `web/shanx/` with documented APIs (`docs/SHANX_COMPONENTS.md`). App logic stays in `web/app.js`, `web/voice.js` and `web/asky-themes.js`. There is one recognition system and one playback system. The ASKY overlay is not modified. (`test_owner_phase1.test_components_define_their_api_and_are_safe`, `voice_probe`)
- I2. Microphone presentation. **Root cause:** notice type class `info` collided with the details panel's `.info` (`height:100dvh`), so the listening notice grew to the full window height (diagnosis `.test_tmp/diag-dictation.txt`: notice 900 px, conversation 0 px at 1366×900). Fixed: separate notice classes; compact status chip instead of a long notice; bounded composer (textarea 28dvh/240 px desktop, 24dvh/180 px phone, internal scroll); bounded notice, review and attachment tray. WHILE dictating, the conversation SHALL keep ≥ 40% of the height, words SHALL appear live in the composer with the newest in view, and navigation, orb, mic and Send SHALL stay on screen. (`ui_check` "owner: dictation layout…" ×8; `test_notice_classes_do_not_collide_with_panel`)
- I3. One interactive Y orb, in the brand position: the rail brand slot on wide screens, the header brand slot on phones (the same element is moved; no copy). The floating orb is removed. Exactly two visible voice controls: orb and mic. Either starts or stops the same session. The orb stays usable with navigation collapsed. (`ui_check` "owner: orb and microphone share…" ×5, "owner: header Y orb placement…" ×5; `test_single_orb_no_floating_controls`)
- I4. Orb states come from real events only, including a new `starting` state before the browser's onstart. Listening is electric blue with slow lightning. No flashing faster than 3/s; under reduced motion, no animation and states stay labelled. (`ui_check` "owner: orb states…" ×6; `voice_probe` G "starting")
- I5. Speaker button: the same reply goes play → pause → resume …, never restarting. Another reply ends the first. No overlapping sessions; stale callbacks are ignored. (`voice_probe` P1, P3, P4; `ui_check` "owner: speaker button…" ×8)
- I6. Compact player in a fixed header slot: play/pause, back/forward, seek bar, speed (1× default), X = stop and close. Real audio shows the element's real time and duration. The browser voice shows "Part N of M" and no invented times. (`voice_probe` M1–M6, P5; `ui_check` "owner: real audio timeline…" ×6 with a real WAV)
- I7. Voice choice in Settings: browser voices with locale, local or online, natural flag; preview; speed; pitch; saved choice; unavailable-voice notice and fallback. Online voices are never the automatic choice. Seekable natural audio needs an Owner X decision (`docs/AUDIO_AND_VOICE_OPTIONS.md`). (`voice_probe` V1–V3; `ui_check` "owner: voice selection…" ×5)
- I8. No truncation of spoken replies (the 3,500 cut and the server's 700-character `speech` cut are removed). Long replies are spoken in ordered parts; the written reply is unchanged. (`voice_probe` P2; `ui_check` "owner: complete long spoken reply" ×2; `test_no_speech_truncation`)
- I9. Branding: "Ask Y", "A ShanX Experience", "By ShanX Services LLC · Built with Kiro", and the tagline "Pick up where you left off.", visible on desktop, tablet and phone. "Built with Kiro" credits Kiro's development work. It does not mean Kiro is the runtime model or the sole author. (`ui_check` "owner: ShanX branding…" ×4; `test_branding_and_attribution`)
- I10. No `maxlength` on the composer. Real keyboard input and clipboard paste over 6,000 characters are kept, stored and recovered. (`ui_check` "owner: keyboard and clipboard…" ×4; `test_composer_has_no_length_cap`)
- I11. Connectivity shown separately in plain words: app, imported history, AI reasoning (not connected), X13 systems (not connected). Speech is never presented as reasoning. (`ui_check` "owner: application and intelligence status" ×3; `test_connectivity_is_separate_and_truthful`)

- I12. (White acceptance follow-up, 2026-12-01) No implicit browser-default speech. Defect: White probe 4dbb635e02ab4c89. With an online-only voice list, `playback.js` still called `speechSynthesis.speak()` with no voice, letting the browser pick its default, which may be online. No actual external transmission was established; the probe was synthetic.
  - Rule: every utterance carries an explicitly resolved voice: one the browser marks `localService === true`, or one the user explicitly chose (online choices are disclosed).
  - IF no voice resolves (empty or still-loading list, online-only list, unknown locality, saved voice gone with no local alternative, or voice gone mid-reply), THEN nothing is passed to the engine, the user gets a plain explanation, and the written reply is unchanged.
  - The list refreshes on `voiceschanged`.
  - Tests: `voice_probe` N1–N10, including White's exact scenario; `ui_check` "owner: no implicit online voice…" ×5; `test_speech_never_uses_an_unspecified_voice`; White's probe rerun (`.test_tmp/white-extra-probe-rerun.txt`).
- I13. (White acceptance follow-up) The refresh regression waits for actual restoration: the app's `data-asky-startup="done"` marker plus exact equality between the server's ordered user texts and the page's, with a 10 s limit. It no longer counts rows immediately after load. The original failure is preserved in White's receipt 22d09d6641a74f0f; it is timing-plausible, not conclusively proven. (`ui_check` "browser refresh: conversation restored… (exact ordered server text)", "server restart…", "…shown complete again after a reload")

## J. Addendum, section 15: optional reusable themes (Owner X, 2026-12-01)
- J1. Settings offers ShanX Classic (default, unchanged look and words) and Kiroween / Frankenstein (stitched accents, faint original ghost art, electric blue/green, "Ghosts of the Past" for recovered history). Themes are presentation only: CSS variables, scoped CSS and label words. (`ui_check` "addendum: reusable themes" ×11; `test_classic_theme_has_no_overrides`)
- J2. Switching is immediate, reversible and persisted. A missing or invalid preference falls back to Classic. Drafts, conversation, active audio and active recognition are untouched. (`ui_check` theme checks 1–6, 11; `test_theme_component_falls_back`)
- J3. "Resurrection" effect only when a restore was applied and verified; the plain result text is kept. (`ui_check` theme check 10)
- J4. Optional electric sound cues: Kiroween only, off by default, quiet. Synthesised with Web Audio, so there are no asset files or licences. Never played while recognition is opening or active, or while a reply plays. The "on" cue finishes before the mic opens; the "off" cue plays after it closes. (`ui_check` theme checks 7–9)

## K. Owner X physical Phase 1 acceptance corrections (Dec 1 EST)
Reviewed snapshot: `KW ASKY White Vfix4 Acceptance 20261201T041240Z`, manifest C30E51E9B8C859AD94719FB22449080DAF4F6FB7D24BD59947E49CC816659A58 (White receipt 2fa6925da4264125). Physically accepted and kept unchanged: continuous dictation, Tap to Stop with an editable transcript, no auto-send, memory, voice selector with local/online voices, preview, speed, pitch and instant settings, automatic playback, pause/resume/speed/X, theme switching, refresh restoration, image preview and removal, sample conversations, conflicts and decisions, the unknown-answer refusal. Rollback before these corrections: `[private rollback snapshot retained]` (393 files, 0 verify errors). Browser tests: `tools/ui_sections_physical.cjs` (30 checks).
- K1. The default composer spans the central area (full width up to 1240px, small side padding). Root cause of the narrow box: inside the flex-column `.composer-wrap`, `margin:0 auto` shrank the composer to its content (measured 245px of a 758px workspace at 1366px; visible in the vfix4 screenshot). Fixed with `width:100%`. The expanded transcript and the gold focus outline are unchanged. (physical ×1)
- K2. A small ✕ in the message box empties it and removes the saved draft and any unsent copy of the same text at once. After a refresh the box stays empty and no "restored" notice appears; the same holds when the text is deleted by hand. The ✕ is hidden while the box is empty, during dictation and while sending. (physical ×6, including the explicit cleared-draft refresh case)
- K3. The top Y orb: inspected and reported only, no behaviour change (see the owner report). Voice selection, online disclosure, previews, speed/pitch and settings are unchanged; no new engines and no STT dictionary changes.
- K4. The player's part slider can be dragged: while dragging it shows the target part ("Part 4 of 5") without restarting speech; on release it plays from that part. Browser voices still show parts only, never a time; real audio files keep the real timeline. (physical ×3, `voice_probe` S3)
- K5. The voice status indicator beside the microphone responds to taps with the orb's action: "Speaking. Tap to pause" pauses and resumes, "Listening. Tap to stop" stops dictation (words kept, nothing sent). The header player is unchanged. (physical ×2)
- K6. Spoken answers no longer read out short source codes or list dashes; the written answer keeps them. Every line of the answer (title, summary, each item, note) is still spoken. Instructions and capability disclosures are kept. (physical ×1)
- K7. Speech keeps natural pauses: each line (title, list item) is its own part, then each sentence, and a spoken line without closing punctuation gets a full stop. No new engine. (`voice_probe` S1–S2, physical ×1)
- K8. An unsent draft comes back after a refresh at the expanded size it had (saved with the draft; measured again after layout settles). Editing the text returns to normal sizing. (physical ×2)
- K9. Image thumbnails are no longer cropped (`object-fit: contain`). Tapping one opens a viewer with the whole image scaled to fit, its name and a Close button; Remove still works. (physical ×5)
- K10. (Owner decision) A typed or spoken question sent from any page returns to the conversation when its answer arrives. Dictation must still be stopped by hand and Send pressed; the "Read typed answers aloud" setting is unchanged. (physical ×3)
- K11. Owner-facing times are local: the checkpoint file name (`ask-y-checkpoint-r<rev>-<local date_time>-<zone>.json`), the change log, answer dates and the handover summary. Stored and exchanged values stay UTC. (physical ×3, `test_owner_facing_times_are_local`)
- K12. "Verify a saved file" and "Resume from file" use the browser's file picker where available (`showOpenFilePicker`, `startIn: "downloads"`, `id: "asky-checkpoint"`, so later picks reopen the last folder). Cancelling does nothing; other browsers get the standard chooser. Download settings are not changed. (physical ×2)
- K13. The restore success notice is checked explicitly in ShanX Classic and stays after the conversation reloads; the Kiroween "Resurrection" check is unchanged. (physical ×1)
- K14. Test stages run without console windows on Windows (`tools/run_checks.py` `CREATE_NO_WINDOW`; Node already hides the server and Chrome).
- Not changed (Phase 2): unfinished-work questions in natural phrasing still return quoted matches rather than a full unfinished-work analysis.
