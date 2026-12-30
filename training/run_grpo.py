"""Train one LoRA adapter with GRPO and Reward v4 on a single GPU, from a script instead of a notebook.

It uses the same three reward streams as phase12_3_grpo_v1_1.ipynb. Reward v4 adds the claim check,
so build it first (see rewards/claim_check.py) and use prompts with engine lines.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from rewards.claim_check import get_claim_checker
from training.grpo_data import (
    MonitoredGRPOReward,
    build_multi_objective_reward_funcs,
    load_grpo_config,
    load_rl_prompt_records,
)
from training.phase12_utils import (
    find_latest_valid_checkpoint,
    load_trainable_lora_adapter,
    persist_grpo_telemetry,
    save_default_lora_adapter,
    validate_trl_grpo_kwargs,
)


def main() -> None:
    """Train the adapter, save it to <output>/final_adapter and keep the reward log."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--adapter", type=Path, help="SFT adapter to start from, instead of the one in the config.")
    parser.add_argument("--output", type=Path, help="Use this folder instead of the one in the config.")
    parser.add_argument("--exclude", type=Path, help="Leave out the prompts of this file, because it measures the result.")
    parser.add_argument("--max-steps", type=int)
    parser.add_argument("--learning-rate", type=float)
    parser.add_argument("--gradient-accumulation-steps", type=int)
    parser.add_argument("--micro-batch", type=int, help="Texts per training pass. The size of a full step stays the same.")
    parser.add_argument("--generation-parts", type=int, default=1, help="Write the texts of one step in parts, for a small GPU.")
    parser.add_argument("--save-steps", type=int)
    parser.add_argument("--seed", type=int, default=42, help="Use another seed to continue a run with other prompts first.")
    args = parser.parse_args()

    from datasets import Dataset
    from transformers import TrainerCallback
    from trl import GRPOConfig, GRPOTrainer

    cfg = load_grpo_config(args.config)
    get_claim_checker()  # Fail now, because errors during scoring only give a low reward
    output = args.output or Path(cfg.checkpoint_dir)
    batch = args.micro_batch or cfg.per_device_train_batch_size
    accumulation = args.gradient_accumulation_steps or cfg.gradient_accumulation_steps
    accumulation = accumulation * cfg.per_device_train_batch_size // batch
    excluded: set[str] = set()
    if args.exclude:
        with open(args.exclude, encoding="utf-8") as f:
            excluded = {str(json.loads(line)["game_id"]) for line in f if line.strip()}
    records = [
        r for r in load_rl_prompt_records(cfg.rl_prompts_path, keep_engine=True) if str(r["game_id"]) not in excluded
    ]
    dataset = Dataset.from_list([{"prompt": r["prompt"], "id": r["id"], "engine": r["engine"]} for r in records])
    print(f"{len(dataset)} prompts, {len(excluded)} games left out")

    model, tokenizer = load_trainable_lora_adapter(cfg.base_model, args.adapter or cfg.sft_adapter_dir)
    trl_options = validate_trl_grpo_kwargs(
        GRPOConfig,
        per_device_train_batch_size=batch,
        gradient_accumulation_steps=accumulation,
        num_generations=cfg.num_generations,
        loss_type=cfg.loss_type,
        multi_objective_aggregation=cfg.multi_objective_aggregation,
        reward_weights=cfg.reward_weights,
    )
    # Write all texts of one step in one go. In small groups the GPU mostly waits.
    trl_options["steps_per_generation"] = accumulation // args.generation_parts
    monitor = MonitoredGRPOReward(
        log_interval_batches=10 * args.generation_parts,
        reward_version=cfg.reward_version,
        group_size=cfg.num_generations,
        scale_logged_reward=False,
    )

    class SaveRewardLog(TrainerCallback):
        """Write new reward summaries to disk after each step."""

        seen = 0

        def on_step_end(self, args: Any, state: Any, control: Any, **kwargs: Any) -> None:
            """Print and save the summaries that came in during this step."""
            for summary in monitor.step_summaries[self.seen :]:
                samples = monitor.sampled_outputs.get(summary["step"], [])
                persist_grpo_telemetry(output, [{**summary, "global_step": state.global_step}], {state.global_step: samples})
                print(
                    f"[{state.global_step}] reward {summary['mean_reward']:.3f}, hard fail {summary['hard_fail_rate']:.1f}%, "
                    f"words {summary['avg_word_count']:.1f} (spread {summary['group_length_std']:.1f})",
                    flush=True,
                )
            self.seen = len(monitor.step_summaries)

    trainer = GRPOTrainer(
        model=model,
        reward_funcs=build_multi_objective_reward_funcs(monitor),
        train_dataset=dataset,
        processing_class=tokenizer,
        callbacks=[SaveRewardLog()],
        args=GRPOConfig(
            output_dir=str(output),
            max_steps=args.max_steps or cfg.max_steps,
            per_device_train_batch_size=batch,
            gradient_accumulation_steps=accumulation,
            num_generations=cfg.num_generations,
            max_completion_length=cfg.max_completion_length,
            mask_truncated_completions=True,
            temperature=cfg.temperature,
            learning_rate=args.learning_rate or cfg.learning_rate,
            beta=cfg.beta,
            warmup_steps=cfg.warmup_steps,
            logging_steps=cfg.logging_steps,
            save_strategy="steps",
            save_steps=args.save_steps or cfg.save_steps,
            save_total_limit=cfg.save_total_limit,
            bf16=True,
            gradient_checkpointing=True,
            gradient_checkpointing_kwargs={"use_reentrant": False},
            use_vllm=False,
            report_to="none",
            seed=args.seed,
            **trl_options,
        ),
    )
    trainer.train(resume_from_checkpoint=find_latest_valid_checkpoint(output))
    print("Saved", save_default_lora_adapter(model, tokenizer, output / "final_adapter"))


if __name__ == "__main__":
    main()
