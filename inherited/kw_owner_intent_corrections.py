"""ChatGPT-authored bounded guard around immutable Kiro synthetic classifier.
No network calls, no execution, no writes. Review label only.
"""
from __future__ import annotations
import re
from kiro_task_intent import classify_owner_message

SPECULATIVE=re.compile(r'\b(?:might\s+want\s+to|maybe\s+(?:someday|later|eventually)|we\s+could\s+possibly|thinking\s+about|consider\s+doing)\b',re.I)
DIRECT=re.compile(r'\b(?:please|go\s+ahead|you\s+must|you\s+need\s+to|i\s+need\s+you\s+to|do\s+it|run\s+it|finish\s+it)\b',re.I)
META=re.compile(r'^\s*(?:the\s+(?:documentation|docs|guide|example)|that\s+example|in\s+the\s+example|for\s+example|example:)\b',re.I)
THANKS=re.compile(r'^\s*(?:thanks|thank\s+you|cheers)\b',re.I)
ACTION_VERBS=r'(?:check|update|verify|fix|build|create|run|stop|finish|complete|make|send|review|find|research|test|deploy|install|write|audit|copy|move|delete|remove|save|reconnect|compare|document|start|resume|continue|open|launch|prepare)'
DIRECT_QUESTION=re.compile(r'^\s*(?:can|could|would|will)\s+you\s+(?:please\s+)?'+ACTION_VERBS+r'\b',re.I)
IMPERATIVE=re.compile(r'^\s*(?:please\s+)?'+ACTION_VERBS+r'\b',re.I)
FOLLOWUP=re.compile(r'[.!?;]\s*(?:please\s+)?'+ACTION_VERBS+r'\b|\b(?:please\s+|can\s+you\s+|could\s+you\s+)'+ACTION_VERBS+r'\b',re.I)

def owner_task_intent(text:str)->tuple[bool,str,str]:
    if not isinstance(text,str):return False,'AMBIGUOUS','Invalid message'
    label,reason=classify_owner_message(text)
    if META.search(text):return False,'QUESTION_ONLY','Example or documentation, not an owner instruction'
    if THANKS.search(text) and not FOLLOWUP.search(text):return False,'THANKS_ONLY','Acknowledgment only'
    if SPECULATIVE.search(text) and not DIRECT.search(text):return False,'QUESTION_ONLY','Speculative future possibility'
    if label=='ACTION_REQUEST':return True,label,reason
    if DIRECT_QUESTION.search(text) or IMPERATIVE.search(text):return True,'ACTION_REQUEST','Explicit direct request despite classifier miss'
    return False,label,reason
