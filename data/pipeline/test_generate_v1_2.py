"""Tests for the 27B generation script."""

from __future__ import annotations

from pathlib import Path

from data.pipeline.generate_v1_2 import finished_ids


def test_finished_ids_drops_a_half_written_line(tmp_path: Path) -> None:
    """After a crash, only complete lines count and the file can be continued."""
    path = tmp_path / "second.jsonl"
    assert finished_ids(path) == set()
    path.write_text('{"id": "a"}\n{"id": "b"}\n{"id": "c", "cand', encoding="utf-8")
    assert finished_ids(path) == {"a", "b"}
    assert path.read_text(encoding="utf-8") == '{"id": "a"}\n{"id": "b"}\n'
