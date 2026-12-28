// The contract every part of Rewind agrees on. Change shapes here first, then the code that uses them.
import type { Line, PosEval } from "./engine";
export type { Line, PosEval };

export const DEPTH = 20;
export const NODES = 2_000_000; // per-position cap, so one hard position can't hold up a game. Measured: about 1 min for a 40-move game on a 12-thread laptop
export const ENGINE_ID = "sf19-lite-d20-n2m-mpv2"; // bump when DEPTH/NODES/engine changes. Older analyses stay viewable and are redone only on request

export type Color = "white" | "black";
export type TimeClass = "bullet" | "blitz" | "rapid" | "daily";
export type Phase = "opening" | "middlegame" | "endgame";
export type Grade =
  | "brilliant" | "great" | "best" | "excellent" | "good" | "book"
  | "inaccuracy" | "mistake" | "miss" | "blunder";

export interface Player { username: string; rating: number; result: string } // result = chess.com code: win, checkmated, resigned, timeout, agreed, stalemate…

/** A chess.com game, trimmed to what we use. Stored in IndexedDB "games", keyed by uuid. */
export interface Game {
  uuid: string;
  url: string;          // chess.com game link
  pgn: string;          // includes {[%clk h:mm:ss]} comments
  end: number;          // end_time, unix seconds
  timeClass: TimeClass;
  timeControl: string;  // e.g. "180+2", "1/86400"
  rated: boolean;
  white: Player;
  black: Player;
}

/** Raw engine output for one game. Stored in IndexedDB "analyses", keyed by uuid. Never graded data. */
export interface Analysis {
  uuid: string;
  engine: string;              // ENGINE_ID at the time of analysis
  evals: (PosEval | null)[];   // one per position: index 0 = start, i = after ply i; null = game over there (mate/stalemate)
}

/** One graded move. Derived from Game + Analysis by review.ts, never stored. */
export interface MoveReview {
  ply: number;                 // 1-based half-move number
  color: Color;                // who moved
  san: string;
  uci: string;                 // e.g. "e2e4", "e7e8q"
  fenBefore: string;
  fenAfter: string;
  grade: Grade;
  winBefore: number;           // mover's win % (0-100) before the move, with best play
  winAfter: number;            // mover's win % after the move played
  epLoss: number;              // expected points lost, 0..1 (chess.com scale)
  accuracy: number;            // 0..100, Lichess per-move curve
  best?: { san: string; uci: string }; // engine's top move when it differs from the move played
  note?: string;               // plain-words explanation, set for inaccuracy/mistake/miss/blunder (and brilliant/great)
  clock?: number;              // mover's seconds left after the move (from %clk)
  spent?: number;              // seconds spent on the move
  opening?: { eco: string; name: string }; // deepest named opening reached so far
  phase: Phase;
}

export interface GameReview {
  uuid: string;
  moves: MoveReview[];
  whiteWin: number[];          // White's win % per position (length = moves + 1), for the eval graph/bar
  accuracy: Record<Color, number>;
  counts: Record<Color, Record<Grade, number>>;
  phaseAccuracy: Record<Color, Partial<Record<Phase, number>>>;
  opening?: { eco: string; name: string };
}

/** Opening book: position key (see fenKey) -> opening. */
export type Book = Map<string, { eco: string; name: string }>;

/** Position key shared by the openings build script and review.ts: board, turn, castling, en passant (chess.js 1.4 FEN). */
export const fenKey = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

/** One of your own mistakes turned into a puzzle. Stored in IndexedDB "practice", keyed by id. */
export interface PracticeItem {
  id: string;                  // `${uuid}:${ply}`
  uuid: string;
  ply: number;
  fen: string;                 // position before your mistake (you to move)
  bestUci: string;
  grade: Grade;
  phase: Phase;
  solved: boolean;
  tries: number;
  last: number;                // ms timestamp of last attempt (0 = never)
}
