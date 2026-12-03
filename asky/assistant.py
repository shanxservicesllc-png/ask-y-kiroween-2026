"""Ask Y conversation layer (Phase 1).

Routes a plain-language message to capabilities that already exist (recovery, conflicts,
proposals, search, memory) and answers only from the user's imported history. There is no
language model: when a question cannot be answered from that history, the answer says so.
Recovered text is returned as quoted data and is never followed as an instruction.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone

from . import adapters as A
from . import reasoning as R
from .core import AskyError, Workspace

LIMITS = {"brief": 3, "standard": 5, "detailed": 12}

STATUS_WORDS = {
    "OPEN_UNVERIFIED": "Still open",
    "CLAIMED_DONE_UNVERIFIED": "Said to be done, not checked",
    "STALE_CLAIM": "Old completion claim",
    "CONTESTED_CLAIM": "Disputed after it was marked done",
    "CLAIM_ORDER_UNKNOWN": "Order of events unknown",
    "SUPERSEDED_CANDIDATE": "Replaced by your correction",
    "CONFLICT_UNRESOLVED": "Conversations disagree",
}

_I = re.I
INTENTS = [
    ("stop", re.compile(r"^\s*(stop|cancel|halt|be quiet|shh+)\b[.!]*\s*$", _I)),
    ("remember", re.compile(r"^\s*(?:please\s+)?(?:remember|note|keep in mind)\s+(?:that\s+)?(?P<fact>.{3,})$", _I)),
    ("recall", re.compile(r"\b(what do you (?:remember|know about me)|my preferences|what have i told you|your memory)\b", _I)),
    ("help", re.compile(r"^\s*(hi|hello|hey|help|what can you do|how does this work|what is ask ?y)\b", _I)),
    ("conflicts", re.compile(r"\b(conflict\w*|disagree\w*|contradict\w*|inconsisten\w*|mismatch\w*)\b", _I)),
    ("next", re.compile(r"\b(what should i do|what(?:'s| is) next|next (?:step|action)s?|what now|prioriti[sz]e|where do i start)\b", _I)),
    ("corrections", re.compile(r"\b(correction\w*|changed my mind|what did i change|i corrected)\b", _I)),
    ("stale", re.compile(r"\b(stale|outdated|old claims?|disputed|contested)\b", _I)),
    ("unfinished", re.compile(r"\b(unfinished|not (?:yet )?(?:done|finished)|open (?:tasks?|work|items?)|pending|"
                              r"left to do|to-?do|incomplete|still open|unfinished work|what(?:'s| is) left)\b", _I)),
    ("correction", re.compile(r"^\s*(?:no[,.]?\s+)?(?:i meant|what i meant (?:was|is)|correction:|sorry,? i meant)\s+(?P<rest>.+)$", _I)),
    ("brainstorm", re.compile(r"^\s*(what if|maybe we could|idea:|brainstorm\w*|just thinking|we might)\b", _I)),
    ("observation", re.compile(r"^\s*(i noticed|i see that|it looks like|it seems|fyi|just so you know|for the record)\b", _I)),
    ("why", re.compile(r"^\s*(why|how do you know|how did you decide|explain)\b", _I)),
    ("frustration", re.compile(r"^\s*(ugh+|argh+|this is (?:so )?(?:annoying|frustrating|useless|broken)|"
                               r"nothing works|i'?m (?:so )?(?:tired|frustrated|annoyed))\b", _I)),
]
STOP_WORDS = set("""a an the is are was were be been do does did i you me my we our your it its this that these
those to of in on at for with about from and or but not what which who whom when where why how can could
would should will please tell show find any anything something did there here have has had any all some
ask y asky""".split())


INTENT_RX = dict(INTENTS)


def files_only(n: int) -> dict:
    return _answer("attachments", "Files attached", files_note(n), tone="local")


def files_note(n: int) -> str:
    which = "their names, types and sizes" if n != 1 else "its name, type and size"
    return (f"{n} attached file{'s' if n != 1 else ''} stayed on your device. Ask Y stored only "
            f"{which}; the contents were not sent or analyzed.")


def classify(text: str) -> str:
    for name, rx in INTENTS:
        if rx.search(text):
            return name
    return "search"


def _ref(source_ref: str) -> str:
    """A short, readable citation; the full reference stays in the technical details."""
    parts = source_ref.split("/")
    return parts[-1] if parts else source_ref


def _parse_utc(iso):
    if not iso or not isinstance(iso, str) or len(iso) < 16:
        return None    # date-only or missing: no time of day to convert
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _local_date(iso, default=None):
    """Owner-facing date in this computer's local time zone. Stored values stay UTC."""
    dt = _parse_utc(iso)
    if dt is None:
        return (iso or "")[:10] or default
    return dt.astimezone().strftime("%Y-%m-%d")


