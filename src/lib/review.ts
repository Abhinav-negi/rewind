// Turns a game + raw engine output into graded moves. Pure: no DOM, no storage.
// Win % and accuracy maths are ported from Lichess; grade tiers are chess.com's; brilliant/great/miss/book are ours.
import { Chess } from "chess.js";
import type { Square } from "chess.js";
import { fenKey } from "./types.ts";
import { ORDER } from "./grades.ts";
import type { Analysis, Book, Color, Game, GameReview, Grade, Line, MoveReview, Phase } from "./types.ts";

export interface ParsedMove {
  san: string; uci: string; color: Color; fenBefore: string; fenAfter: string; clock?: number;
}

/** PGN -> positions and moves. fens[0] = start, fens[i] = after ply i. */
export function parseGame(pgn: string): { fens: string[]; moves: ParsedMove[]; timeControl?: string } {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const clocks = new Map<string, number>();
  for (const { fen, comment } of chess.getComments()) {
    const m = comment.match(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/);
    if (m) clocks.set(fen, +m[1] * 3600 + +m[2] * 60 + +m[3]);
  }
  const history = chess.history({ verbose: true });
  const moves = history.map((m): ParsedMove => ({
    san: m.san, uci: m.lan, color: m.color === "w" ? "white" : "black",
    fenBefore: m.before, fenAfter: m.after, clock: clocks.get(m.after),
  }));
  const fens = [history[0]?.before ?? chess.fen(), ...moves.map((m) => m.fenAfter)];
  return { fens, moves, timeControl: chess.getHeaders().TimeControl };
}

const rawWinningChances = (cp: number) => 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;

/** White's win % (0..100) for an engine line (scores already from White's view). */
export function winPercent(line: Line): number {
  const cp = line.mate !== undefined
    ? (21 - Math.min(10, Math.abs(line.mate))) * 100 * Math.sign(line.mate)
    : Math.max(-1000, Math.min(1000, line.cp ?? 0));
  return 50 + 50 * rawWinningChances(cp);
}

/** White's win % in a finished position: checkmate = side to move lost, stalemate = draw. */
function terminalWin(fen: string): number {
  const c = new Chess(fen);
  return c.isCheckmate() ? (c.turn() === "w" ? 0 : 100) : 50;
}

/** Accuracy of one move from the mover's win % before and after (Lichess curve). */
export function moveAccuracy(winBefore: number, winAfter: number): number {
  if (winAfter >= winBefore) return 100;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * (winBefore - winAfter)) - 3.166924740191411 + 1;
  return Math.max(0, Math.min(100, raw));
}

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const stdDev = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Lichess game accuracy: volatility-weighted mean and harmonic mean of move accuracies, averaged. */
export function gameAccuracy(whiteWin: number[], startColor: Color = "white"): Record<Color, number> {
  const n = whiteWin.length;
  const size = clamp(Math.floor((n - 1) / 10), 2, 8);
  const windows = [
    ...Array.from({ length: Math.max(0, Math.min(size, n) - 2) }, () => whiteWin.slice(0, size)),
    ...(n <= size ? [whiteWin] : Array.from({ length: n - size + 1 }, (_, i) => whiteWin.slice(i, i + size))),
  ];
  const weights = windows.map((w) => clamp(stdDev(w), 0.5, 12));
  const per: Record<Color, { acc: number; w: number }[]> = { white: [], black: [] };
  for (let i = 0; i < n - 1; i++) {
    const color: Color = (i % 2 === 0) === (startColor === "white") ? "white" : "black";
    const pov = (x: number) => (color === "white" ? x : 100 - x);
    per[color].push({ acc: moveAccuracy(pov(whiteWin[i]), pov(whiteWin[i + 1])), w: weights[i] });
  }
  const colorAcc = (xs: { acc: number; w: number }[]) => {
    if (!xs.length) return 100; // shortcut: no moves = nothing to fault, Lichess returns None instead
    const weighted = xs.reduce((s, x) => s + x.acc * x.w, 0) / xs.reduce((s, x) => s + x.w, 0);
    const harmonic = xs.length / xs.reduce((s, x) => s + 1 / Math.max(1, x.acc), 0);
    return (weighted + harmonic) / 2;
  };
  return { white: colorAcc(per.white), black: colorAcc(per.black) };
}

