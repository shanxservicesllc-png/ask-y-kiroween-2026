"""Optional Commander adapter contract. DISABLED in this edition.

The contract describes how a user-confirmed proposal could be handed to an external
orchestrator. No transport exists: this module imports no network code and submit()
always refuses. Enabling would require new code, so a config flag alone cannot turn it on.
"""
from __future__ import annotations

CONTRACT_VERSION = "asky-commander/1"


class CommanderDisabled(RuntimeError):
    pass


class DisabledCommander:
    enabled = False

    def describe(self) -> dict:
        return {"contract": CONTRACT_VERSION, "enabled": False, "transport": None,
                "reason": "Disabled in the competition edition; no external system is contacted."}

    def build_envelope(self, proposal: dict) -> dict:
        """Shape a CONFIRMED proposal into the contract envelope (data only, nothing is sent)."""
        conf = proposal.get("confirmation")
        if not conf or conf.get("decision") != "CONFIRMED":
            raise CommanderDisabled("proposal has no owner confirmation")
        return {"contract": CONTRACT_VERSION, "proposal_id": proposal["id"], "kind": proposal["kind"],
                "title": proposal["title"], "evidence_refs": list(proposal["evidence_refs"]),
                "owner_decision": "CONFIRMED", "decided_utc": conf["decided_utc"],
                "dispatch": "DISABLED", "auto_execute": False}

    def submit(self, envelope: dict) -> dict:
        return {"accepted": False, "reason": "Commander adapter is disabled", "sent": False}
