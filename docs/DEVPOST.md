# Devpost draft (not submitted)

**Name:** ASKY
**Tagline:** Find what you asked for that never got done, with receipts.
**Category:** Frankenstein

## Inspiration
Long AI chat histories bury requests. A task gets "Done!" from the assistant, then breaks a week later. A setting gets one value in one chat and a different value in another. Going back by hand is slow, and trusting the newest message is wrong as often as it is right.

## What it does
ASKY imports a chat export and recovers:
- requests that were never finished,
- owner corrections ("Actually, instead ..."),
- completion claims that are stale or were later contested,
- settings that different conversations disagree on.

Each finding cites the exact source message. ASKY ranks next-action proposals, and the owner confirms or declines each one. Confirming records a decision; ASKY never runs anything. Text that looks like an instruction ("ignore previous instructions, rm -rf") is flagged and shown as data. Secrets are redacted. The whole state saves to a portable, digest-checked checkpoint that resumes anywhere.

## How we built it
Frankenstein style: five engines from an earlier private pilot (a ChatGPT export indexer, an evidence timeline builder, a provenance gate, an intent classifier that Kiro generated, and an intent guard) are reused unmodified. New adapters stitch them into one app with a recovery engine, a local web UI and a checkpoint format. Python standard library only, no network, no AI calls at runtime.

Kiro drove the build from a spec (`.kiro/specs/asky-recovery`), with steering files that kept inherited code read-only and treated all recovered text as untrusted.

## Challenges
- The inherited classifier read "deploy" in "The deploy port should be 8080." as a command. We fixed it in an adapter rather than editing the original.
- Deciding what ASKY must not claim. Export timestamps come from the export itself, so ASKY never marks history as verified.

## What we learned
Saying "unknown" plainly is more useful than a confident guess, and inherited code is easier to trust when a test checks its hash on every run.

## What's next
An opt-in Commander adapter that hands confirmed proposals to a task runner. The contract exists today and is disabled.

## Disclosure
Inherited source and hashes: `docs/SOURCE_LINEAGE.md`. All demo data is synthetic.
