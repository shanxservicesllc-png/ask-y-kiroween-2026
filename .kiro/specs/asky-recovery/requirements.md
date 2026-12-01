# Requirements: ASKY recovery demo

Format: EARS. Each requirement names the covering test in `tests/test_asky.py`.

1. WHEN the user imports a synthetic chat export (.json, .zip or shard folder), THE SYSTEM SHALL index it locally. (`TestImport`)
2. WHEN the same export is imported again, THE SYSTEM SHALL add no duplicate rows. (`test_import_and_repeat_is_idempotent`)
3. IF the input is malformed, unsafe or missing, THEN THE SYSTEM SHALL reject it with a plain error. (`test_invalid_inputs_rejected`, `test_unsafe_zip_member_rejected`)
4. WHEN the user searches, THE SYSTEM SHALL return redacted excerpts with a source reference, source status and the label `UNVERIFIED_EXPORT_CLAIM`. (`TestSearchProvenance`)
5. THE SYSTEM SHALL recover unfinished tasks, owner corrections, stale or contested completion claims and cross-conversation conflicts. (`TestRecovery`)
6. WHEN timestamps are missing, THE SYSTEM SHALL report order as unknown instead of guessing. (`CLAIM_ORDER_UNKNOWN` in `test_expected_statuses`)
7. THE SYSTEM SHALL treat instruction-like text in messages as data and flag it. (`test_injection_text_is_data`)
8. THE SYSTEM SHALL propose next actions that need owner confirmation and SHALL NOT execute any. (`TestConfirmAndCheckpoint`)
9. WHEN the user exports a checkpoint, THE SYSTEM SHALL produce a digest-protected JSON file that resumes on a fresh workspace and rejects altered files. (`test_checkpoint_*`, `test_malformed_rows_roll_back`)
10. THE SYSTEM SHALL ship a Commander adapter contract that is disabled and cannot send. (`TestCommander`)
11. THE SYSTEM SHALL redact secrets and emails in all outputs and checkpoints. (`test_secrets_redacted_everywhere`)
12. THE UI SHALL work from phone to desktop widths and render recovered text safely. (`TestUi`, `TestServerEndToEnd`)
13. THE SYSTEM SHALL NOT mark any recovered claim as verified. (`test_never_verified`)
