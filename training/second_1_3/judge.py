"""Gemma 4 26B reads each text next to its notes. The score is the chance that it answers "ok" and not "wrong".

python -m training.second_1_3.judge texts.jsonl scores.jsonl --server http://127.0.0.1:8096
"""

from __future__ import annotations

import argparse
import json
import math
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from training.second_1_3.common import chat, read_lines

SYSTEM = (Path(__file__).parent / "prompts" / "judge.txt").read_text()
ASK = "Answer with one word: ok or wrong."


def score_of(tokens: list[dict[str, object]]) -> float:
    chance: Counter[str] = Counter()
    for token in tokens:
        chance[str(token["token"]).strip().lower()] += math.exp(float(str(token["logprob"])))  # type: ignore[assignment]
    ok, wrong = chance["ok"], chance["wrong"] + chance["w"]
    return round(ok / max(1e-9, ok + wrong), 4)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("texts")
    parser.add_argument("output")
    parser.add_argument("--server", default="http://127.0.0.1:8096")
    parser.add_argument("--parallel", type=int, default=5)
    args = parser.parse_args()
    tasks = [(row["id"], row["notes"], text) for row in read_lines(args.texts) for text in row["good"]]

    def judge(task: tuple[str, str, str]) -> dict[str, object]:
        name, notes, text = task
        messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": f"NOTES\n{notes}\n\nTEXT\n{text}\n\n{ASK}"}]
        answer = chat(args.server, messages, temperature=0, max_tokens=1, logprobs=True, top_logprobs=10)
        return {"id": name, "text": text, "p": score_of(answer["logprobs"]["content"][0]["top_logprobs"])}

    with ThreadPoolExecutor(args.parallel) as pool, open(args.output, "w") as output:
        for row in pool.map(judge, tasks):
            output.write(json.dumps(row) + "\n")


if __name__ == "__main__":
    main()
