"""Single-command deterministic verification loop for Second.

Runs all static analysis, type checks, dead-code checks, architecture/policy gates,
property-based tests, Z3 formal proofs, live Python<->TypeScript differential parity,
unit/integration suites, and production builds.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def _run_step(label: str, cmd: list[str], cwd: Path = REPO_ROOT) -> None:
    print(f"\n==> {label}")
    t0 = time.monotonic()
    proc = subprocess.run(cmd, cwd=cwd, check=False)
    elapsed = time.monotonic() - t0
    if proc.returncode != 0:
        print(f"[FAIL] {label} ({elapsed:.2f}s)")
        raise SystemExit(proc.returncode)
    print(f"[PASS] {label} ({elapsed:.2f}s)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Run all deterministic verification gates for Second.")
    parser.add_argument(
        "--mutation",
        action="store_true",
        help="Also run targeted mutation checks (adds ~15-25s).",
    )
    args = parser.parse_args()

    py = sys.executable
    py_targets = [
        "core/python",
        "rewards",
        "data/sources",
        "data/pipeline",
        "eval",
        "export",
        "training",
        "demo_space",
        "tests",
        "scripts",
        "conftest.py",
    ]
    mypy_targets = [
        "core/python",
        "rewards",
        "eval",
        "export",
        "training",
        "data/sources",
        "data/pipeline",
        "demo_space/app.py",
        "demo_space/prepare_hf_space.py",
        "tests",
        "scripts",
    ]

    _run_step("Python lint (ruff)", [py, "-m", "ruff", "check", *py_targets])
    _run_step("Python typecheck (mypy)", [py, "-m", "mypy", *mypy_targets])
    _run_step("TS core build", ["npm", "run", "build"], cwd=REPO_ROOT / "core" / "ts")
    _run_step("TS core typecheck", ["npm", "run", "typecheck"], cwd=REPO_ROOT / "core" / "ts")
    _run_step("TS core tests + fast-check properties", ["npm", "test"], cwd=REPO_ROOT / "core" / "ts")
    _run_step("Claim check for the rewards", ["npm", "run", "build:claim-check"], cwd=REPO_ROOT / "extension")
    os.environ["SECOND_REQUIRE_CLAIM_CHECK"] = "1"
    _run_step("Python full tests + architecture + Hypothesis + Z3 + differential parity", [py, "-m", "pytest", "-q"])
    _run_step("Extension typecheck", ["npm", "run", "typecheck"], cwd=REPO_ROOT / "extension")
    _run_step(
        "Demo Space static typecheck",
        ["npx", "tsc", "-p", "../demo_space/static/tsconfig.json", "--noEmit"],
        cwd=REPO_ROOT / "extension",
    )
    _run_step(
        "TypeScript lint (Biome)",
        ["npx", "biome", "lint", "--diagnostic-level=error"],
        cwd=REPO_ROOT / "extension",
    )
    _run_step(
        "Extension dead-code & unused-export check (Knip)",
        ["npx", "knip", "--no-progress"],
        cwd=REPO_ROOT / "extension",
    )
    _run_step("Extension tests + fair-play lock properties", ["npm", "test"], cwd=REPO_ROOT / "extension")
    _run_step("Extension production build + CSP verification", ["npm", "run", "build"], cwd=REPO_ROOT / "extension")
    _run_step("Firefox add-on production build", ["npm", "run", "build:firefox"], cwd=REPO_ROOT / "extension")
    _run_step("Demo Space static production build", ["node", "demo_space/static/build.js"])

    if args.mutation:
        _run_step("Targeted mutation checks", [py, "scripts/mutation_check.py"])

    print("\nALL VERIFICATION GATES PASSED.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
