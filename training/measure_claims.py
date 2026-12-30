"""Measure how often a model makes provably false claims, with greedy decoding.

It writes one text per prompt and scores it with Reward v4. With --server it asks a running llama-server
instead of loading a model, to measure a quantized GGUF file. With --texts it scores the texts of an earlier
run again, for example after a change of the claim check.
The prompts need engine lines, for example devset-1.1 or rl_prompts_v1_2.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from importlib import metadata
from pathlib import Path
from typing import Any

from core.python.prompt import rebuild_v1_1_record
from data.pipeline.build_v1_2_datasets import read_jsonl, score_text, write_jsonl
from rewards.claim_check import claim_check_hash, get_claim_checker
from training.sft_data import BASE_MODEL_REVISIONS


def generate(model_id: str, adapter: str | None, prompts: list[str], batch_size: int) -> list[str]:
    """Write one text per prompt with greedy decoding."""
    import torch

    from training.phase12_utils import load_qwen35_model_and_tokenizer

    model, tokenizer = load_qwen35_model_and_tokenizer(model_id, padding_side="left", strip_vision=True)
    if adapter:
        from peft import PeftModel

        model = PeftModel.from_pretrained(model, adapter).merge_and_unload()
    model.eval()
    texts = [""] * len(prompts)
    order = sorted(range(len(prompts)), key=lambda i: len(prompts[i]))
    stop = tokenizer.convert_tokens_to_ids("<|im_end|>")
    for start in range(0, len(order), batch_size):
        ids = order[start : start + batch_size]
        inputs = tokenizer([prompts[i] for i in ids], return_tensors="pt", padding=True).to(model.device)
        with torch.no_grad():
            out = model.generate(
                **inputs, max_new_tokens=300, do_sample=False, eos_token_id=stop, pad_token_id=tokenizer.pad_token_id
            )
        for i, tokens in zip(ids, out[:, inputs["input_ids"].shape[1] :], strict=True):
            texts[i] = tokenizer.decode(tokens, skip_special_tokens=True).strip()
    return texts


def generate_with_server(url: str, prompts: list[str], parallel: int) -> list[str]:
    """Write one text per prompt with greedy decoding on a llama-server."""

    def ask(prompt: str) -> str:
        body = {"prompt": prompt, "temperature": 0, "n_predict": 300, "stop": ["<|im_end|>"], "cache_prompt": False}
        request = urllib.request.Request(
            f"{url}/completion", json.dumps(body).encode(), {"Content-Type": "application/json"}
        )
        with urllib.request.urlopen(request, timeout=300) as response:
            return str(json.load(response)["content"]).strip()

    with ThreadPoolExecutor(parallel) as pool:
        return list(pool.map(ask, prompts))


def summarize(rows: list[dict[str, Any]], texts: list[str]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Score the texts. Return the summary and one record per text."""
    records = []
    failed: Counter[str] = Counter()
    for row, text in zip(rows, texts, strict=True):
        claims = get_claim_checker().check(row, [text])[0]
        result = score_text(row, text, claims)
        failed.update(name for name, check in result.hard_checks.items() if not check.passed)
        records.append(
            {
                "id": row["id"],
                "text": text,
                "sentences": claims.sentences,
                "false": list(claims.dropped),
                "reasons": list(claims.reasons),
                "reward": result.reward,
                "key_point": result.soft_scores["key_point"],
                "substance": result.soft_scores["substance"],
                "better_move": result.soft_scores["better_move"],
                "words": len(text.split()),
            }
        )
    n = len(records)
    sentences = max(1, sum(r["sentences"] for r in records))
    summary = {
        "texts": n,
        "texts_with_false_claim_pct": round(100 * sum(bool(r["false"]) for r in records) / n, 1),
        "false_sentence_pct": round(100 * sum(len(r["false"]) for r in records) / sentences, 1),
        "sentences_per_text": round(sentences / n, 1),
        "words_per_text": round(sum(r["words"] for r in records) / n, 1),
        "mean_reward_v4": round(sum(r["reward"] for r in records) / n, 3),
        "mean_key_point": round(sum(r["key_point"] for r in records) / n, 3),
        "mean_substance": round(sum(r["substance"] for r in records) / n, 3),
        "mean_better_move": round(sum(r["better_move"] for r in records) / n, 3),
        "failed_checks": dict(failed.most_common()),
    }
    return summary, records


def describe_run(args: argparse.Namespace) -> dict[str, Any]:
    """Return what made this summary: the model, the prompts, the claim check and the code."""
    git = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=False)
    return {
        "model": args.model or args.server_model or args.server,
        "model_revision": BASE_MODEL_REVISIONS.get(args.model or ""),
        "adapter": args.adapter,
        "prompts": args.prompts.name,
        "prompts_sha256": hashlib.sha256(args.prompts.read_bytes()).hexdigest()[:12],
        "claim_check_sha256": claim_check_hash(),
        "commit": git.stdout.strip() or None,
        "transformers": metadata.version("transformers") if args.model else None,
    }


def main() -> None:
    """Generate, score, print the summary and save the texts."""
    parser = argparse.ArgumentParser(description=__doc__)
    source_group = parser.add_mutually_exclusive_group(required=True)
    source_group.add_argument("--model")
    source_group.add_argument("--server", help="Address of a llama-server, for example http://127.0.0.1:8099")
    source_group.add_argument("--texts", type=Path, help="Output file of an earlier run.")
    parser.add_argument("--server-model", help="Name of the file behind --server or --texts, for the summary.")
    parser.add_argument("--adapter")
    parser.add_argument("--prompts", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--summary", type=Path, help="Also save the summary to this file.")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--batch-size", type=int, default=16)
    args = parser.parse_args()

    source = list(read_jsonl(args.prompts))[: args.limit]
    saved = {r["id"]: r["text"] for r in read_jsonl(args.texts)} if args.texts else {}
    rows = [{**r, **rebuild_v1_1_record(r)} for r in source]
    prompts = [r["chat_prompt"] for r in rows]
    if args.texts:
        texts = [saved[r["id"]] for r in rows]
    elif args.server:
        texts = generate_with_server(args.server, prompts, args.batch_size)
    else:
        texts = generate(args.model, args.adapter, prompts, args.batch_size)
    summary, records = summarize(rows, texts)
    summary["made_with"] = describe_run(args)
    write_jsonl(args.output, records)
    print(json.dumps(summary, indent=2))
    if args.summary:
        args.summary.write_text(json.dumps(summary, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
