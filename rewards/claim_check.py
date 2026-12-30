"""Python access to the claim check of the extension.

The check itself is TypeScript and compares each sentence with the board and the engine lines.
Build it once with `npm run build:claim-check` in extension/. It needs Node 20 or newer.
This module keeps one Node process open, because GRPO asks for scores thousands of times.
"""

from __future__ import annotations

import atexit
import hashlib
import json
import os
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SCRIPT_ENV = "SECOND_CLAIM_CHECK"
TIMEOUT_SECONDS = 60.0
DEFAULT_SCRIPT = Path(__file__).resolve().parent.parent / "data/processed/claim_check/claim_check.mjs"


class ClaimCheckStoppedError(RuntimeError):
    """The Node process died or hung twice. Training must stop, because every score would be wrong."""


@dataclass(frozen=True)
class ClaimResult:
    """Provably false sentences of one explanation.

    The reasons field has one entry per dropped sentence.
    """

    sentences: int
    dropped: tuple[str, ...]
    reasons: tuple[str, ...]


class ClaimChecker:
    """One Node process that checks explanations against the board and the engine lines."""

    def __init__(self, script: Path | str | None = None, timeout: float = TIMEOUT_SECONDS) -> None:
        """Start the Node process. If the script was not built, raise FileNotFoundError."""
        path = Path(script or os.environ.get(SCRIPT_ENV) or DEFAULT_SCRIPT)
        if not path.is_file():
            raise FileNotFoundError(f"{path} not found. Run 'npm run build:claim-check' in extension/.")
        self.script = path
        self._timeout = timeout
        self._lock = threading.Lock()
        self._process = self._start()

    def _start(self) -> subprocess.Popen[str]:
        return subprocess.Popen(
            ["node", str(self.script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )

    def _ask(self, line: str) -> str:
        """Send one request. Return an empty string if the process died or took too long."""
        assert self._process.stdin and self._process.stdout
        timer = threading.Timer(self._timeout, self._process.kill)
        timer.start()
        try:
            self._process.stdin.write(line + "\n")
            self._process.stdin.flush()
            return self._process.stdout.readline()
        except OSError:
            return ""
        finally:
            timer.cancel()

    def check(self, engine: dict[str, Any], texts: list[str]) -> list[ClaimResult]:
        """Check texts about one position.

        The engine dict needs fen, eval_before and facts, and for a move also move_uci,
        eval_after and verdict. If the check fails, raise RuntimeError. If the process stopped, start it
        again once. If that does not help, raise ClaimCheckStoppedError.
        """
        keys = ("fen", "move_uci", "eval_before", "eval_after", "facts", "verdict")
        line = json.dumps({**{k: engine.get(k) for k in keys}, "texts": texts})
        with self._lock:
            reply = self._ask(line)
            if not reply:
                self.close()
                self._process = self._start()
                reply = self._ask(line)
        if not reply:
            raise ClaimCheckStoppedError("The claim check process stopped twice on the same texts.")
        answer = json.loads(reply)
        if "error" in answer:
            raise RuntimeError(f"Claim check failed: {answer['error']}")
        return [
            ClaimResult(int(r["sentences"]), tuple(r["dropped"]), tuple(r["reasons"]))
            for r in answer["results"]
        ]

    def close(self) -> None:
        """Stop the Node process."""
        self._process.kill()
        self._process.wait()
        for pipe in (self._process.stdin, self._process.stdout):
            if pipe:
                try:
                    pipe.close()
                except OSError:
                    pass  # Unsent text for a process that is gone


def claim_check_hash(script: Path | str | None = None) -> str:
    """Return the first 12 characters of the SHA-256 of the built check, to record which version gave a score."""
    path = Path(script or os.environ.get(SCRIPT_ENV) or DEFAULT_SCRIPT)
    return hashlib.sha256(path.read_bytes()).hexdigest()[:12]


_shared: ClaimChecker | None = None


def get_claim_checker() -> ClaimChecker:
    """Return the shared checker and start it on first use."""
    global _shared
    if _shared is None:
        _shared = ClaimChecker()
        atexit.register(_shared.close)
    return _shared
