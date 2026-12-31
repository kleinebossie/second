"""Fine-tune the model on the checked texts of the teacher (LoRA). It fits on 8 GB, because only the answer goes through the last layer.

python -m training.second_1_3.train_texts <model folder> texts.jsonl <output folder> --scores scores.jsonl
"""

from __future__ import annotations

import argparse
import math
import random
import time
from typing import Any

import torch
from peft import LoraConfig, get_peft_model
from transformers import AutoModelForCausalLM, AutoTokenizer

from training.second_1_3.common import prompt_for, read_lines, read_scores
from training.second_1_3.make_pairs import cost_of

END = "<|im_end|>"
VALIDATION = 240


def rows_of(texts: list[dict[str, Any]], scores: dict[tuple[str, str], float], high: float) -> list[tuple[str, str, str]]:
    """Up to two texts for each item: the ones that copy the least, with another start."""
    rows = []
    for item in texts:
        good = sorted((t for t in item["good"] if scores.get((item["id"], t), 1.0) >= high), key=lambda t: cost_of(item, t))
        chosen = good[:1] + [t for t in good[1:] if t.split()[:3] != good[0].split()[:3]][:1]
        rows += [(item["id"], prompt_for(item["task"], item["notes"]), text) for text in chosen]
    return rows


def answer_loss(model: Any, batch: list[tuple[list[int], list[int]]], pad: int) -> torch.Tensor:
    length = max(len(prompt) + len(answer) for prompt, answer in batch)
    ids = torch.full((len(batch), length), pad)
    mask = torch.zeros(len(batch), length, dtype=torch.long)
    row: list[int] = []
    column: list[int] = []
    target: list[int] = []
    for i, (prompt, answer) in enumerate(batch):
        tokens = prompt + answer
        ids[i, : len(tokens)] = torch.tensor(tokens)
        mask[i, : len(tokens)] = 1
        row += [i] * len(answer)
        column += range(len(prompt) - 1, len(tokens) - 1)
        target += answer
    base = model.base_model.model
    hidden = base.model(input_ids=ids.cuda(), attention_mask=mask.cuda()).last_hidden_state[torch.tensor(row), torch.tensor(column)]
    return torch.nn.functional.cross_entropy(base.lm_head(hidden).float(), torch.tensor(target).cuda())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model")
    parser.add_argument("texts")
    parser.add_argument("output")
    parser.add_argument("--scores", nargs="*", default=[])
    parser.add_argument("--high", type=float, default=0.9)
    parser.add_argument("--epochs", type=float, default=2)
    parser.add_argument("--rate", type=float, default=1e-4)
    parser.add_argument("--batch", type=int, default=8)
    args = parser.parse_args()
    torch.manual_seed(1)
    random.seed(1)
    tokenizer = AutoTokenizer.from_pretrained(args.model)
    model = get_peft_model(
        AutoModelForCausalLM.from_pretrained(args.model, dtype=torch.bfloat16).cuda(),
        LoraConfig(r=32, lora_alpha=64, lora_dropout=0.05, target_modules="all-linear", task_type="CAUSAL_LM"),
    )
    model.config.use_cache = False
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()
    trained = [p for p in model.parameters() if p.requires_grad]
    for parameter in trained:
        parameter.data = parameter.data.float()

    def encode(text: str) -> list[int]:
        return tokenizer.encode(text, add_special_tokens=False)

    rows = rows_of(read_lines(args.texts), read_scores(args.scores), args.high)
    # The move, the position and the longer texts of one position stay together
    keys = sorted({name.rstrip("np") for name, _, _ in rows})
    random.shuffle(keys)
    held = set(keys[:VALIDATION])
    data = [(encode(prompt), encode(text + END)) for name, prompt, text in rows if name.rstrip("np") not in held]
    validation = [(encode(prompt), encode(text + END)) for name, prompt, text in rows if name.rstrip("np") in held]
    optimizer = torch.optim.AdamW(trained, lr=args.rate, weight_decay=0.01)
    steps = int(len(data) / args.batch * args.epochs)
    print(len(data), "texts,", len(validation), "for validation,", steps, "steps", flush=True)

    def validate() -> float:
        model.eval()
        with torch.no_grad(), torch.autocast("cuda", torch.bfloat16):
            losses = [answer_loss(model, validation[i : i + args.batch], tokenizer.pad_token_id).item() for i in range(0, len(validation), args.batch)]
        model.train()
        return sum(losses) / len(losses)

    model.train()
    best, start, step = math.inf, time.time(), 0
    while step < steps:
        random.shuffle(data)
        for i in range(0, len(data) - args.batch + 1, args.batch):
            if step >= steps:
                break
            rate = args.rate * min(1, (step + 1) / max(5, 0.03 * steps)) * 0.5 * (1 + math.cos(math.pi * step / steps))
            for group in optimizer.param_groups:
                group["lr"] = rate
            with torch.autocast("cuda", torch.bfloat16):
                loss = answer_loss(model, data[i : i + args.batch], tokenizer.pad_token_id)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(trained, 1.0)
            optimizer.step()
            optimizer.zero_grad(set_to_none=True)
            step += 1
            if step % 150 == 0 or step == steps:
                value = validate()
                print(step, f"validation {value:.4f}, {time.time() - start:.0f} s", flush=True)
                if value < best:
                    best = value
                    model.save_pretrained(args.output)
                    tokenizer.save_pretrained(args.output)


if __name__ == "__main__":
    main()