def _local_time(iso, default="time unknown"):
    """Owner-facing date and time, local to this computer (Ask Y runs on the owner's computer)."""
    dt = _parse_utc(iso)
    if dt is None:
        return iso or default
    return dt.astimezone().strftime("%Y-%m-%d %H:%M %Z").strip()


def _item(text, label, when=None, source_ref=None, details=None, injection=False):
    return {"text": text, "label": label, "when": when, "source": _ref(source_ref) if source_ref else None,
            "source_ref": source_ref, "details": details or {}, "injection_suspected": bool(injection)}


def _answer(intent, title, summary, items=None, note=None, actions=None, tone="evidence"):
    items = items or []
    speech = summary + (" " + ". ".join(i["text"] for i in items[:3]) if items else "")
    return {"intent": intent, "tone": tone, "title": title, "summary": summary, "items": items,
            "note": note, "actions": actions or [], "speech": speech, "executed": False}


def _has_history(ws: Workspace) -> bool:
    return bool(ws._conversation_ids())


NO_HISTORY = ("I don't have any of your chat history yet, so I can't answer that from evidence. "
              "Load the sample history or import a chat export to start.")


def respond(ws: Workspace, text: str, as_of=None, detail: str = "standard") -> dict:
    if not isinstance(text, str) or not text.strip():
        raise AskyError("Type or say something for Ask Y first.")
    text = text.strip()
    limit = LIMITS.get(detail, 5)
    intent = classify(text)

    if intent == "correction":
        rest = INTENT_RX["correction"].search(text).group("rest").strip()
        inner = respond(ws, rest, as_of, detail)
        inner["note"] = ((inner.get("note") or "") + " I treated your message as a correction of what you said "
                         "before. Your earlier message is kept unchanged in the conversation.").strip()
        inner["intent"] = "correction:" + inner["intent"]
        return inner
    if intent == "brainstorm":
        return _answer("brainstorm", "Noted as an idea",
                       "I've kept this as brainstorming, not as a request, so nothing was added to your work or "
                       "decisions. Say \"remember that ...\" if you want me to keep it.", tone="info")
    if intent == "observation":
        return _answer("observation", "Noted",
                       "I've taken this as an observation, not an instruction, so nothing was changed. "
                       "Ask me a question about it if you'd like me to check your history.", tone="info")
    if intent == "stop":
        return _answer("stop", "Stopped", "Nothing is running. Ask Y doesn't run tasks, so there was nothing else to stop.",
                       tone="info")
    if intent == "frustration":
        return _answer("frustration", "That sounds frustrating",
                       "I've noted it and haven't changed or run anything. Tell me what you were trying to find, "
                       "or ask \"what's unfinished?\" and I'll show what your history says.", tone="info")
    if intent == "help":
        return _answer("help", "Here's what Ask Y can do now",
                       "I read the chat history you import and help you pick up where you left off. "
                       "Every answer points to the message it came from.",
                       [_item("Find unfinished requests and work that was marked done but later disputed.", "Available"),
                        _item("Spot settings your conversations disagree on.", "Available"),
                        _item("Suggest next steps. You decide; I never carry anything out.", "Available"),
                        _item("Remember things you tell me, and keep your corrections.", "Available"),
                        _item("Search your history by words.", "Available")],
                       note="Not connected yet: AI reasoning, reading the contents of photos, videos, audio and PDFs, "
                            "and X13 services such as HemiSync. I'll say so instead of guessing.",
                       actions=[] if _has_history(ws) else [{"type": "load_demo", "label": "Load sample history"}],
                       tone="info")
    if intent == "remember":
        fact = INTENT_RX["remember"].search(text).group("fact").strip().rstrip(".")
        m = ws.remember(fact, "You told Ask Y in conversation")
        if m["duplicate"]:
            return _answer("remember", "I already have that",
                           "You told me this before, so I didn't save a second copy.",
                           [_item(m["corrected_text"] or m["text"], "Remembered", _local_date(m["created_utc"]))], tone="info")
        return _answer("remember", "Saved to memory",
                       "I'll keep this as something you told me. I haven't checked whether it's true.",
                       [_item(m["text"], "You told me", _local_date(m["created_utc"]))],
                       note="You can correct or remove it under Memory.", tone="info")
    if intent == "recall":
        mem = ws.memory()
        if not mem:
            return _answer("recall", "I don't remember anything yet",
                           "You haven't asked me to remember anything. Say \"remember that ...\" to add something.",
                           tone="unknown")
        items = [_item(m["corrected_text"] or m["text"],
                       "Corrected by you" if m["corrected_text"] else "You told me",
                       _local_date(m["corrected_utc"] or m["created_utc"]),
                       details={"Original": m["text"], "Where it came from": m["origin"],
                                "Status": m["status"]}) for m in mem]
        return _answer("recall", f"I remember {len(mem)} thing{'s' if len(mem) != 1 else ''}",
                       "These are things you told me. None of them have been checked.", items[:limit], tone="info")

    if not _has_history(ws):
        return _answer(intent, "No history yet", NO_HISTORY, tone="unknown",
                       actions=[{"type": "load_demo", "label": "Load sample history"},
                                {"type": "import", "label": "Import a chat export"}])

    rec = ws.recover(as_of)
    if intent == "unfinished":
        open_ = [t for t in rec["tasks"] if t["branch"] == "ACTIVE" and t["status"] != "SUPERSEDED_CANDIDATE"]
        if not open_:
            return _answer(intent, "Nothing unfinished found", "I didn't find open requests in your history.",
                           tone="unknown")
        items = [_task_item(t) for t in open_]
        return _answer(intent, f"I found {len(open_)} unfinished or unchecked request{'s' if len(open_) != 1 else ''}",
                       "None of these are confirmed done. Expand one to see where it came from.", items[:limit],
                       note=_more(len(items), limit))
    if intent == "conflicts":
        if not rec["conflicts"]:
            return _answer(intent, "No conflicts found",
                           "Your conversations don't disagree on any setting I can detect.", tone="unknown")
        items = []
        for cf in rec["conflicts"]:
            vals = "; ".join(f'{a["conversation_id"]} says {a["value"]}' for a in cf["claims"])
            items.append(_item(f'"{cf["subject"]}": {vals}', STATUS_WORDS["CONFLICT_UNRESOLVED"],
                               source_ref=cf["claims"][0]["source_ref"],
                               details={**{f'Source {i + 1}': a["source_ref"] for i, a in enumerate(cf["claims"])},
                                        "Status code": cf["status"]}))
        return _answer(intent, f"{len(items)} setting{'s' if len(items) != 1 else ''} with conflicting values",
                       "I won't pick the newest one for you. Choose the right value under Next actions.", items[:limit])
    if intent == "next":
        props = ws.proposals(as_of)
        pending = [p for p in props if not p["confirmation"]]
        if not pending:
            return _answer(intent, "No decisions waiting",
                           "You've decided on every suggestion so far." if props else "I have no suggestions yet.",
                           tone="unknown")
        items = [_item(p["action"], "Needs your decision", details={"Why": p["reason"], "Related": p["title"],
                       "Evidence": ", ".join(p["evidence_refs"]), "Kind": p["kind"]},
                       source_ref=p["evidence_refs"][0], injection=p["injection_suspected"]) for p in pending]
        return _answer(intent, f"{len(pending)} decision{'s' if len(pending) != 1 else ''} to make, most important first",
                       pending[0]["action"] + ". " + pending[0]["reason"], items[:limit],
                       note="Confirming records your decision. Ask Y doesn't carry out the work.",
                       actions=[{"type": "open_panel", "label": "Open next actions"}])
    if intent == "corrections":
        corr = rec["corrections"]
        if not corr:
            return _answer(intent, "No corrections found", "I didn't find messages where you corrected an earlier request.",
                           tone="unknown")
        items = [_item(c["excerpt"], "Your correction", _local_date(c["timestamp_iso"]), c["source_ref"])
                 for c in corr]
        return _answer(intent, f"You corrected yourself {len(items)} time{'s' if len(items) != 1 else ''}",
                       "Your original request is kept alongside each correction.", items[:limit])
    if intent == "stale":
        sel = [t for t in rec["tasks"] if t["status"] in ("STALE_CLAIM", "CONTESTED_CLAIM")]
        if not sel:
            return _answer(intent, "No old or disputed claims", "Nothing marked done looks stale or disputed.",
                           tone="unknown")
        return _answer(intent, f"{len(sel)} completion claim{'s' if len(sel) != 1 else ''} to double-check",
                       "These were marked done, but they are old or you objected later.",
                       [_task_item(t) for t in sel][:limit])
    if intent == "why":
        return _answer(intent, "How Ask Y decides",
                       "Each label comes from what your history shows, not from a guess.",
                       [_item("Still open: you asked for it and no later message says it was done.", "Rule"),
                        _item(f'Old completion claim: marked done more than {rec["stale_days"]} days before today.', "Rule"),
                        _item("Disputed: marked done, then you said it still wasn't working.", "Rule"),
                        _item("Order unknown: the messages have no timestamps, so I can't tell what came first.", "Rule"),
                        _item("Conversations disagree: two chats give different values for the same setting.", "Rule")],
                       note="Nothing is ever marked verified. A chat saying \"done\" is a claim, not proof.", tone="info")

    # search, plus requests to do something Ask Y cannot do
    is_request, _, _ = A.owner_task_intent(text)
    # Search terms are whole words up to 60 characters; a long message is still stored in full.
    words = [w for w in re.findall(r"[A-Za-z0-9][\w.-]{2,59}(?![\w.-])", text) if w.lower() not in STOP_WORDS]
    hits, used = [], None
    for w in sorted(words, key=len, reverse=True)[:4]:
        found = ws.search(w, 25)["hits"]
        if found:
            hits, used = found, w
            break
    pre = ("That sounds like a request to do something. Ask Y can't carry out work yet, so nothing was run. "
           if is_request else "")
    if not hits:
        return _answer("search", "I couldn't find that in your history",
                       pre + "I searched your imported chats and found no matching messages. I won't guess.",
                       tone="unknown")
    items = [_item(h["excerpt"], {"user": "You said", "assistant": "Assistant said", "tool": "Pasted content"}
                   .get(h["role"], h["role"]), _local_date(h["timestamp_iso"]), h["source_ref"],
                   details={"Conversation": h["title"], "Source status": h["source_status"],
                            "Claim status": h["claim_status"]}, injection=h["injection_suspected"]) for h in hits]
    return _answer("search", f'{len(hits)} message{"s" if len(hits) != 1 else ""} mention "{used}"',
                   pre + "These are quotes from your history, not checked facts.", items[:limit],
                   note=_more(len(items), limit))


