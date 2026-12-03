"""Phase 2 X13 ports: HemiSync, WQE, Infinity Sync, Commander authorization. ALL DISABLED.

These are interface stubs only. No specification for the real systems is readable in this
workspace, so no behaviour is invented. Every operation refuses with NotConnected. The classes
hold no state and write nothing: canonical tasks, leases and delivery/ACK records belong to those
systems, and ASKY must not keep a parallel ledger of them.
"""
from __future__ import annotations


class NotConnected(RuntimeError):
    pass


class _Port:
    key = ""
    label = ""

    def status(self) -> dict:
        return {"state": "NOT_CONNECTED", "connected": False,
                "detail": f"{self.label} is not connected. Nothing is sent, read or stored."}

    def _refuse(self, op: str):
        raise NotConnected(f"{self.label} is not connected; '{op}' was not performed.")


class HemiSyncPort(_Port):
    key, label = "hemisync", "HemiSync (canonical tasks)"

    def canonical_tasks(self):
        self._refuse("canonical_tasks")

    def record_task(self, task):
        self._refuse("record_task")


class WqePort(_Port):
    key, label = "wqe", "WQE (leases)"

    def acquire_lease(self, task_id, owner):
        self._refuse("acquire_lease")

    def release_lease(self, lease_id):
        self._refuse("release_lease")


class InfinitySyncPort(_Port):
    key, label = "infinity_sync", "Infinity Sync (delivery and ACK)"

    def deliver(self, message):
        self._refuse("deliver")

    def ack(self, delivery_id):
        self._refuse("ack")


class CommanderAuthorizationPort(_Port):
    key, label = "commander", "Commander authorization"

    def authorize(self, envelope):
        self._refuse("authorize")


class PortSet:
    def __init__(self):
        self.hemisync = HemiSyncPort()
        self.wqe = WqePort()
        self.infinity_sync = InfinitySyncPort()
        self.commander = CommanderAuthorizationPort()

    def status(self) -> dict:
        return {p.key: p.status() for p in (self.hemisync, self.wqe, self.infinity_sync, self.commander)}
