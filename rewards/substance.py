"""Substance score of Reward v4: does a text explain what the moves really do?

The first 1.2 test with RL named the right moves, but then wrote safe and empty sentences such as
"This weakens White's position". The claim check cannot punish those, because they are not false.
This score counts the given facts about ideas that the text explains, and takes points off for empty sentences.
"""

from __future__ import annotations

import re
from typing import Final

SENTENCE_SPLIT_RE: Final = re.compile(r"(?<!\d\.)(?<=[.!?])\s+(?=[A-Z])")
SQUARE_RE: Final = re.compile(r"(?<![a-z])[a-h][1-8](?![0-9])|(?<=x)[a-h][1-8]")
PIECE_RE: Final = re.compile(r"\b(pawn|knight|bishop|rook|queen|king|exchange)s?\b", re.IGNORECASE)

# A fact with the left pattern is explained by a sentence with the right pattern.
# The third value says if the sentence must also name a piece or square of the fact.
_IDEAS: Final[tuple[tuple[str, str, bool], ...]] = (
    (r"checkmate", r"checkmat|\bmat(?:e|es|ing)\b", False),
    (r"\bforks\b|together with", r"\bfork|\bboth\b|at the same time|double attack|together", True),
    (r"\bpins\b", r"\bpin(?:s|ned|ning)?\b", True),
    (r"\bskewers\b", r"\bskewer", True),
    (r"discovered attack", r"\bdiscover|\bopens?\b.*\battack|\breveal", True),
    (r"even trade|recapture|recaptures", r"\btrad|\bexchang|\brecaptur|\btakes? back", False),
    (r"moves the attacked", r"\bsafe|\bretreat|\bescap|\bout of danger|\bsav(?:e|es|ing)\b", True),
    (r"gets out of check|only legal move", r"\bcheck\b|\bonly (?:legal )?move|\bforced\b", False),
    (r"has a check|is in check", r"\bcheck", False),
    (r"captures?\b|\bwins the\b", r"\bcaptur|\btak(?:e|es|ing)\b|\bgrab|\bwin(?:s|ning)? (?:a|the|back)\b|\bpicks? up", True),
    (r"\bwins (?:a|material)", r"\bwin(?:s|ning)? (?:a|the|back|material|extra)\b|\bgain\w* (?:a|material)", False),
    (r"avoids losing", r"\blos(?:e|es|ing)\b|\bsav(?:e|es|ing)\b|\bkeeps? (?:the |an? )?(?:extra |material|pawn|piece)", False),
    (r"attacks\b", r"\battack|\bthreat|\bhit(?:s|ting)?\b|\bchalleng|\bpressur", True),
    (r"threatens", r"\bthreat|\bwants? to\b|\bnext\b", False),
    (r"not defended", r"\bundefended|\bunprotected|\bnot (?:defended|protected)|\bhanging|\bno defend|\bfree\b|\bloose\b", True),
    (r"defends\b", r"\bdefend|\bprotect|\bguard|\bsupport|\bcover", True),
    (r"castles\b|king safety|safeguard", r"\bcastl|\bking\b.*\bsafe|\bsafe\w*\b.*\bking", False),
    (r"\bfile\b", r"\bfile\b", False),
    (r"develop", r"\bdevelop", False),
    (r"centrali[sz]es|toward the center", r"\bcent(?:er|re|ral)", False),
    (r"piece activity|active pieces", r"\bactiv", False),
    (r"tension", r"\btension|\bexchang|\btrad", False),
    (r"central|center|space", r"\bcent(?:er|re|ral)|\bspace", False),
)
IDEAS: Final = tuple((re.compile(f), re.compile(t, re.IGNORECASE), named) for f, t, named in _IDEAS)

# Facts that only name a move or say who is better
PLAIN_FACT_RE: Final = re.compile(
    r"^(?:Phase:|Material:|Top candidate)|best reply is|\b(?:is|would be) (?:winning|clearly better|slightly better|about equal)\.$"
    r"|has not castled|\b(?:up|ahead)\b"
)

EMPTY_RE: Final = re.compile(
    r"\bweakens? \w+(?:'s?)? (?:\w+ )?position\b"
    r"|\b(?:lower|reduc|drop|hurt|ruin|damag)\w* [^.]{0,30}\bchances\b"
    r"|\bstops? \w+ from (?:winning|gaining|getting|keeping)\b"
    r"|\bharder (?:for \w+ )?to (?:control|win|play|defend|handle)\b"
    r"|\bcreates? (?:\w+ )?(?:tension|trouble|problems)\b"
    r"|\bmust (?:respond|be|stay|play) (?:\w+ )?careful"
    r"|\bkeeps? (?:the |\w+'s? )?(?:position|game) (?:\w+ )?(?:flexible|active|solid|strong|complex)\b"
    r"|\bkeeps? (?:the |up )?pressure\b"
    r"|\bneeds? careful\b"
    r"|\bwithout creating (?:\w+ )?(?:weaknesses|problems)\b",
    re.IGNORECASE,
)
EMPTY_COST: Final[float] = 0.25


def idea_facts(facts: list[str]) -> list[str]:
    """Return the facts that say what a move does or what matters on the board."""
    return [f for f in facts if not PLAIN_FACT_RE.search(f) and any(idea.search(f) for idea, _, _ in IDEAS)]


def explains(sentences: list[str], fact: str) -> bool:
    """Return True when one sentence tells the idea of the fact."""
    names = {p.lower() for p in PIECE_RE.findall(fact)} | set(SQUARE_RE.findall(fact))
    for idea, words, needs_name in IDEAS:
        if not idea.search(fact):
            continue
        for sentence in sentences:
            if not words.search(sentence):
                continue
            found = {p.lower() for p in PIECE_RE.findall(sentence)} | set(SQUARE_RE.findall(sentence))
            if not needs_name or names & found:
                return True
        return False
    return False


def score_substance(text: str, facts: list[str] | None, detail: str = "short") -> float:
    """Score in range 0.0 to 1.0: explained ideas out of 2 (short) or 3 (long), minus 0.25 per empty sentence."""
    sentences = SENTENCE_SPLIT_RE.split(text.strip())
    ideas = idea_facts(facts or [])
    needed = min(3 if detail.lower() == "long" else 2, len(ideas))
    explained = sum(explains(sentences, fact) for fact in ideas)
    share = min(1.0, explained / needed) if needed else 1.0
    empty = sum(bool(EMPTY_RE.search(s)) for s in sentences)
    return round(max(0.0, share - EMPTY_COST * empty), 4)