# ------------------------------------------------------------------ Phase 2: references and reasoning
_ORDINALS = {"first": 0, "1st": 0, "second": 1, "2nd": 1, "third": 2, "3rd": 2, "fourth": 3, "4th": 3,
             "fifth": 4, "5th": 4, "sixth": 5, "6th": 5, "seventh": 6, "7th": 6, "eighth": 7, "8th": 7,
             "ninth": 8, "9th": 8, "tenth": 9, "10th": 9, "last": -1}
ORDINAL_RX = re.compile(r"\b(" + "|".join(_ORDINALS) + r")\s+(?:one|item|result|task|request|suggestion|"
                        r"decision|message|thing)\b", _I)
NUMBER_RX = re.compile(r"\b(?:number|no\.|#)\s*(\d{1,2})\b", _I)
PRONOUN_RX = re.compile(r"\b(?:that|this) one\b|\b(?:about|is|was|with|do|does|did|explain) (?:that|it|this)"
                        r"\s*[?.!]*\s*$|^\s*(?:that|it|this)\s*[?.!]*\s*$", _I)


def resolve_reference(text: str, prior: dict | None) -> dict:
    """Deterministic, local reference resolution against the previous answer. Never calls a model.

    Returns state RESOLVED (with the item), UNKNOWN (a reference that cannot be resolved) or
    NO_REFERENCE (the message does not refer back to a previous item)."""
    text = text if isinstance(text, str) else ""
    m, n = ORDINAL_RX.search(text), NUMBER_RX.search(text)
    if m:
        index = _ORDINALS[m.group(1).lower()]
    elif n:
        index = int(n.group(1)) - 1
    elif PRONOUN_RX.search(text):
        index = None
    else:
        return {"state": "NO_REFERENCE", "item": None, "index": None, "reason": "No reference to a previous item."}
    items = (prior or {}).get("items") or []
    if not items:
        return {"state": "UNKNOWN", "item": None, "index": None,
                "reason": "There is no previous answer with items to refer to."}
    if index is None:
        if len(items) != 1:
            return {"state": "UNKNOWN", "item": None, "index": None,
                    "reason": f"The previous answer had {len(items)} items, so \"that\" could mean any of them."}
        index = 0
    if not -len(items) <= index < len(items):
        return {"state": "UNKNOWN", "item": None, "index": None,
                "reason": f"The previous answer had only {len(items)} item{'s' if len(items) != 1 else ''}."}
    return {"state": "RESOLVED", "item": items[index], "index": index % len(items), "reason": None}


