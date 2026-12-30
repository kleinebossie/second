"""Tests for the Second 1.2 release script. They make small fake files and upload nothing."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from export import release_v1_2
from export.calibration_text import calibration_text
from export.merge_lora import stop_after_answer
from export.release_v1_2 import MODEL_FILES, find_old_numbers, find_problems, stage_dataset, stage_models


def test_dataset_leaves_out_closed_sources(tmp_path: Path) -> None:
    """Rows of Lichess Studies and rows marked as not redistributable stay private, and the card counts them."""
    rows = [
        {"id": 1, "source": "lichess_games"},
        {"id": 2, "source": "lichess_studies"},
        {"id": 3, "source": "gameknot", "redistributable": False},
    ]
    for name in ("sft_v1_2_train", "sft_v1_2_val", "rl_prompts_v1_2", "measure_v1_2"):
        (tmp_path / f"{name}.jsonl").write_text("\n".join(map(json.dumps, rows)), encoding="utf-8")
    folder = stage_dataset(tmp_path, tmp_path / "hf")
    published = [json.loads(line) for line in (folder / "sft_v1_2_train.jsonl").read_text().splitlines()]
    assert [r["id"] for r in published] == [1]
    card = (folder / "README.md").read_text(encoding="utf-8")
    assert "1 train, 1 validation" in card
    assert "{" not in card
    assert find_problems([folder]) == []


def test_models_are_staged_with_their_cards(tmp_path: Path) -> None:
    """Each model gets a folder for its weights and one for its GGUF files. A missing file is an error."""
    for size in release_v1_2.SIZES:
        folder = tmp_path / f"Second-1.2-{size}"
        folder.mkdir()
        for name in MODEL_FILES:
            (folder / name).write_text("{}", encoding="utf-8")
        for kind in ("Q4_K_M", "imatrix"):
            (tmp_path / f"Second-1.2-{size}-{kind}.gguf").write_bytes(b"GGUF")
    folders = stage_models(tmp_path, tmp_path / "hf")
    assert len(folders) == 4
    assert all((f / "README.md").is_file() for f in folders)
    (tmp_path / "Second-1.2-2B-Q4_K_M.gguf").unlink()
    with pytest.raises(FileNotFoundError):
        stage_models(tmp_path, tmp_path / "hf2")


def test_unfinished_files_block_a_release(tmp_path: Path) -> None:
    """A TODO or a private path is reported, but the vocabulary of the tokenizer may have any word."""
    (tmp_path / "README.md").write_text("Result: TODO", encoding="utf-8")
    (tmp_path / "config.json").write_text('{"path": "/home/me"}', encoding="utf-8")
    (tmp_path / "tokenizer.json").write_text('{"TODO": 1}', encoding="utf-8")
    assert len(find_problems([tmp_path])) == 2


def test_old_scores_in_a_card_block_a_release(tmp_path: Path) -> None:
    """The card must have the scores of the stored summaries."""
    folder = tmp_path / "Second-1.2-2B-GGUF"
    folder.mkdir()
    for version, score in (("1.1", 23.3), ("1.2", 8.2)):
        (tmp_path / f"q4-{version}-2b.summary.json").write_text(json.dumps({"texts_with_false_claim_pct": score}))
    (folder / "README.md").write_text("| False texts | 23.3% | 8.2% |", encoding="utf-8")
    assert find_old_numbers([folder], tmp_path) == []
    (folder / "README.md").write_text("| False texts | 23.0% | 8.2% |", encoding="utf-8")
    assert len(find_old_numbers([folder], tmp_path)) == 1


def test_merged_model_stops_at_the_end_of_an_answer() -> None:
    """The merged model stops at both end tokens."""
    model = SimpleNamespace(generation_config=SimpleNamespace(eos_token_id=1))
    stop_after_answer(model, SimpleNamespace(convert_tokens_to_ids=lambda tokens: [7, 8]))
    assert model.generation_config.eos_token_id == [7, 8]


def test_calibration_text_is_the_same_every_time(tmp_path: Path) -> None:
    """The text has the asked number of prompts with answers, in a fixed random order."""
    train = tmp_path / "train.jsonl"
    train.write_text("\n".join(json.dumps({"chat_prompt": f"p{i} ", "assistant_response": "a"}) for i in range(20)))
    text = calibration_text(train, count=5)
    assert text.count("<|im_end|>") == 5
    assert text == calibration_text(train, count=5)
