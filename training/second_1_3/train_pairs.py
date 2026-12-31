"""Preference training (DPO) on the pairs of make_pairs.py. The model learns to prefer the good text over the bad one.

The loss compares the model with the adapter that it starts from. A small part of the loss keeps learning the good text itself,
so the model does not drift away from normal language.

python -m training.second_1_3.train_pairs <model folder> <adapter to start from> pairs.jsonl <output folder>
"""

from __future__ import annotations

import argparse
import math
import random
import time
from typing import Any

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

from training.second_1_3.common import read_lines

END = "<|im_end|>"
VALIDATION = 120
Pair = tuple[list[int], list[int], list[int]]


def chances(model: Any, rows: list[tuple[list[int], list[int]]], pad: int) -> tuple[torch.Tensor, torch.Tensor]:
    """The log chance of each answer, and its number of tokens."""
    length = max(len(prompt) + len(answer) for prompt, answer in rows)
    ids = torch.full((len(rows), length), pad)
    mask = torch.zeros(len(rows), length, dtype=torch.long)
    row: list[int] = []
    column: list[int] = []
    target: list[int] = []
    for i, (prompt, answer) in enumerate(rows):
        tokens = prompt + answer
        ids[i, : len(tokens)] = torch.tensor(tokens)
        mask[i, : len(tokens)] = 1
        row += [i] * len(answer)
        column += range(len(prompt) - 1, len(tokens) - 1)
        target += answer
    base, at = model.base_model.model, torch.tensor(row)
    hidden = base.model(input_ids=ids.cuda(), attention_mask=mask.cuda()).last_hidden_state[at, torch.tensor(column)]
    logs = -torch.nn.functional.cross_entropy(base.lm_head(hidden).float(), torch.tensor(target).cuda(), reduction="none")
    return torch.zeros(len(rows), device="cuda").index_add_(0, at.cuda(), logs), torch.bincount(at, minlength=len(rows)).cuda()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model")
    parser.add_argument("adapter")
    parser.add_argument("pairs")
    parser.add_argument("output")
    parser.add_argument("--steps", type=int, default=1200)
    parser.add_argument("--rate", type=float, default=1e-5)
    parser.add_argument("--batch", type=int, default=6)
    parser.add_argument("--beta", type=float, default=0.1)
    parser.add_argument("--keep", type=float, default=0.2, help="weight of learning the good text itself")
    args = parser.parse_args()
    random.seed(1)
    torch.manual_seed(1)
    tokenizer = AutoTokenizer.from_pretrained(args.model)
    model = PeftModel.from_pretrained(AutoModelForCausalLM.from_pretrained(args.model, dtype=torch.bfloat16).cuda(), args.adapter, is_trainable=True)
    model.config.use_cache = False
    for module in model.modules():
        if isinstance(module, torch.nn.Dropout):
            module.p = 0.0
    trained = [p for p in model.parameters() if p.requires_grad]
    for parameter in trained:
        parameter.data = parameter.data.float()
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()

    def encode(text: str) -> list[int]:
        return tokenizer.encode(text, add_special_tokens=False)

    data: list[Pair] = [(encode(x["prompt"]), encode(x["good"] + END), encode(x["bad"] + END)) for x in read_lines(args.pairs)]
    random.shuffle(data)
    held = min(VALIDATION, len(data) // 10)
    validation, data = data[:held], data[held:]

    def margins(batch: list[Pair]) -> tuple[torch.Tensor, torch.Tensor]:
        """How much more likely the good text is than the bad one, and the loss of the good text."""
        logs, tokens = chances(model, [(p, good) for p, good, _ in batch] + [(p, bad) for p, _, bad in batch], tokenizer.pad_token_id)
        count = len(batch)
        return logs[:count] - logs[count:], -logs[:count].sum() / tokens[:count].sum()

    def reference(rows: list[Pair]) -> list[float]:
        with torch.no_grad(), torch.autocast("cuda", torch.bfloat16):
            return [value for i in range(0, len(rows), 12) for value in margins(rows[i : i + 12])[0].tolist()]

    model.eval()
    first, first_validation = reference(data), reference(validation)

    def validate() -> str:
        model.eval()
        now = reference(validation)
        model.train()
        moved = sum(a > b for a, b in zip(now, first_validation)) / held
        return f"moved the right way {moved:.2f}, prefers the good text {sum(a > 0 for a in now) / held:.2f}"

    optimizer = torch.optim.AdamW(trained, lr=args.rate, weight_decay=0.0)
    print(len(data), "pairs,", held, "for validation:", validate(), flush=True)
    model.train()
    start, step, order = time.time(), 0, list(range(len(data)))
    while step < args.steps:
        random.shuffle(order)
        for i in range(0, len(order) - args.batch + 1, args.batch):
            if step >= args.steps:
                break
            rate = args.rate * min(1, (step + 1) / max(5, 0.05 * args.steps)) * 0.5 * (1 + math.cos(math.pi * step / args.steps))
            for group in optimizer.param_groups:
                group["lr"] = rate
            chosen = order[i : i + args.batch]
            with torch.autocast("cuda", torch.bfloat16):
                margin, own = margins([data[k] for k in chosen])
                gain = margin - torch.tensor([first[k] for k in chosen], device="cuda")
                loss = -torch.nn.functional.logsigmoid(args.beta * gain).mean() + args.keep * own
            loss.backward()
            torch.nn.utils.clip_grad_norm_(trained, 1.0)
            optimizer.step()
            optimizer.zero_grad(set_to_none=True)
            step += 1
            if step % 100 == 0 or step == args.steps:
                print(step, f"loss {loss.item():.3f},", validate(), f"{time.time() - start:.0f} s", flush=True)
    model.save_pretrained(args.output)
    tokenizer.save_pretrained(args.output)


if __name__ == "__main__":
    main()