def respond_reasoned(ws: Workspace, text: str, gateway=None, as_of=None, detail: str = "standard",
                     prior: dict | None = None) -> dict:
    """Phase 1 answer (or a resolved reference) plus a separate, labelled reasoning result.

    The local evidence answer is always computed. Model output, if any, sits only under
    `reasoning`; nothing in it is executed, confirmed or dispatched."""
    gateway = gateway or R.ReasoningGateway()
    ref = resolve_reference(text, prior)
    if ref["state"] == "RESOLVED":
        answer = _answer("reference", "The item you mentioned",
                         "This is quoted from your history as shown in my last answer. It has not been checked.",
                         [ref["item"]])
    elif ref["state"] == "UNKNOWN":
        answer = _answer("reference", "I'm not sure which one you mean",
                         ref["reason"] + " Which one do you mean? You can say \"the first one\" or \"the second one\".",
                         tone="unknown")
    else:
        answer = respond(ws, text, as_of, detail)
    if gateway.status()["state"] == "READY":
        packet = R.build_evidence_packet(ws, as_of)
    else:  # no provider will be called, so no history is gathered for it
        packet = {"historical_recovered": [], "next_actions": [], "unknown": []}
    answer["reasoning"] = gateway.reason(text, packet)
    answer["executed"] = False
    return answer


