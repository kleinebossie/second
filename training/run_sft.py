"""Train one LoRA adapter with SFT on a single GPU, from a script instead of a notebook.

It uses the same recipe config, tokenization and LoRA setup as phase12_2_sft_v1_1.ipynb.
The 0.8B model fits on a laptop GPU with 8 GB.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from training.phase12_utils import (
    attach_text_lora,
    find_latest_valid_checkpoint,
    load_qwen35_model_and_tokenizer,
    save_default_lora_adapter,
)
from training.sft_v2_data import (
    SFTv2DataCollator,
    load_sft_v2_config,
    load_sft_v2_records,
    tokenize_sft_v2_record,
)


def main() -> None:
    """Train the adapter and save it to <output>/final_adapter."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--train", type=Path, help="Use this file instead of the one in the config.")
    parser.add_argument("--val", type=Path, help="Use this file instead of the one in the config.")
    parser.add_argument("--output", type=Path, help="Use this folder instead of the one in the config.")
    parser.add_argument("--max-steps", type=int, default=-1, help="Stop early, for a speed test.")
    parser.add_argument("--micro-batch", type=int, help="Texts per pass. The size of a full step stays the same.")
    args = parser.parse_args()

    import torch
    from transformers import Trainer, TrainingArguments

    cfg = load_sft_v2_config(args.config)
    if cfg.lora_r is None or cfg.lora_alpha is None:
        raise ValueError(f"{args.config} is not a LoRA recipe.")
    output = args.output or Path(cfg.checkpoint_dir)
    batch = cfg.per_device_train_batch_size * cfg.gradient_accumulation_steps
    micro_batch = args.micro_batch or cfg.per_device_train_batch_size
    if batch % micro_batch:
        raise ValueError(f"--micro-batch must divide {batch}.")
    model, tokenizer = load_qwen35_model_and_tokenizer(cfg.base_model, torch_dtype=torch.bfloat16, strip_vision=True)
    model = attach_text_lora(
        model,
        lora_r=cfg.lora_r,
        lora_alpha=cfg.lora_alpha,
        lora_dropout=cfg.lora_dropout,
        target_modules=cfg.target_modules,
    )
    model.print_trainable_parameters()

    def features(path: Path, limit: int) -> list[dict[str, list[int]]]:
        return [
            tokenize_sft_v2_record(
                record,
                encode_fn=lambda s: tokenizer.encode(s, add_special_tokens=False),
                max_seq_length=cfg.max_seq_length,
                loss_on_answer_only=cfg.loss_on_answer_only,
            )
            for record in load_sft_v2_records(path, max_examples=limit)
        ]

    train = features(args.train or Path(cfg.train_data_path), cfg.max_examples)
    val = features(args.val or Path(cfg.val_data_path), 500)
    steps = max(1, len(train) // batch * cfg.num_train_epochs)
    trainer = Trainer(
        model=model,
        args=TrainingArguments(
            output_dir=str(output),
            num_train_epochs=cfg.num_train_epochs,
            max_steps=args.max_steps,
            per_device_train_batch_size=micro_batch,
            per_device_eval_batch_size=micro_batch,
            gradient_accumulation_steps=batch // micro_batch,
            gradient_checkpointing=True,
            gradient_checkpointing_kwargs={"use_reentrant": False},
            learning_rate=cfg.learning_rate,
            lr_scheduler_type=cfg.lr_scheduler_type,
            warmup_steps=max(5, int(steps * cfg.warmup_ratio)),
            logging_steps=cfg.logging_steps,
            save_strategy=cfg.save_strategy,
            save_steps=cfg.save_steps,
            save_total_limit=2,
            eval_strategy=cfg.eval_strategy,
            eval_steps=cfg.eval_steps,
            bf16=True,
            train_sampling_strategy="group_by_length",
            report_to="none",
            seed=42,
        ),
        train_dataset=train,
        eval_dataset=val,
        data_collator=SFTv2DataCollator(pad_token_id=tokenizer.pad_token_id),
    )
    trainer.train(resume_from_checkpoint=find_latest_valid_checkpoint(output))
    print(trainer.evaluate())
    print("Saved", save_default_lora_adapter(model, tokenizer, output / "final_adapter"))


if __name__ == "__main__":
    main()
