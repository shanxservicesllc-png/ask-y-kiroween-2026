# Design: ASKY Phase 2 reasoning integration

```
assistant.respond_reasoned() -> assistant.respond()            (Phase 1 local answer, always computed)
        |                  \-> reasoning.build_evidence_packet(ws)   (recover() + proposals(), redacted)
        |                  \-> ReasoningGateway.reason(...)    -> ModelProvider.complete()   (none selected)
        `-> x13_ports (HemiSync / WQE / Infinity Sync / Commander): disabled, stateless
```

- `asky/reasoning.py`: standard library only, no network import, no `os.environ`, no file or database writes.
- Default provider: `DisconnectedProvider`. It always raises `ProviderUnavailable`; the gateway reports `DISCONNECTED`.
- Gateway order: egress check, request build, provider call in a worker thread with a timeout, response validation, redaction. Any failure returns a state and no model text.
- Request: `{"instructions": <fixed text>, "question": <redacted>, "data": <packet>}`. Recovered text appears only in `data`.
- Response contract: `{"answer": str, "citations": [evidence ids]}`. Extra action keys (`actions`, `tool_calls`, `commands`, `execute`, `proposal_id`, `confirm`) invalidate the response.
- Result: `{state, model_used, provider, answer, citations, label, verification, executed: false, detail}`.
- Evidence classes: `HISTORICAL_RECOVERED` (task, correction, conflict from history), `NEXT_ACTION` (proposal needing owner confirmation), `UNKNOWN` (items whose order or status cannot be established, plus the standing fact that nothing is verified).
- Reference resolution is deterministic and local. It reads the previous answer's items; it never calls a model.
- Authority: the gateway has no handle on `Workspace.confirm`, the Commander, or any port. Nothing it returns is executed.
- No new ledger: Phase 2 adds no tables and no files. Canonical tasks, leases and delivery records belong to HemiSync, WQE and Infinity Sync, which are not connected.
