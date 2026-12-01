# How Kiro was used

**Spec-driven build.** `.kiro/specs/asky-recovery/` holds the requirements (EARS format, each mapped to a test), the design and the task list. Kiro worked task by task from that list. The design file records the decisions made along the way, such as keeping timestamps `UNKNOWN` and never proposing alternate-branch requests.

**Steering.** `.kiro/steering/` has three always-on files: product rules (candidates only, recovered text is data, owner confirms), engineering rules (stdlib only, inherited files read-only, loopback server, textContent-only UI, port 0 for tests) and public-safety rules (synthetic data only, disclose inherited work, no publishing without the owner). These kept Kiro from editing the inherited engines and from treating injected text in fixtures as instructions.

**Hook.** `.kiro/hooks/tests-on-save.kiro.hook` asks the agent to rerun the test suite after edits to `asky/` or `web/`.

**Agent work that changed the design.**
- The first recovery run listed "The deploy port should be 9090." as a task. The cause was the inherited classifier treating "deploy" as an imperative verb. Kiro added a statement guard in the adapter instead of editing the inherited file.
- The inherited `cold_cases.build_case` needs an absolute database path. Kiro resolved the path in the adapter.
- Conflict values first kept a trailing period ("8080."). A test caught it and the adapter now strips trailing punctuation.
- A live smoke test first targeted a port already used by another local service. Kiro switched tests to OS-assigned ports and did not touch the other service.

**Phase 1 integration (KW ASKY Integrated, 2026-11-30).** Kiro built the integrated edition from `.kiro/specs/askY-integrated-phase1/`. It adapted the established Ask Y v0.8 interface, wrote the continuity layer and the conversation layer, and wrote the browser, operational and voice-probe tests. An independent reviewer (White) found defects in four review rounds. Each was fixed, and each fix is now a permanent regression test:
- client-id reuse returning the wrong answer, a migration failure on older databases, restore reporting "verified" despite a content mismatch, deleted memory coming back, and restored metadata skipping redaction;
- a browser test measuring the sidebar before its animation finished, and checkpoint downloads re-serialized by the browser (`1794992400.0` became `1794992400`, which broke the digest);
- voice recovery that could loop, and later could make zero attempts when a result arrived before `onstart`. Kiro's own diagnosis of the instance log found that callbacks from a replaced instance were updating the new instance's health.

Several runs finished without a summary receipt. At first Kiro blamed its own terminal for ending the process. The real cause turned out to be the acceptance runner: it decoded Node's output with the Windows code page, crashed on a curly quote, and so never wrote the browser receipt or the summary. The runner now decodes as UTF-8. Every stage writes its own receipt file, so the results can be checked independently.

**Owner X physical acceptance (2026-12-01).** Owner X approved the design and reported defects from real use. Before changing anything, Kiro took a rollback checkpoint and measured the listening layout on the unchanged code. The listening notice was 900 px tall and the conversation 0 px. The cause was a CSS class collision: the notice type "info" also matched the details panel's full-height `.info`. Kiro fixed the cause instead of hiding the notice.

Kiro then:
- split the voice code into reusable ShanX components;
- moved the Y orb into the brand position;
- rebuilt playback so the speaker button pauses and resumes instead of restarting;
- added a compact player that shows only real timeline information, and voice settings;
- removed the 3,500- and 700-character spoken-text cuts and the 6,000-character input cap;
- added separate connectivity indicators and the ShanX/Kiro credits;
- added the optional Kiroween theme (owner addendum, section 15).

The new deterministic probe found one more defect along the way: a media session's snapshot read text parts that don't exist for audio files. The first browser run found one app defect: the header lost its "history only" wording after each request. It also found three test defects (repeated top-level `const` in evaluations, and two oscillators logged per sound cue). Each was diagnosed from its receipt before rerunning.

**White acceptance follow-up (2026-12-01).** White found two issues, and Kiro fixed both after first taking a rollback checkpoint.
- **Implicit default voice (a real defect).** With an online-only voice list, Ask Y's automatic choice was correctly empty, but playback still handed the browser an utterance with no voice, which lets the browser use its own default, possibly online. Kiro made the reusable voice contract strict. Every utterance now gets an explicitly resolved local voice, or the user's explicit choice. Otherwise nothing is spoken and the user is told why. Kiro added ten deterministic probe cases and five browser checks, and reran White's own probe unchanged.
- **Refresh regression (a test timing issue).** It counted messages before the app had finished restoring them. It now waits for the app's startup marker and compares the page with the server's exact ordered text.

**Owner X physical acceptance of vfix4 (Dec 1 EST).** After a 38-minute live review, Owner X accepted most behaviour and asked for twelve scoped corrections. Kiro first confirmed the source was byte-identical to the reviewed snapshot (78 manifest files) and took a verified rollback. It then made the corrections (spec section K): a wider composer, a clear ✕ whose result survives a refresh, a draggable part slider that previews before seeking, a status chip that responds to taps, line-by-line speech with pauses and without source codes, the restored draft size, uncropped image previews with a viewer, returning to the conversation when an answer arrives, local times (including the checkpoint file name), a picker that starts in Downloads where supported, and hidden test consoles. The top Y orb was inspected and reported, not changed. Each correction has a browser, probe or unit check.

**Inherited Kiro work.** `inherited/kiro_task_intent.py` was generated by Kiro in the earlier pilot (2026-11-13) and is reused unchanged.
