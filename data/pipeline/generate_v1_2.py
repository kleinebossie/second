"""Write several texts per prompt with the open-weight 27B teacher for Second 1.2.

Runs on a Colab GPU with vLLM. One model load serves all styles:
`rules` is the plain 27B with the instructions below, `v1.1` is the plain 27B with the v1.1 instructions,
and `second` is the trained Second-1.1-27B adapter with the normal Second prompt.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from data.pipeline.rft_v1_1 import RFT_SYSTEM_PROMPT, validate_open_weight_model

STYLES = ("rules", "v1.1", "second")

# The exact versions on Hugging Face, both from before the texts were written
REVISIONS = {
    "cyankiwi/Qwen3.5-27B-AWQ-4bit": "9d8d63632afafe90bdfcb70164d3e2a0955619f7",
    "joebos/Second-1.1-27B": "d4e4195abf355fbe19f7426b444f5bc57b6a2f14",
}

RULES_PROMPT = (
    "You are Second, a chess coach who is always exact. Explain the move or position in plain prose.\n"
    "1. The Facts block and the Best line are checked by an engine. Every claim about the board must come from them. "
    "Never add your own attack, defense, threat, pin, capture, open line or plan.\n"
    "2. Explain why: say what the move does on the board, with the piece and the square, and what the opponent can do next. "
    "Choose the two or three facts that matter most. Do not list all facts and do not copy their wording.\n"
    "3. For Inaccuracy, Mistake or Blunder, say what goes wrong and name the exact best move with what it does better. "
    "For Good, Best or Only move, say what the move achieves.\n"
    "4. Say who stands better when the facts say so.\n"
    "5. Never write empty sentences, such as that a move weakens the position, lowers the chances, creates problems "
    "or keeps the pressure. Every sentence must tell something concrete.\n"
    "6. Stop when you have nothing concrete left to say.\n"
    "7. For level beginner, use sentences of at most 15 words and explain chess terms simply. "
    "Never write evaluation numbers or percentages.\n"
    "8. No Markdown, no lists, no first person.\n"
    "9. Length: 30 to 65 words for detail short, 60 to 120 words for detail long."
)


def build_prompt(tokenizer: Any, row: dict[str, Any], style: str) -> str:
    """Return the full prompt text for one style, without thinking."""
    if style == "second":
        return str(row["chat_prompt"])
    messages = [
        {"role": "system", "content": RULES_PROMPT if style == "rules" else RFT_SYSTEM_PROMPT},
        {"role": "user", "content": row["user_message"]},
    ]
    return str(
        tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)
    )


def finished_ids(path: Path) -> set[str]:
    """Return the ids that an earlier run wrote, and cut off a half written last line."""
    if not path.is_file():
        return set()
    whole = path.read_bytes()
    text = whole[: whole.rfind(b"\n") + 1]
    if len(text) < len(whole):
        path.write_bytes(text)
    return {str(json.loads(line)["id"]) for line in text.decode("utf-8").splitlines()}


def main() -> None:
    """Generate the texts of each style. Write them after each chunk, so a new run continues where this one stopped."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prompts", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--model", default="cyankiwi/Qwen3.5-27B-AWQ-4bit")
    parser.add_argument("--adapter", default="joebos/Second-1.1-27B")
    parser.add_argument("--styles", nargs="+", choices=STYLES, default=list(STYLES))
    parser.add_argument("--samples", type=int, default=8)
    parser.add_argument("--chunk", type=int, default=128, help="Save after this many prompts.")
    parser.add_argument("--max-len", type=int, default=1024)
    parser.add_argument("--max-seqs", type=int, default=64)
    parser.add_argument("--gpu-memory", type=float, default=0.90)
    parser.add_argument("--safe", action="store_true", help="Use less memory, slower. Needed on an L4.")
    args = parser.parse_args()

    from huggingface_hub import snapshot_download
    from vllm import LLM, SamplingParams
    from vllm.lora.request import LoRARequest

    model = validate_open_weight_model(args.model)
    rows = [json.loads(line) for line in args.prompts.read_text(encoding="utf-8").splitlines() if line.strip()]
    args.output_dir.mkdir(parents=True, exist_ok=True)
    started = time.time()
    trained = "second" in args.styles
    lora = {"enable_lora": True, "max_lora_rank": 32, "max_loras": 1} if trained else {}
    safe = {"enforce_eager": True, "max_num_batched_tokens": 1024} if args.safe else {}
    revision = REVISIONS.get(model)
    llm = LLM(
        model=model,
        revision=revision,
        tokenizer_revision=revision,
        max_model_len=args.max_len,
        max_num_seqs=args.max_seqs,
        gpu_memory_utilization=args.gpu_memory,
        **safe,
        language_model_only=True,
        enable_prefix_caching=False,  # Fits twice as many texts at once
        **lora,
    )
    adapter = None
    if trained:
        folder = args.adapter if Path(args.adapter).is_dir() else snapshot_download(args.adapter, revision=REVISIONS.get(args.adapter))
        adapter = LoRARequest("second", 1, folder)
    print(f"### loaded in {time.time() - started:.0f} s", flush=True)
    tokenizer = llm.get_tokenizer()
    sampling = SamplingParams(n=args.samples, temperature=0.7, top_p=0.9, max_tokens=320, seed=42)
    for style in args.styles:
        path = args.output_dir / f"{style}.jsonl"
        done = finished_ids(path)
        todo = [row for row in rows if row["id"] not in done]
        begin = time.time()
        for start in range(0, len(todo), args.chunk):
            part = todo[start : start + args.chunk]
            prompts = [build_prompt(tokenizer, row, style) for row in part]
            outputs = llm.generate(prompts, sampling, lora_request=adapter if style == "second" else None)
            with open(path, "a", encoding="utf-8") as f:
                for row, output in zip(part, outputs, strict=True):
                    record = {"id": row["id"], "model": model, "style": style, "candidates": [c.text for c in output.outputs]}
                    f.write(json.dumps(record, ensure_ascii=False) + "\n")
                f.flush()
                os.fsync(f.fileno())
            seconds = (time.time() - begin) / (start + len(part))
            left = len(todo) - start - len(part)
            print(f"### {style} {len(rows) - left}/{len(rows)}, {seconds:.2f} s per prompt, {seconds * left / 3600:.2f} h left", flush=True)


if __name__ == "__main__":
    main()
