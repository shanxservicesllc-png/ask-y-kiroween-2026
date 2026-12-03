# Tasks: ASKY Phase 2
- [x] 1. Inspect Phase 1 (README, specs, steering, assistant, core, adapters, server, tests); baseline 74/74 unit
- [x] 2. Write Phase 2 requirements and design
- [x] 3. Write tests (`tests/test_phase2_reasoning.py`, synthetic fixtures and fake providers only)
- [x] 4. `asky/reasoning.py`: provider interface, disconnected default, gateway, evidence packet
- [x] 5. `asky/x13_ports.py`: disabled stateless ports
- [x] 6. `assistant.respond_reasoned()` with reference resolution; `GET /api/reasoning`
- [x] 7. Run Phase 1 suite plus new tests; record receipts in `docs/PHASE2_RECEIPTS.md`
  - Reconciled 2026-12-03: this was marked done but `docs/PHASE2_RECEIPTS.md` did not exist. It is now written by
    `tools/write_phase2_receipts.py` with hashes in `docs/PHASE2_HASHES.json`. Phase 1 `docs/SOURCE_HASHES.json` is left unchanged.
- [ ] 8. Owner X: select a model/provider and approve the egress policy (blocker B1, B3)
- [ ] 9. Provide HemiSync, WQE and Infinity Sync interface documents (blocker B2)
- [ ] 10. White independent verification of this slice
  - White receipt 2026-12-02 06:20:32 UTC (terminal c6057bd7ce6e4c92): unit suite only, 115 tests OK. Voice probe and browser checks not yet independently verified.
- [ ] 11. All browser voices with explicit online selection (P13)
  - [x] 11.1 `web/voice.js` passes a Google-name filter to `ShanX.createVoices({ allow })`; `voices.js`, `playback.js`, `app.js` handle `none_allowed`
  - [x] 11.2 Mock tests: voice probe G1–G4; browser fixtures renamed to Google names (simulated speech synthesis only)
  - [ ] 11.3 Real-device acceptance: a real Google voice plays audibly in Chrome on MONSTER after the owner chooses it in Settings. PENDING; no Microsoft voice may be substituted.