/** Eval text from `pov`'s side: "+0.8", "−1.4", "M3", "−M2", "#" (game over). */
export function fmtEval(line: Line | null, pov: Color): string {
  if (!line) return "#";
  const s = pov === "white" ? 1 : -1;
  if (line.mate !== undefined) return `${line.mate * s > 0 ? "" : "−"}M${Math.abs(line.mate)}`;
  const v = ((line.cp ?? 0) * s) / 100, abs = Math.abs(v).toFixed(1);
  return abs === "0.0" ? abs : `${v > 0 ? "+" : "−"}${abs}`;
}

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };

/** Mover's material minus opponent's, from a FEN board. */
/** A recapture, or taking a piece worth at least as much as the capturer: the "only move" but not a "great" find. */
function obviousCapture(m: { uci: string; fenBefore: string }, prev?: { uci: string }): boolean {
  const to = m.uci.slice(2, 4) as Square;
  const board = new Chess(m.fenBefore);
  const taken = board.get(to), mover = board.get(m.uci.slice(0, 2) as Square);
  if (!taken) return false; // not a capture (en passant also lands here; a pawn-for-pawn swap is never "great" anyway)
  return prev?.uci.slice(2, 4) === to || VALUE[taken.type] >= VALUE[mover!.type];
}

function balance(fen: string, color: Color): number {
  let w = 0;
  for (const ch of fen.split(" ")[0]) {
    const v = VALUE[ch.toLowerCase()];
    if (v) w += ch === ch.toUpperCase() ? v : -v;
  }
  return color === "white" ? w : -w;
}

/** Knights, bishops, rooks and queens of both sides, for the endgame test. */
function pieceMaterial(fen: string): number {
  let t = 0;
  for (const ch of fen.split(" ")[0].toLowerCase()) if (ch !== "p") t += VALUE[ch] ?? 0;
  return t;
}

