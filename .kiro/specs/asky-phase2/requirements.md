# Requirements: ASKY Phase 2 (isolated workspace "KW ASKY Phase 2")

Authorized by Owner X; White/Moonstone handoff. Copied from accepted Phase 1 (79/79 SHA256 matches). Baseline before any Phase 2 change: 74/74 unit tests pass (`python -B -m unittest discover -s tests`). Format: EARS. Each requirement names its covering test in `tests/test_phase2_reasoning.py`.

## Scope of this slice

Provider-neutral reasoning integration with explicit disconnected and failure behaviour, plus the inherited-requirement recovery list. **No model or provider is selected.** No cloud call, credential, real execution, permission change, deploy or edit outside this folder.

## Recovered requirements (Owner brief, status in this slice)

| ID | Requirement | Status |
|---|---|---|
| R1 | Real contextual conversation | PARTIAL: deterministic reference resolution (R7). Model-based context needs a provider (not selected). |
| R2 | Intent recognition | Phase 1 intent router retained unchanged. Model-based intent: BLOCKED on provider selection. |
| R3 | References and corrections | PARTIAL: "the second one", "that", "it" resolve against the previous answer; Phase 1 "I meant ..." retained. |
| R4 | Evidence-based reasoning beyond literal keywords | CONTRACT ONLY: evidence packet and citation validation exist; the reasoning itself needs a provider. |
| R5 | Distinguish historical recovered tasks, next actions and UNKNOWN | IMPLEMENTED in the evidence packet (P4). |
| R6 | Preserve interface, voice, themes, checkpoints, five inherited engines, authorship | Unchanged files; Phase 1 suite is the regression check (P12). |

## Phase 2 requirements

- P1. WHERE no provider is configured, THE SYSTEM SHALL report reasoning state `DISCONNECTED`, `model_used: false`, and SHALL answer from imported history only, saying so. (`TestDisconnected`)
- P2. THE SYSTEM SHALL define a provider-neutral interface (`ModelProvider`: `name`, `egress`, `complete`) so any model can be attached without changing callers. (`TestGateway.test_provider_neutral`)
- P3. WHEN a provider fails (raises, times out, returns malformed output, returns uncited output, or tries to request actions), THE SYSTEM SHALL return an explicit failure state (`PROVIDER_ERROR`, `TIMEOUT`, `INVALID_RESPONSE`), SHALL NOT present any model text as an answer, and SHALL fall back to the local evidence answer. (`TestFailure`)
- P4. THE SYSTEM SHALL build the evidence packet from the existing `recover()` and `proposals()` output, in three separate sections: `historical_recovered`, `next_actions`, `unknown`. A next action SHALL NOT appear as historical, and no item SHALL be `VERIFIED`. (`TestEvidencePacket`)
- P5. THE SYSTEM SHALL redact the packet and the model answer, and SHALL pass recovered text only inside the `data` field, never inside `instructions`. (`TestEvidencePacket.test_injection_stays_data`, `test_redaction`)
- P6. THE SYSTEM SHALL only accept a model answer whose citations all name evidence ids in the packet; it SHALL label the answer `MODEL_INFERENCE` with verification `UNKNOWN`. (`TestGateway`)
- P7. THE SYSTEM SHALL resolve ordinal and pronoun references ("the second one", "that") against the previous answer and SHALL answer `UNKNOWN` when the reference cannot be resolved. (`TestReferences`)
- P8. THE SYSTEM SHALL refuse any provider whose `egress` is not `none` (state `BLOCKED_EGRESS`), SHALL never read credentials or environment variables, and SHALL import no network module. (`TestEgress`, `TestIsolation`)
- P9. THE SYSTEM SHALL expose HemiSync (canonical tasks), WQE (leases), Infinity Sync (delivery/ACK) and Commander authorization only as disabled ports returning `NOT_CONNECTED`. They SHALL hold no state and SHALL NOT create a ledger. (`TestPorts`)
- P10. THE SYSTEM SHALL NOT let model output create, confirm or dispatch a proposal; confirmation remains an owner action. Commander stays disabled. (`TestAuthority`)
- P11. WHERE the reasoning gateway is queried by HTTP, THE SYSTEM SHALL report status only (`GET /api/reasoning`); there SHALL be no endpoint that sends history to a provider. (`TestServer`)
- P12. THE SYSTEM SHALL keep all Phase 1 checks passing and the five inherited files byte-identical. (full suite, `TestLineage`)
- P13. (Owner X, Phase 2) THE SYSTEM SHALL list and speak with Google voices only. A non-Google voice (for example a Microsoft voice on Windows) SHALL NOT be listed or used, not even as a fallback; WHERE the browser offers no Google voice, THE SYSTEM SHALL speak nothing and say why (`none_allowed`). Windows settings SHALL NOT be changed. An online Google voice SHALL be used only when the user chooses it. (`tools/voice_probe.cjs` G1–G4, simulated; real playback: task 11.3, pending)

## Blockers (not solvable inside this slice)

- B1. No model/provider selected: no real reasoning, intent or contextual language can be tested. Needs an Owner X decision.
- B2. HemiSync, WQE and Infinity Sync have no readable specification in this workspace, so only disabled ports with `NOT_CONNECTED` exist. The Phase 1 spec already notes the HemiSync record was not readable here. Needs the interface documents.
- B3. Cloud egress policy: any remote provider needs Owner X approval of what history may leave the device.
