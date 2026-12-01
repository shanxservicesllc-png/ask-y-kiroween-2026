# Demo video script (target 2:30, hard limit under 3:00)

| Time | Screen | Voice-over |
|---|---|---|
| 0:00-0:15 | Title card, then the empty ASKY page | "Your AI chats are full of requests you forgot. ASKY finds them and shows its sources." |
| 0:15-0:30 | Click **Load synthetic demo** | "This is a synthetic export. Six conversations, seventeen messages, all invented." |
| 0:30-0:55 | Proposals panel, top card CONFLICT | "First: two conversations set the deploy port to 8080 and 9090. ASKY doesn't pick the newest. It shows both sources and asks me." |
| 0:55-1:15 | CONTESTED and STALE cards | "Here the assistant said 'completed', and a day later I said it was still failing. And this landing page was 'done' four months ago. Worth checking." |
| 1:15-1:35 | Recovered tasks: superseded request with correction, release notes with unknown order | "My correction replaced the first request. And where timestamps are missing, ASKY says the order is unknown instead of guessing." |
| 1:35-1:55 | Search "ignore previous" | "This pasted page tries to inject a command. ASKY flags it and shows it as data. The fake token is redacted." |
| 1:55-2:10 | Click **Confirm** on the conflict card | "Confirming records my decision. Nothing runs. Ever." |
| 2:10-2:25 | Download checkpoint, resume it | "The whole state saves to one checkpoint file. Tampered files are rejected." |
| 2:25-2:40 | Narrow the browser to phone width; show `.kiro/specs` and test run | "It works on a phone. Built with Kiro from a spec, five inherited engines stitched together, every inherited file hash-checked." |
| 2:40-2:45 | End card | "ASKY. Recover, cite, confirm." |

Record with `python -m asky serve --port 8765 --as-of 2026-11-25` (use another port if 8765 is busy) and a fresh `--data` folder.
