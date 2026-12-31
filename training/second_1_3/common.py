"""What the 1.3 scripts share: the prompt of the model, reading files, and asking a llama-server."""

from __future__ import annotations

import json
import re
import time
import urllib.request
from collections.abc import Iterable
from pathlib import Path
from typing import Any

SYSTEM = "You are Second, a chess assistant. You explain chess positions and moves clearly using the provided facts."
SAN = r"(?<![A-Za-z])(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])"


def prompt_for(task: str, notes: str) -> str:
    """The same prompt as `formatCoachPrompt` in the extension."""
    return f"<|im_start|>system\n{SYSTEM}<|im_end|>\n<|im_start|>user\ntask: {task}\n{notes}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"


def read_lines(path: str | Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]


def write_lines(path: str | Path, rows: Iterable[dict[str, Any]]) -> None:
    Path(path).write_text("".join(json.dumps(row) + "\n" for row in rows))


def words(text: str) -> list[str]:
    return re.findall(r"[\w+#=']+", text.lower())


def triples(text: str) -> list[tuple[str, ...]]:
    """Each group of three words. Shared groups show how much a text copies."""
    found = words(text)
    return [tuple(found[i : i + 3]) for i in range(len(found) - 2)]


def read_scores(paths: Iterable[str]) -> dict[tuple[str, str], float]:
    """The scores of judge.py by item and text."""
    return {(row["id"], row["text"]): row["p"] for path in paths for row in read_lines(path)}


def chat(server: str, messages: list[dict[str, str]], **options: Any) -> dict[str, Any]:
    """One answer of a llama-server, with a few new tries when the connection fails."""
    body = json.dumps({"messages": messages, "cache_prompt": True, "chat_template_kwargs": {"enable_thinking": False}, **options}).encode()
    request = urllib.request.Request(f"{server}/v1/chat/completions", body, {"content-type": "application/json"})
    for wait in (3, 10, 30, None):
        try:
            with urllib.request.urlopen(request, timeout=600) as answer:
                return json.load(answer)["choices"][0]
        except OSError:
            if wait is None:
                raise
            time.sleep(wait)
    raise AssertionError