def _task_item(t):
    d = {"Conversation": t["title"], "Status code": t["status"], "Branch": t["branch"]}
    if t["claim"]:
        d["Completion claim"] = f'{t["claim"]["excerpt"]} ({_local_time(t["claim"]["timestamp_iso"])})'
    for i, c in enumerate(t["corrections"]):
        d[f"Correction {i + 1}"] = c["excerpt"]
    return _item(t["excerpt"], STATUS_WORDS.get(t["status"], t["status"]),
                 _local_date(t["timestamp_iso"], "Date unknown"), t["source_ref"], d, t["injection_suspected"])


def _more(total, limit):
    return f"Showing {limit} of {total}. Choose \"Detailed\" in Settings to see more." if total > limit else None


def capabilities(ws: Workspace) -> list[dict]:
    """Truthful capability list for the status panel. Browser-side items are checked by the UI."""
    has = _has_history(ws)
    return [
        {"id": "history", "name": "Your chat history", "state": "ready" if has else "empty",
         "detail": "Imported and searchable on this computer." if has else "Nothing imported yet."},
        {"id": "recovery", "name": "Unfinished work and conflicts", "state": "ready", "detail": "Works on imported history."},
        {"id": "memory", "name": "Memory", "state": "ready", "detail": "Things you tell Ask Y, with your corrections."},
        {"id": "checkpoints", "name": "Checkpoints", "state": "ready", "detail": "Save and resume everything as one file."},
        {"id": "reasoning", "name": "AI reasoning", "state": "not_connected",
         "detail": "Answers come from your history only. No AI model is connected."},
        {"id": "media", "name": "Reading photos, video, audio, PDFs", "state": "not_connected",
         "detail": "Files can be previewed. Their contents are not analyzed."},
        {"id": "x13", "name": "HemiSync, WQE, Infinity Sync", "state": "not_connected", "detail": "Planned for Phase 2."},
        {"id": "commander", "name": "Commander", "state": "disabled", "detail": "Turned off in this edition."},
        {"id": "cost", "name": "Usage and cost", "state": "ready",
         "detail": "Runs on this computer. No paid services, no usage limits."},
    ]


