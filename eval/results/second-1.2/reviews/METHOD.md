# How the final blind test works

Written down on December 25, 2026, before any label of this test was scored.

**Main question:** how many texts have at least one false claim. All other numbers of the test (serious false claims, real reason, preference) are extra information.

**Positions.** 293 positions from the Lichess games of November 2026, at most one per game. Bullet games, bot games, abandoned games and games under 12 moves are left out. So are games from earlier tests. From each remaining game a script picked one random move after move 4, and Stockfish 19 (depth 12) gave it a verdict. A random draw per verdict then filled the set, so that rare verdicts such as Blunder have enough positions.

**Texts.** The real prompt builder, model file and claim check of each extension version, outside the browser: v1.1.4 with the 1.1 model against v1.2.0 with the 1.2 model. The engine lines are from Stockfish 19 at depth 18 (3 lines before the move, 1 after). One in six texts is long, one in five is for beginners. The models write without randomness (temperature 0).

**Reviewers.** Gemini 4 Neon. Nine reviewers per model, each with 32 or 33 positions, a board tool and Stockfish 19 (depth 18). The order of the two texts is random for each position. The reviewers do not know which systems wrote the texts.

**Claim check.** The texts were made with version `bfb7afcb9cc7` of the claim check. The reviews showed mistakes that a few new checks can catch, and those checks came after the test. So they do not count in the results.

**Limits.** Each position has one reviewer. In an earlier test, Claude and Gemini labeled the same 100 positions: they gave the same preference in 82%, and agreed in 79 to 87% on whether a text has a false claim. The rarer verdicts are more common here than in real games.

## The instructions of the reviewers

### Task: check two chess explanations of the same move, sentence by sentence

Two systems each explain the same chess move to a club player (TEXT A and TEXT B, random order per position). You see the position, the engine lines, the verdict and the win chances. Judge both texts by the same strict rules. Judge them separately: a claim that is false in A is also false in B.

Tools: `pos.py` (run `python3 pos.py` with `show`, `eval` or `attackers`; the docstring explains it). Check on the board, do not trust your own view of the position. Use `eval` when a claim depends on what happens next. Put many checks in one shell command. Do not use the web. In that folder read only this brief, your pack, `pos.py` and `check.py`. Do not start subagents.

### Labels, for each sentence A1, A2, ..., B1, B2, ...
- `ok`: everything in it that can be checked is true. Vague or dull but harmless text is `ok`. Judge like a fair, strong club player: normal simplifications are fine.
- `false`: at least one clear statement is wrong on the board or against the engine: wrong piece, square, attack, defence, threat, capture, material, who is better, what a move does, what the reply is, "for free" when it is a trade, a reason that is not the reason.
- `unclear`: really debatable. Use it rarely.

For each `false` sentence also give:
- `type`, one of: material-count, wins-material, trade-called-win, threat, attack-defence, piece-location, piece-activity, center-space, king-safety, development, pawn-structure, evaluation, reason, reply-effect, best-move-effect, line-order, side-mixup, check-mate, tactic-name, phase, contradiction, other.
- `quote`: the wrong words only.
- `why`: the correct fact, one short sentence.
- `serious` (bool): true if it would mislead a club player about what matters in the position, false for a small slip.

For each position also give:
- `reason_ok`: `{"A": bool, "B": bool}`: does the text give the real reason for the verdict, or a fair part of it?
- `better`: "A", "B" or "same": which text would you rather give a club player, looking at truth first, then usefulness?

### Output
A JSON list, one object per position, written to the path in your instructions:
`{"id":"f0001","sentences":{"A1":{"label":"ok"},"B1":{"label":"false","type":"wins-material","quote":"...","why":"...","serious":true}},"reason_ok":{"A":true,"B":false},"better":"A"}`

Then run `python3 check.py <pack> <output>` until it says ALL GOOD. Final reply: at most 60 words, only the counts.