/** FENs after playing UCI moves from `fen`; stops early at an illegal move (chess.js throws). */
function playLine(fen: string, ucis: string[]): string[] {
  const c = new Chess(fen), out: string[] = [];
  for (const u of ucis) {
    try { c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    out.push(c.fen());
  }
  return out;
}

function sanOf(fen: string, uci: string): string {
  try { return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; }
  catch { return uci; }
}

const fmtClock = (s: number) => {
  const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
const fmtSpent = (s: number) => (s < 1 ? "under 1s" : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

/** chess.com's expected-points table for a move that isn't the engine's best (0.10 = 10 win-% points lost). */
export const basicGrade = (epLoss: number): Grade =>
  epLoss <= 0.02 ? "excellent" : epLoss <= 0.05 ? "good" : epLoss <= 0.1 ? "inaccuracy" : epLoss <= 0.2 ? "mistake" : "blunder";

/** Grade every move of a game. `analysis.evals` must have one entry per position. */
export function reviewGame(game: Game, analysis: Analysis, book?: Book): GameReview {
  const { fens, moves } = parseGame(game.pgn);
  const evals = analysis.evals;
  if (evals.length !== fens.length) throw new Error(`analysis has ${evals.length} positions, game has ${fens.length}`);
  const whiteWin = fens.map((f, i) => (evals[i] ? winPercent(evals[i]!.lines[0]) : terminalWin(f)));

  const tc = game.timeControl;
  const timed = !!tc && !tc.includes("/");
  const [base, inc = 0] = timed ? tc.split("+").map(Number) : [0, 0];
  const lastClock: Partial<Record<Color, number>> = {};

  const out: MoveReview[] = [];
  let inBook = true;
  let opening: { eco: string; name: string } | undefined;

  moves.forEach((m, idx) => {
    const ply = idx + 1;
    const pov = (w: number) => (m.color === "white" ? w : 100 - w);
    const mine = (mate?: number) => mate !== undefined && (m.color === "white" ? mate > 0 : mate < 0);
    const before = evals[ply - 1]!, after = evals[ply];
    const top = before.lines[0];
    const winBefore = pov(whiteWin[ply - 1]), winAfter = pov(whiteWin[ply]);
    const epLoss = Math.max(0, (winBefore - winAfter) / 100);

    const hit = book?.get(fenKey(m.fenAfter));
    if (hit) opening = hit;
    inBook = inBook && !!hit;

    let grade: Grade;
    if (inBook) grade = "book";
    else if (m.uci === top.pv[0]) grade = "best";
    else grade = basicGrade(epLoss);

    // Sacrifice: material stays ≥2 down after the opponent's best reply AND after our next move (rules out trades/recaptures).
    if ((grade === "best" || grade === "excellent") && winBefore < 90 && winAfter >= 50 && after && after.lines[0].pv.length >= 2) {
      const b0 = balance(m.fenBefore, m.color);
      const line = playLine(m.fenAfter, after.lines[0].pv.slice(0, 2));
      if (line.length === 2 && line.every((f) => balance(f, m.color) <= b0 - 2)) grade = "brilliant";
    }
    if (grade === "best" && before.lines[1] && winBefore >= 10 && winBefore <= 90
      && pov(winPercent(top)) - pov(winPercent(before.lines[1])) >= 10
      && new Chess(m.fenBefore).moves().length > 1 && !obviousCapture(m, moves[idx - 1])) grade = "great";
    const prev = out[idx - 1]?.grade;
    if ((prev === "mistake" || prev === "blunder") && epLoss >= 0.1 && (grade === "mistake" || grade === "blunder")) grade = "miss";

    const best = top.pv[0] && top.pv[0] !== m.uci ? { san: sanOf(m.fenBefore, top.pv[0]), uci: top.pv[0] } : undefined;

    let clock: number | undefined, spent: number | undefined;
    if (timed && m.clock !== undefined) {
      clock = m.clock;
      spent = Math.max(0, (lastClock[m.color] ?? base) - m.clock + inc);
      lastClock[m.color] = m.clock;
    }

    let note: string | undefined;
    if (grade === "brilliant") note = "A sacrifice that works.";
    else if (grade === "great") note = "The only good move here.";
    else if (grade === "miss") note = `Your opponent slipped. ${best?.san ?? "The best move"} would have punished it.`;
    else if (grade === "inaccuracy" || grade === "mistake" || grade === "blunder") {
      const parts: string[] = [];
      if (mine(top.mate)) parts.push(`Missed mate in ${Math.abs(top.mate!)}.`);
      const theirMate = after?.lines[0].mate;
      if (theirMate !== undefined && !mine(theirMate)) parts.push(`This allows mate in ${Math.abs(theirMate)}.`);
      if (!parts.length && after) {
        const line = playLine(m.fenAfter, after.lines[0].pv.slice(0, 4));
        const lost = balance(m.fenBefore, m.color) - balance(line.at(-1) ?? m.fenAfter, m.color);
        const myLost = (p: string) => count(m.fenBefore, m.color, p) > count(line.at(-1) ?? m.fenAfter, m.color, p);
        const what = lost >= 7 ? "your queen" : lost >= 4 ? "a rook"
          : lost >= 2 ? (myLost("n") ? "a knight" : myLost("b") ? "a bishop" : "a piece") : lost >= 1 ? "a pawn" : "";
        if (what) parts.push(`Gives away ${what}.`);
      }
      if (best) parts.push(`Best was ${best.san} (${fmtEval(top, m.color)}).`);
      note = parts.join(" ") || undefined;
    }
    if (note && clock !== undefined && spent !== undefined) note += ` You spent ${fmtSpent(spent)} here with ${fmtClock(clock)} left.`;

    const phase: Phase = ply <= 20 ? "opening" : pieceMaterial(m.fenBefore) <= 26 ? "endgame" : "middlegame";
    out.push({
      ply, color: m.color, san: m.san, uci: m.uci, fenBefore: m.fenBefore, fenAfter: m.fenAfter,
      grade, winBefore, winAfter, epLoss, accuracy: moveAccuracy(winBefore, winAfter),
      best, note, clock, spent, opening, phase,
    });
  });

  const counts = {} as Record<Color, Record<Grade, number>>;
  const phaseAccuracy: Record<Color, Partial<Record<Phase, number>>> = { white: {}, black: {} };
  for (const c of ["white", "black"] as Color[]) {
    counts[c] = Object.fromEntries(ORDER.map((g) => [g, 0])) as Record<Grade, number>;
    const rs = out.filter((r) => r.color === c);
    for (const r of rs) counts[c][r.grade]++;
    for (const p of ["opening", "middlegame", "endgame"] as Phase[]) {
      const xs = rs.filter((r) => r.phase === p).map((r) => r.accuracy);
      if (xs.length) phaseAccuracy[c][p] = mean(xs);
    }
  }

  return {
    uuid: game.uuid, moves: out, whiteWin,
    accuracy: gameAccuracy(whiteWin, moves[0]?.color ?? "white"),
    counts, phaseAccuracy, opening,
  };
}

/** How many pieces of type `p` (lowercase) `color` has. */
function count(fen: string, color: Color, p: string): number {
  const ch = color === "white" ? p.toUpperCase() : p;
  return [...fen.split(" ")[0]].filter((x) => x === ch).length;
}
