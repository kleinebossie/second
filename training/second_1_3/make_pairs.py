"""Pairs of a good and a bad text for train_pairs.py, from texts of our own model (`extension/scripts/coach/sample.mts`).

A good text passes the checks of the extension, and Gemma believes it. A bad one does not. Some pairs have two texts that
both pass: then the one that copies the notes less and sounds less stiff is the good one.

python -m training.second_1_3.make_pairs pairs.jsonl texts.jsonl [more.jsonl ...] --scores scores.jsonl
"""

from __future__ import annotations

import argparse
import random
import re
from collections import Counter
from typing import Any

from training.second_1_3.common import SAN, prompt_for, read_lines, read_scores, triples, words, write_lines

STIFF = re.compile(
    r"\bjust\b.*\bjust\b|the way to go|\bthe move here\b|\bis just\b|goes? for it|under fire|\bif it (?:was|were)\b|because of that move|good position|\bOtherwise\b"
    r"|\bIt's (?:a|about|clearly|slightly)\b[^.]*, (?:though|even if)\b|out of the danger|\bhas a check\b|\b(?:White|Black) follows with\b|\bThat [^.]{0,30}\bmove is\b"
    r"|fine move|reasonable move|a decent|\bthings\b|\bfollows up\b.*\bfollows up\b|(?<=\. )(?:It|That)'s (?:a|an) (?:mistake|blunder|inaccuracy)\.|\bto\b[^.,]* by playing\b"
    r"|mistake, but (?:White|Black) can just|\btakes?\b.*\btakes?\b.*\btakes?\b.*\btakes?\b|\bat once,? but\b|\brespond(?:s|ed|ing)?\b|\bplays\b.*\bplays\b.*\bplays\b"
    r"|\btarget(?:s|ing)?\b.*\btarget(?:s|ing)?\b",
    re.IGNORECASE,
)
# "Black plays Rd8." without what the move does
BARE = re.compile(
    r"\b(?:plays?|goes|go|responds?(?: with)?|follows?(?: up)?(?: with)?|answers?(?: with)?|repl(?:y|ies)(?: with)?|counters?(?: with)?|tries|try|moves?(?: to)?)\s+(?:" + SAN + r")[+#]?"
    r"(?=\s*(?:[,.;]|and\b|but\b|then\b|before\b|while\b|so\b|$))"
)
MIN_STYLE_GAP = 0.3
MAX_WORDS = {"go_on": 55}


def cost_of(row: dict[str, Any], text: str) -> float:
    """Low for a text that sounds natural."""
    own, notes, is_long = set(triples(text)), row["notes"], row["task"] == "go_on"
    copied = len(own & set(triples(notes))) / max(1, len(own))
    cost = 0.6 * copied + 0.25 * len(STIFF.findall(text)) + 0.01 * max(0, len(words(text)) - MAX_WORDS.get(row["task"], 42))
    if is_long:
        moves = len(re.findall(SAN, text)) / max(1, len(words(text)))
        cost += 1.5 * max(0, moves - 0.18) + 0.12 * max(0, len(BARE.findall(text)) - len(BARE.findall(notes)))
    return cost


def pairs_of(row: dict[str, Any], scores: dict[tuple[str, str], float], high: float, low: float, style: float) -> list[dict[str, str]]:
    def score(text: str) -> float | None:
        return scores.get((row["id"], text))

    unique = list(dict.fromkeys(row["good"]))
    good = sorted((t for t in unique if (score(t) if score(t) is not None else 1.0) >= high), key=lambda t: cost_of(row, t) + (0.1 if scores and score(t) is None else 0))  # type: ignore[operator]
    refused = [b["t"] for b in sorted(row["bad"], key=lambda b: not b.get("g"))][:2]
    doubted = [t for t in unique if (score(t) if score(t) is not None else 1.0) < low][:1]  # type: ignore[operator]
    if not good:
        return []
    found = [(good[min(i, len(good) - 1)], bad, kind) for i, (bad, kind) in enumerate([*((t, "check") for t in refused), *((t, "judge") for t in doubted)])]
    if len(good) > 1 and cost_of(row, good[-1]) - cost_of(row, good[0]) > MIN_STYLE_GAP and random.random() < style:
        found.append((good[0], good[-1], "style"))
    prompt = prompt_for(row["task"], row["notes"])
    return [{"id": row["id"], "task": row["task"], "kind": kind, "prompt": prompt, "good": best, "bad": bad} for best, bad, kind in found]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output")
    parser.add_argument("texts", nargs="+")
    parser.add_argument("--scores", nargs="*", default=[])
    parser.add_argument("--high", type=float, default=0.95, help="lowest score of a good text")
    parser.add_argument("--low", type=float, default=0.3, help="a text below this score is a bad one")
    parser.add_argument("--style", type=float, default=0.6, help="share of the items that may give a style pair")
    args = parser.parse_args()
    random.seed(5)
    scores = read_scores(args.scores)
    pairs = [pair for path in args.texts for row in read_lines(path) for pair in pairs_of(row, scores, args.high, args.low, args.style)]
    random.shuffle(pairs)
    write_lines(args.output, pairs)
    print(len(pairs), "pairs", dict(Counter(f"{pair['task']} {pair['kind']}" for pair in pairs)))


if __name__ == "__main__":
    main()
