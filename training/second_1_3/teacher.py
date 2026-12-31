"""Gemma 4 26B writes three versions of a text for each item of `extension/scripts/coach/notes.mts`.

python -m training.second_1_3.teacher items.json drafts.jsonl --server http://127.0.0.1:8096
"""

from __future__ import annotations

import argparse
import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from training.second_1_3.common import chat, read_lines

PROMPTS = Path(__file__).parent / "prompts"
STARTS = {
    "say_it": ("starts with the idea of the move, or with what goes wrong.", "starts with the situation on the board, or with what the other side wanted or gets.", "the most relaxed one, with one very short sentence in it."),
    "say_position": ("starts with the best move or its idea.", "starts with the situation on the board.", "the most relaxed one, with one very short sentence in it."),
    "go_on": ("starts with what comes next.", "starts with what the line is about, or with where it ends.", "the shortest and most relaxed one."),
}


def system_for(task: str) -> str:
    """The instructions of a task, with examples of the tone."""
    examples = json.loads((PROMPTS / "examples.json").read_text()).get(task, [])
    text = (PROMPTS / f"{task}.txt").read_text()
    return text + ("\nExamples of the tone (other moves):\n\n" + "\n\n".join(f"{x['ctx']}\nSaid: {x['say']}" for x in examples) if examples else "")


def question_for(task: str, notes: str) -> str:
    versions = "\n".join(f"{nr}: {start}" for nr, start in enumerate(STARTS[task], 1))
    return (
        f"{notes}\n\nWrite three versions that differ clearly in how they start and in rhythm. "
        f"Never copy a phrase of the notes when there is a more natural way to say it.\n{versions}\n"
        'Format: three lines, each starting with "1:", "2:" or "3:".'
    )


def read_drafts(answer: str) -> list[str]:
    found = re.findall(r"^\W*[123]\W*[:.)]\s*(.+)$", answer, re.MULTILINE)
    return [re.sub(r"\s+", " ", text).replace("**", "").replace("\u2019", "'").strip().strip('"') for text in found]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("items")
    parser.add_argument("output")
    parser.add_argument("--server", default="http://127.0.0.1:8096")
    parser.add_argument("--parallel", type=int, default=5)
    args = parser.parse_args()
    done = {row["id"] for row in read_lines(args.output)} if Path(args.output).exists() else set()
    # The same task after each other keeps the start of the prompt in memory
    items = sorted((x for x in json.loads(Path(args.items).read_text()) if x["id"] not in done), key=lambda x: x["task"])
    systems = {task: system_for(task) for task in STARTS}

    def write(item: dict[str, str]) -> dict[str, object]:
        messages = [{"role": "system", "content": systems[item["task"]]}, {"role": "user", "content": question_for(item["task"], item["notes"])}]
        answer = chat(args.server, messages, temperature=0.75, top_p=0.95, max_tokens=360)
        return {"id": item["id"], "drafts": read_drafts(answer["message"]["content"])}

    with ThreadPoolExecutor(args.parallel) as pool, open(args.output, "a") as output:
        for row in pool.map(write, items):
            output.write(json.dumps(row) + "\n")
            output.flush()


if __name__ == "__main__":
    main()