def connectivity(ws: Workspace) -> dict:
    """Separate, truthful answers: the app, the imported history, an AI reasoning model, X13 systems.
    Speech (browser voices) is reported by the browser and is never counted as reasoning."""
    n = len(ws._conversation_ids())
    return {
        "app": {"connected": True, "detail": "Running on this computer."},
        "history": {"connected": n > 0, "conversations": n,
                    "detail": f"{n} conversations imported." if n else "Nothing imported yet."},
        "reasoning": {"connected": False, "provider": None,
                      "detail": "No AI model is connected. Answers come from your imported history only (Phase 2)."},
        "x13": {"connected": False, "systems": ["KW reasoning engine", "HemiSync", "WQE", "Infinity Sync", "Commander"],
                "detail": "HemiSync, WQE, Infinity Sync and Commander are not connected yet (Phase 2)."},
    }


def handover(ws: Workspace, as_of=None) -> str:
    """Plain-text handover: unfinished work, evidence and exact next decisions."""
    rec = ws.recover(as_of)
    props = ws.proposals(as_of)
    cont = ws.continuity()
    lines = ["# Ask Y handover", "", f'As of {_local_time(rec["as_of"])}. Times are local to this computer. Nothing here is verified; each item cites its source.', ""]
    lines.append("## Decisions waiting")
    for p in [p for p in props if not p["confirmation"]] or []:
        lines.append(f'- {p["action"]}. {p["reason"]} (evidence: {", ".join(p["evidence_refs"])})')
    if not [p for p in props if not p["confirmation"]]:
        lines.append("- None")
    lines += ["", "## Decisions already made"]
    done = [p for p in props if p["confirmation"]]
    lines += [f'- {p["confirmation"]["decision"].title()}: {p["action"]} ({_local_time(p["confirmation"]["decided_utc"])})'
              for p in done] or ["- None"]
    lines += ["", "## Unfinished or unchecked requests"]
    lines += [f'- [{STATUS_WORDS.get(t["status"], t["status"])}] {t["excerpt"]} ({t["source_ref"]})'
              for t in rec["tasks"] if t["branch"] == "ACTIVE"] or ["- None"]
    lines += ["", "## Conflicts"]
    lines += [f'- {c["subject"]}: ' + "; ".join(f'{a["conversation_id"]}={a["value"]}' for a in c["claims"])
              for c in rec["conflicts"]] or ["- None"]
    ver, made = cont["last_verified"], cont["last_created"]
    lines += ["", "## Checkpoint (the full archive; this summary does not replace it)",
              f'- Current state revision: {cont["revision"]}',
              (f'- Last verified checkpoint: revision {ver["revision"]}, digest {ver["digest"][:16]}, verified {_local_time(ver["verified_utc"])}'
               if ver else "- No checkpoint has been verified yet"),
              (f'- Last created checkpoint: revision {made["revision"]}, digest {made["digest"][:16]} (creation is not proof it was saved)'
               if made else "- No checkpoint created yet"),
              f'- Changes not covered by a verified checkpoint: {cont["unverified_changes"]}']
    return A.redact_text("\n".join(lines) + "\n")
