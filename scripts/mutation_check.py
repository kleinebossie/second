"""Fast targeted mutation tester for critical security, verdict, and reward logic.

Temporarily applies single-point mutations in isolated copies or restores originals
via try/finally, runs the relevant fast test suite, and verifies every mutant is killed.
Exit code is 0 iff 100% of mutants are killed.
"""

from __future__ import annotations

import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Mutant:
    name: str
    rel_path: str
    target: str
    replacement: str
    test_cmd: tuple[str, ...]
    cwd: Path = REPO_ROOT


MUTANTS: tuple[Mutant, ...] = (
    # 1. Core verdict classification boundaries (core/python/facts.py)
    Mutant(
        name="verdict_blunder_threshold_20_to_25",
        rel_path="core/python/facts.py",
        target="    if drop >= 20.0:\n        return \"Blunder\"",
        replacement="    if drop >= 25.0:\n        return \"Blunder\"",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "core/python/test_core.py"),
    ),
    Mutant(
        name="verdict_mistake_threshold_10_to_15",
        rel_path="core/python/facts.py",
        target="    if drop >= 10.0:\n        return \"Mistake\"",
        replacement="    if drop >= 15.0:\n        return \"Mistake\"",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "core/python/test_core.py"),
    ),
    Mutant(
        name="verdict_inaccuracy_threshold_5_to_8",
        rel_path="core/python/facts.py",
        target="    if drop >= 5.0:\n        return \"Inaccuracy\"",
        replacement="    if drop >= 8.0:\n        return \"Inaccuracy\"",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "core/python/test_core.py"),
    ),
    Mutant(
        name="verdict_only_move_gap_15_to_30",
        rel_path="core/python/facts.py",
        target="            if (wc_before - wc_second) >= 15.0:\n                return \"Only move\"",
        replacement="            if (wc_before - wc_second) >= 30.0:\n                return \"Only move\"",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "core/python/test_core.py"),
    ),
    # 2. Reward scorer hard-fail gating & graded penalties (rewards/scorer.py)
    Mutant(
        name="reward_v2_bypass_hard_fail_gate",
        rel_path="rewards/scorer.py",
        target="        if not passed_all_hard:\n            final_reward = compute_graded_hard_penalty(hard_results)",
        replacement="        if False:\n            final_reward = compute_graded_hard_penalty(hard_results)",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "rewards/test_rewards.py", "tests/test_properties_rewards.py"),
    ),
    Mutant(
        name="reward_v1_hard_fail_penalty_zero",
        rel_path="rewards/scorer.py",
        target="        if not passed_all_hard:\n            final_reward = -1.0",
        replacement="        if not passed_all_hard:\n            final_reward = 0.0",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "rewards/test_rewards.py", "tests/test_properties_rewards.py"),
    ),
    Mutant(
        name="reward_fatal_penalty_halved",
        rel_path="rewards/scorer.py",
        target="    fatal_penalty = -0.50 * fatal_count",
        replacement="    fatal_penalty = -0.20 * fatal_count",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "rewards/test_rewards.py", "tests/test_properties_rewards.py"),
    ),
    Mutant(
        name="reward_length_mult_floor_broken",
        rel_path="rewards/scorer.py",
        target="        if count <= 15:\n            return 0.2",
        replacement="        if count <= 15:\n            return 1.0",
        test_cmd=(sys.executable, "-m", "pytest", "-q", "-x", "rewards/test_rewards.py", "tests/test_properties_rewards.py"),
    ),
    # 3. Fair-play lock security gates (extension/src/lock.ts)
    Mutant(
        name="lock_allow_non_lichess_hosts",
        rel_path="extension/src/lock.ts",
        target="  if (!isLichess && !isLocalDev) {\n    return { pageType: 'other', isAllowedType: false };\n  }",
        replacement="  if (false && !isLichess && !isLocalDev) {\n    return { pageType: 'other', isAllowedType: false };\n  }",
        test_cmd=("npx", "vitest", "run", "test/lock.test.ts", "test/lock.property.test.ts"),
        cwd=REPO_ROOT / "extension",
    ),
    Mutant(
        name="lock_fail_open_on_unfinished_game",
        rel_path="extension/src/lock.ts",
        target="      if (statusResult.isFinished) {",
        replacement="      if (statusResult.isFinished || !statusResult.status) {",
        test_cmd=("npx", "vitest", "run", "test/lock.test.ts", "test/lock.property.test.ts"),
        cwd=REPO_ROOT / "extension",
    ),
    Mutant(
        name="lock_fail_open_on_http_error",
        rel_path="extension/src/lock.ts",
        target="      if (!response.ok) {\n        const httpErrResult: GameStatusResult = {\n          isFinished: false,",
        replacement="      if (!response.ok) {\n        const httpErrResult: GameStatusResult = {\n          isFinished: true, status: 'mate',\n        }; return httpErrResult; /*",
        test_cmd=("npx", "vitest", "run", "test/lock.test.ts", "test/lock.property.test.ts"),
        cwd=REPO_ROOT / "extension",
    ),
    Mutant(
        name="lock_allow_puzzle_pages",
        rel_path="extension/src/lock.ts",
        target="    case 'puzzle':\n      return {\n        allowed: false,",
        replacement="    case 'puzzle':\n      return {\n        allowed: true as any,",
        test_cmd=("npx", "vitest", "run", "test/lock.test.ts", "test/lock.property.test.ts"),
        cwd=REPO_ROOT / "extension",
    ),
    Mutant(
        name="lock_ignore_429_rate_limit",
        rel_path="extension/src/lock.ts",
        target="      if (response.status === 429) {",
        replacement="      if (false && response.status === 429) {",
        test_cmd=("npx", "vitest", "run", "test/lock.test.ts", "test/lock.property.test.ts"),
        cwd=REPO_ROOT / "extension",
    ),
)


def main() -> int:
    killed = 0
    survived: list[str] = []

    for mutant in MUTANTS:
        path = REPO_ROOT / mutant.rel_path
        original = path.read_text(encoding="utf-8")
        if mutant.target not in original:
            print(f"[ERROR] Target snippet not found for mutant {mutant.name} in {mutant.rel_path}")
            return 2

        mutated = original.replace(mutant.target, mutant.replacement, 1)
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
        try:
            path.write_text(mutated, encoding="utf-8")
            proc = subprocess.run(
                mutant.test_cmd,
                cwd=mutant.cwd,
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
        finally:
            path.write_text(original, encoding="utf-8")

        if proc.returncode != 0:
            killed += 1
            print(f"[KILLED]   {mutant.name}")
        else:
            survived.append(mutant.name)
            print(f"[SURVIVED] {mutant.name}")

    total = len(MUTANTS)
    print(f"\nMutation score: {killed}/{total} ({100.0 * killed / total:.1f}%) killed.")
    if survived:
        print("Surviving mutants:", ", ".join(survived))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
