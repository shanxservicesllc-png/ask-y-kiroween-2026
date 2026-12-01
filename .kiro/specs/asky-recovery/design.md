# Design: ASKY recovery demo

```
web/ (static UI) -> asky/server.py (127.0.0.1, stdlib) -> asky/core.py Workspace
                                                         |-> asky/adapters.py -> inherited/*.py (read-only)
                                                         |-> asky/commander.py (disabled)
                                                         `-> data/asky.sqlite3 (local, git-ignored)
```

## Inherited engines
| File | Used for |
|---|---|
| `living_stack.py` | Export reading, safe ZIP handling, SQLite index, search, secret patterns |
| `cold_cases.py` | Read-only per-conversation evidence timeline with source references |
| `provenance_gate.py` | Fixity and privacy gate on each imported source |
| `kiro_task_intent.py` | Base intent classifier (called through the guard below) |
| `kw_owner_intent_corrections.py` | Guard that turns classifier output into task yes/no |

## New competition logic
- Task statuses: `OPEN_UNVERIFIED`, `CLAIMED_DONE_UNVERIFIED`, `STALE_CLAIM`, `CONTESTED_CLAIM`, `CLAIM_ORDER_UNKNOWN`, `SUPERSEDED_CANDIDATE`. Verification is always `UNKNOWN`.
- Statement guard: the inherited classifier treats "deploy" in "The deploy port should be 8080." as a verb. The adapter drops plain statements from the task list.
- Conflicts: the last "X should be V" statement per conversation is compared across conversations. Differences stay `CONFLICT_UNRESOLVED`; the newest is not assumed right.
- Provenance: export timestamps stay `UNKNOWN` because the export is its own only witness. Privacy is `APPROVED` only when the user declares the file synthetic; otherwise `RESTRICTED_HOLD`.
- Proposals: ranked, step text is a fixed template (never copied from messages), `auto_execute: false`. Alternate-branch and superseded requests are listed but not proposed.
- Checkpoint: `{format, version, body{sources, messages (redacted), confirmations}, digest}`. Resume checks format, version and SHA256 digest, then inserts in one transaction. Resumed sources report no fixity re-check.
- `as_of` makes stale checks repeatable for demos and tests.
- Server: loopback only, Host header allowlist, `X-ASKY: 1` header on POST (blocks simple cross-site form posts), CSP `default-src 'self'`.
