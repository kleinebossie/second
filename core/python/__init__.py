"""Second chess shared core module.

This module provides fact extraction and prompt formatting functions.
It maintains exact parity with the TypeScript core implementation.
"""

from __future__ import annotations

from .facts import (
    VALID_DETAILS,
    VALID_LEVELS,
    VALID_TASKS,
    DetailType,
    EngineEval,
    EnginePv,
    EngineScore,
    LevelType,
    TaskType,
    Verdict,
    classify_verdict,
    compute_discovered_attack_fact,
    compute_fork_fact,
    compute_line_comparison_fact,
    compute_mate_threat_fact,
    compute_move_positional_fact,
    compute_pin_fact,
    compute_position_structure_fact,
    compute_recapture_activity_fact,
    compute_refutation_reason_fact,
    compute_skewer_fact,
    extract_facts,
    win_chance,
)
from .openings import (
    OPENING_BOOK,
    lookup_opening,
)
from .prompt import (
    SYSTEM_MESSAGE,
    build_prompt_messages,
    build_user_message,
    format_qwen_chat_prompt,
    rebuild_v1_1_record,
)

__all__ = [
    "OPENING_BOOK",
    "SYSTEM_MESSAGE",
    "VALID_DETAILS",
    "VALID_LEVELS",
    "VALID_TASKS",
    "DetailType",
    "EngineEval",
    "EnginePv",
    "EngineScore",
    "LevelType",
    "TaskType",
    "Verdict",
    "build_prompt_messages",
    "build_user_message",
    "classify_verdict",
    "compute_discovered_attack_fact",
    "compute_fork_fact",
    "compute_line_comparison_fact",
    "compute_mate_threat_fact",
    "compute_move_positional_fact",
    "compute_pin_fact",
    "compute_position_structure_fact",
    "compute_recapture_activity_fact",
    "compute_refutation_reason_fact",
    "compute_skewer_fact",
    "extract_facts",
    "format_qwen_chat_prompt",
    "lookup_opening",
    "rebuild_v1_1_record",
    "win_chance",
]
