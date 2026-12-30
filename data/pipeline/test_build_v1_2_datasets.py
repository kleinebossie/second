"""Tests for the Second 1.2 data pipeline."""

from __future__ import annotations

from typing import Any

from data.pipeline.build_v1_2_datasets import rebuild_rows, restore_checks, select_text, shorter_versions, split_data
from rewards.claim_check import ClaimResult
from rewards.test_reward_v4 import ENGINE, FEN, TEXT

ROW = {"id": "a", "fen": FEN, "move_uci": "e2e4", "task": "explain_move", "level": "club", "detail": "short", "best_move_san": "e4"}
LINES = {(FEN, "e2e4"): {k: ENGINE[k] for k in ("eval_before", "eval_after")}}


class FakeChecker:
    """Calls each sentence with the word banana false."""

    def check(self, engine: dict[str, Any], texts: list[str]) -> list[ClaimResult]:
        """Return one result per text."""
        return [ClaimResult(1, ("x",), ("file",)) if "banana" in t else ClaimResult(1, (), ()) for t in texts]


def test_rebuild_rows_adds_engine_lines_and_counts_missing() -> None:
    """Rows without engine lines cannot be checked, so they are left out."""
    rows, missing = rebuild_rows([ROW, {**ROW, "fen": "other"}], LINES)
    assert missing == 1
    assert rows[0]["eval_before"] == ENGINE["eval_before"]
    assert rows[0]["facts"] and rows[0]["verdict"] == "Best"


def test_shorter_versions_only_cut_whole_sentences() -> None:
    """Move numbers and abbreviations of moves do not end a sentence."""
    assert shorter_versions("A is good. After 1. Nf3 it holds. End!") == [
        "A is good. After 1. Nf3 it holds. End!",
        "A is good. After 1. Nf3 it holds.",
        "A is good.",
    ]


def test_select_text_cuts_a_false_ending() -> None:
    """A false last sentence goes, a false first sentence rejects the text."""
    row = rebuild_rows([ROW], LINES)[0][0]
    checker: Any = FakeChecker()
    text, reward, gates = select_text(row, [TEXT + " The banana is open."], checker)
    assert text == TEXT[: len(text or "")]
    assert reward > 0.8
    assert gates["claim_check"] == 1
    assert select_text(row, ["The banana is open. " + TEXT], checker)[0] is None


def test_select_text_keeps_the_sentence_about_who_stands_better() -> None:
    """On a tie, a true last sentence about who stands better must not be cut off."""
    row = rebuild_rows([ROW], LINES)[0][0]
    checker: Any = FakeChecker()
    text = TEXT.replace("Material is equal here.", "Both sides can now bring out their pieces and castle.")
    assert select_text(row, [text + " The game goes on."], checker)[0] == text
    ending = " The game is about equal."
    assert select_text(row, [text + ending], checker)[0] == text + ending


def test_split_data_shares_no_games() -> None:
    """A model must never be measured on a game that it was trained on."""
    verified = [{"game_id": f"g{i // 2}"} for i in range(40)]
    rl_prompts = [{"game_id": f"g{i}"} for i in range(10, 60)]
    train, val, measure = split_data(verified, [{"game_id": "dev"}], rl_prompts, val_games=6, measure_rl=20)
    games = [{r["game_id"] for r in part} for part in (train, val, measure)]
    assert len(train) + len(val) == 40
    assert len(measure) == 21
    assert not (games[0] & games[1] or games[0] & games[2] or games[1] & games[2])


def test_restore_checks_only_changes_checks_from_the_prompt() -> None:
    """Rd8 plus becomes Rd8+, but a normal plus stays."""
    row = {"user_message": "Best line: Rd8+ Kh7 Bxe6."}
    assert restore_checks(row, "After Rd8 plus the king moves. Bxe6 plus h4 wins.") == (
        "After Rd8+ the king moves. Bxe6 plus h4 wins."
    )
