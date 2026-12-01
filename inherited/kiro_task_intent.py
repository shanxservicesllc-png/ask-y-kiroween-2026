"""
task_intent.py
Heuristic-only classifier for owner messages.  No network, no AI, no imports
beyond the standard library.  Fully deterministic.

Returns one of four labels:
    ACTION_REQUEST  – the owner wants something done
    QUESTION_ONLY   – the owner is asking a question but not requesting action
    THANKS_ONLY     – the owner is expressing gratitude / signing off
    AMBIGUOUS       – cannot confidently distinguish
"""

import re
from typing import Tuple

# ---------------------------------------------------------------------------
# Word-list signals
# ---------------------------------------------------------------------------

# Strong imperative / directive verbs that open an action request
_ACTION_IMPERATIVE_VERBS = {
    "add", "build", "check", "clean", "close", "complete", "create", "delete",
    "deploy", "do", "enable", "fetch", "finish", "fix", "generate", "get",
    "implement", "install", "list", "make", "merge", "move", "open", "please",
    "push", "remove", "rename", "run", "send", "set", "setup", "show", "start",
    "stop", "test", "update", "upload", "use", "write",
}

# Phrases that signal "can you …" is an action request, not a pure question
_CAN_YOU_ACTION_PHRASES = re.compile(
    r"\bcan\s+you\b", re.IGNORECASE
)

# "Do you think …" and "Is it possible …" patterns signal opinion/feasibility
# questions, not action requests
_OPINION_PATTERNS = re.compile(
    r"\b(do\s+you\s+think|is\s+it\s+(possible|feasible|okay|ok)|"
    r"what\s+do\s+you\s+think|would\s+you\s+say|don\'?t\s+you\s+think)\b",
    re.IGNORECASE,
)

# Pure question starters (not "can you do X" style)
_QUESTION_STARTERS = re.compile(
    r"^\s*(is\s+(it|that|there|this)|are\s+(you|there|we)|"
    r"does\s+|did\s+|do\s+you\s+(think|know|believe|feel|understand)|"
    r"what\s+(is|are|do|does|did|would|should|can)|"
    r"which\s+|why\s+|when\s+|where\s+|who\s+|how\s+(do|does|did|is|are|would|can|come))",
    re.IGNORECASE,
)

# Gratitude / sign-off tokens
_THANKS_TOKENS = {
    "thanks", "thank", "thx", "ty", "cheers", "appreciated", "appreciate",
    "good night", "goodnight", "good morning", "good evening", "bye", "goodbye",
    "see you", "cya", "later", "babe", "love you", "xo", "take care",
}

# Filler-only words (stop words that do not carry intent)
_STOP_WORDS = {
    "a", "an", "the", "is", "it", "in", "on", "at", "to", "and", "or",
    "but", "of", "for", "with", "this", "that", "i", "we", "you", "me",
    "my", "your", "our", "so", "just", "very", "really", "oh", "hi", "hey",
    "ok", "okay", "sure", "yeah", "yes", "no", "not", "be", "been", "was",
    "were", "are", "am",
}


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

IntentResult = Tuple[str, str]


def classify_owner_message(text: str) -> IntentResult:
    """
    Classify *text* and return ``(label, reason)``.

    Parameters
    ----------
    text : str
        Raw owner message.

    Returns
    -------
    label : str
        One of ``ACTION_REQUEST``, ``QUESTION_ONLY``, ``THANKS_ONLY``, ``AMBIGUOUS``.
    reason : str
        Short human-readable explanation.
    """
    if not text or not text.strip():
        return "AMBIGUOUS", "Empty or blank input."

    cleaned = text.strip()
    lower = cleaned.lower()
    tokens = re.findall(r"[a-z']+", lower)
    content_tokens = [t for t in tokens if t not in _STOP_WORDS]
    ends_with_question_mark = cleaned.rstrip().endswith("?")

    # -----------------------------------------------------------------------
    # 1. THANKS_ONLY detection
    #    Score = fraction of content tokens that are thanks tokens.
    #    Also check for multi-word thanks phrases in the full text.
    # -----------------------------------------------------------------------
    thanks_hits = sum(1 for t in content_tokens if t in _THANKS_TOKENS)
    # Check multi-word thanks phrases
    for phrase in ("good night", "goodnight", "good morning", "good evening",
                   "see you", "love you", "take care"):
        if phrase in lower:
            thanks_hits += 1

    thanks_ratio = thanks_hits / max(len(content_tokens), 1)

    # Look for action-y tokens in the same message to avoid mis-classifying
    action_hits_in_thanks = sum(
        1 for t in content_tokens if t in _ACTION_IMPERATIVE_VERBS
    )

    if thanks_ratio >= 0.4 and action_hits_in_thanks == 0:
        return "THANKS_ONLY", (
            f"Message contains primarily gratitude/sign-off tokens "
            f"({thanks_hits} of {len(content_tokens)} content words)."
        )

    # -----------------------------------------------------------------------
    # 2. QUESTION_ONLY vs ACTION_REQUEST
    # -----------------------------------------------------------------------

    # --- Opinion / feasibility questions → QUESTION_ONLY ---
    if _OPINION_PATTERNS.search(cleaned):
        return "QUESTION_ONLY", (
            "Message matches an opinion or feasibility question pattern "
            "(e.g. 'do you think …', 'is it possible …')."
        )

    # --- "Can you …" is an action request, not a question ---
    if _CAN_YOU_ACTION_PHRASES.search(cleaned):
        return "ACTION_REQUEST", (
            "'Can you …' phrasing is treated as a polite action request."
        )

    # --- Pure question starters without imperative verbs → QUESTION_ONLY ---
    if _QUESTION_STARTERS.search(cleaned) and ends_with_question_mark:
        # Confirm there are no strong action imperatives after the question
        if action_hits_in_thanks == 0:  # reuse var; it counts action tokens
            return "QUESTION_ONLY", (
                "Message opens with a question-word pattern and ends with '?'."
            )

    # --- Direct imperative: first content token is an action verb ---
    if content_tokens and content_tokens[0] in _ACTION_IMPERATIVE_VERBS:
        return "ACTION_REQUEST", (
            f"Message opens with a directive verb ('{content_tokens[0]}')."
        )

    # --- "please <verb>" anywhere ---
    if re.search(r"\bplease\b", lower):
        return "ACTION_REQUEST", "Message contains polite 'please' directive."

    # --- Sentence-final imperative (e.g. "Finish what you started") ---
    action_score = sum(1 for t in content_tokens if t in _ACTION_IMPERATIVE_VERBS)
    if action_score >= 1 and not ends_with_question_mark:
        return "ACTION_REQUEST", (
            f"Message contains {action_score} action verb(s) and no question mark."
        )

    # --- Ends with question mark but no strong pattern matched ---
    if ends_with_question_mark:
        return "QUESTION_ONLY", "Message ends with '?' without clear action directive."

    # -----------------------------------------------------------------------
    # 3. Fallback
    # -----------------------------------------------------------------------
    return "AMBIGUOUS", "No strong signal detected; intent is unclear."
