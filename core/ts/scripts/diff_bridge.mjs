/**
 * Batch stdin/stdout runner for live Python <-> TypeScript differential parity testing.
 * Reads a JSON array of test cases on stdin and emits a JSON array of results on stdout.
 */
import fs from "node:fs";
import {
  buildUserMessage,
  classifyVerdict,
  extractFacts,
  formatQwenChatPrompt,
  roundPct,
  scoreToWhiteCp,
  winChanceSide,
  winChanceWhite,
} from "../dist/index.js";

const input = JSON.parse(fs.readFileSync(0, "utf-8"));
const results = [];

for (const item of input) {
  if (item.kind === "score") {
    const cp = scoreToWhiteCp(item.score);
    const wcWhite = winChanceWhite(item.score);
    const wcSideTrue = winChanceSide(item.score, true);
    const wcSideFalse = winChanceSide(item.score, false);
    results.push({
      cp,
      wcWhite,
      wcSideTrue,
      wcSideFalse,
      pctWhite: roundPct(wcWhite),
    });
  } else if (item.kind === "prompt") {
    try {
      const facts = extractFacts(
        item.task,
        item.fen,
        item.eval_before,
        item.eval_after ?? null,
        item.move_uci ?? null
      );
      const userMessage = buildUserMessage(
        item.task,
        item.level,
        item.detail,
        item.fen,
        item.eval_before,
        item.eval_after ?? null,
        item.move_uci ?? null
      );
      const chatPrompt = formatQwenChatPrompt(userMessage);
      const verdict =
        item.task === "explain_move" && item.move_uci
          ? classifyVerdict(item.eval_before, item.eval_after ?? null, item.move_uci)
          : null;
      results.push({
        ok: true,
        facts,
        userMessage,
        chatPrompt,
        verdict,
      });
    } catch (err) {
      results.push({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

process.stdout.write(JSON.stringify(results));
