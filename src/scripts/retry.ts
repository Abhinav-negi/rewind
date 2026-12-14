// Makes a board playable from one position and checks each attempt. Shared by Review (Retry) and Practice.
import { Chess } from "chess.js";
import type { Key } from "@lichess-org/chessground/types";
import { judge, type Target } from "./judge.ts";
import { allowMoves, pair, type Board } from "./board.ts";

export type { Target };
export type RetryState = "ready" | "checking" | "right" | "wrong";
export interface Retry { hint(): void; answer(): void; stop(): void }

export function retry(b: Board, t: Target, on: (s: RetryState) => void): Retry {
  const best = pair(t.best.pv[0]);
  let live = true, timer = 0;

  function arm() {
    b.el.style.setProperty("--lm", "");
    b.cg.set({ fen: t.fen, lastMove: undefined });
    allowMoves(b, t.fen, attempt);
    b.shapes([]);
    on("ready");
  }

  async function attempt(orig: Key, dest: Key) {
    const c = new Chess(t.fen);
    // shortcut: promotes to the best move's piece when it's the same squares, else a queen; no picker.
    const top = t.best.pv[0] ?? "";
    const m = c.move({ from: orig, to: dest, promotion: (top.startsWith(orig + dest) && top[4]) || "q" });
    // Redraw from the FEN so castling, en passant and promotion look right.
    b.cg.set({ fen: c.fen(), lastMove: [orig, dest], viewOnly: true, check: c.inCheck() ? (c.turn() === "w" ? "white" : "black") : false });
    on("checking");
    let ok = false;
    try { ok = await judge(t, m.lan); } catch (e) { console.error(e); }
    if (!live) return;
    on(ok ? "right" : "wrong");
    if (!ok) timer = window.setTimeout(() => live && arm(), 900);
  }

  b.playable(true);
  arm();
  return {
    hint: () => best && b.shapes([{ orig: best[0], brush: "hint" }]),
    answer: () => best && b.shapes([{ orig: best[0], dest: best[1], brush: "best" }]),
    stop() { live = false; clearTimeout(timer); b.cg.set({ viewOnly: true, movable: { dests: new Map() } }); },
  };
}
