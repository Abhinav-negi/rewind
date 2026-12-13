// Is a retried move good enough? Pure apart from the engine call, which tests can replace.
import { Chess } from "chess.js";
import { analyse } from "../lib/engine.ts";
import { winPercent } from "../lib/review.ts";
import type { Line } from "../lib/types.ts";

/** A position to solve: the stored engine lines for it (White's view, as engine.ts returns them). */
export interface Target { fen: string; best: Line; second?: Line }

const TOLERANCE = 2; // 0.02 expected points, in win-% points (0..100)
const deepEval = async (fen: string): Promise<Line> => (await analyse(fen, 14, 1)).lines[0];

/** Accept the best move, the 2nd line if it's within tolerance, or any move a fresh search finds within tolerance. */
export async function judge(t: Target, uci: string, evalAfter = deepEval): Promise<boolean> {
  if (uci === t.best.pv[0]) return true;
  const c = new Chess(t.fen);
  const pov = c.turn() === "w" ? (w: number) => w : (w: number) => 100 - w;
  const best = pov(winPercent(t.best));
  if (t.second && uci === t.second.pv[0]) return best - pov(winPercent(t.second)) <= TOLERANCE;
  try { c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return false; }
  if (c.isCheckmate()) return true;
  // The engine can't search a finished position: stalemate is a draw.
  const after = c.isStalemate() ? 50 : winPercent(await evalAfter(c.fen()));
  return best - pov(after) <= TOLERANCE;
}
