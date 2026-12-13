// The coach: patterns across a player's reviewed games, and their mistakes turned into puzzles. Pure: no DOM, no storage.
import type { Game, GameReview, Color, TimeClass, Phase, PracticeItem, MoveReview } from "./types.ts";
import { colorOf, resultFor } from "./chesscom.ts";

export interface WDL { won: number; drawn: number; lost: number; acc?: number }
export interface Suggestion {
  id: string;
  title: string;
  tip: string;
  practice: string[];
  lesson?: { label: string; url: string };
  weight: number;
}
export interface Insights {
  games: number;
  first?: number; last?: number;
  trend: { t: number; acc: number }[];
  recent?: number; previous?: number;
  byTimeClass: Record<TimeClass, WDL>;
  byColor: Record<Color, WDL>;
  byOpening: (WDL & { eco: string; name: string; color: Color; games: number })[];
  mistakesByPhase: Record<Phase, number>;
  clock?: { lowAcc: number; normalAcc: number; lowMoves: number };
  suggestions: Suggestion[];
}

const PHASES: Phase[] = ["opening", "middlegame", "endgame"];
const CLASSES: TimeClass[] = ["bullet", "blitz", "rapid", "daily"]; // fastest first
const COLORS: Color[] = ["white", "black"];
const BAD = new Set(["mistake", "miss", "blunder"]);

// Checked in a browser on 2026-12-13 (curl gets a Cloudflare challenge from this machine): each answered 200 with no redirect.
// Note lichess quietly redirects an unknown /training/<theme> to /training, so add new themes only after the same check.
const lesson = (label: string, path: string) => ({ label, url: "https://lichess.org/" + path });
const PHASE_LESSON: Record<Phase, { label: string; url: string }> = {
  opening: lesson("Opening puzzles on Lichess", "training/opening"),
  middlegame: lesson("Middlegame puzzles on Lichess", "training/middlegame"),
  endgame: lesson("Endgame puzzles on Lichess", "training/endgame"),
};
const PHASE_TIP: Record<Phase, string> = {
  opening: "Learn the first 6–8 moves of your main openings, and why they are played.",
  middlegame: "Before every move, ask: what does my opponent's last move attack?",
  endgame: "Bring your king into the fight early, and practise the basic endgames.",
};

interface Row { game: Game; review: GameReview; color: Color; result: "win" | "loss" | "draw"; acc: number }
interface Bad { row: Row; move: MoveReview; low?: boolean }

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : undefined);
const pct = (x: number) => Math.round(x * 100);
const score = (w: WDL) => (w.won + w.drawn / 2) / (w.won + w.drawn + w.lost);
const itemId = (b: Bad) => `${b.row.game.uuid}:${b.move.ply}`;

/** The user's reviewed games, oldest first. */
function rowsOf(user: string, games: Game[], reviews: GameReview[]): Row[] {
  const byId = new Map(reviews.map((r) => [r.uuid, r]));
  const rows: Row[] = [];
  for (const game of games) {
    const review = byId.get(game.uuid), color = colorOf(game, user);
    if (review && color) rows.push({ game, review, color, result: resultFor(game, user), acc: review.accuracy[color] });
  }
  return rows.sort((a, b) => a.game.end - b.game.end);
}

/** Low clock = under 10% of the base time or under 15 s. Undefined when there's no clock to judge (daily, no %clk). */
function isLow(game: Game, clock?: number): boolean | undefined {
  const base = Number(game.timeControl.split("+")[0]);
  if (game.timeClass === "daily" || clock === undefined || !(base > 0)) return undefined;
  return clock < 15 || clock < base * 0.1;
}

function wdl(rows: Row[]): WDL {
  const w: WDL = { won: 0, drawn: 0, lost: 0, acc: mean(rows.map((r) => r.acc)) };
  for (const r of rows) r.result === "win" ? w.won++ : r.result === "draw" ? w.drawn++ : w.lost++;
  return w;
}

const mine = (row: Row) => row.review.moves.filter((m) => m.color === row.color);

/** The user's mistake, miss and blunder moves, oldest game first. */
const badMoves = (rows: Row[]): Bad[] =>
  rows.flatMap((row) => mine(row).filter((m) => BAD.has(m.grade)).map((move) => ({ row, move, low: isLow(row.game, move.clock) })));

const toItem = (b: Bad): PracticeItem => ({
  id: itemId(b), uuid: b.row.game.uuid, ply: b.move.ply, fen: b.move.fenBefore, bestUci: b.move.best!.uci,
  grade: b.move.grade, phase: b.move.phase, solved: false, tries: 0, last: 0,
});

export function practiceItems(user: string, games: Game[], reviews: GameReview[]): PracticeItem[] {
  return badMoves(rowsOf(user, games, reviews).reverse()).filter((b) => b.move.best).map(toItem);
}

const ids = (bads: Bad[]) => bads.filter((b) => b.move.best).map(itemId);

export function buildInsights(user: string, games: Game[], reviews: GameReview[]): Insights {
  const rows = rowsOf(user, games, reviews);
  const bads = badMoves(rows);
  const accs = rows.map((r) => r.acc);

  const byTimeClass = Object.fromEntries(CLASSES.map((c) => [c, wdl(rows.filter((r) => r.game.timeClass === c))])) as Record<TimeClass, WDL>;
  const byColor = Object.fromEntries(COLORS.map((c) => [c, wdl(rows.filter((r) => r.color === c))])) as Record<Color, WDL>;

  // Openings grouped by family ("Sicilian Defense: Najdorf" -> "Sicilian Defense") and the user's colour.
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.review.opening) continue;
    const key = r.review.opening.name.split(":")[0].trim() + "|" + r.color;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const byOpening = [...groups].filter(([, rs]) => rs.length >= 3).map(([key, rs]) => {
    const ecos = new Map<string, number>();
    for (const r of rs) ecos.set(r.review.opening!.eco, (ecos.get(r.review.opening!.eco) ?? 0) + 1);
    const eco = [...ecos].sort((a, b) => b[1] - a[1])[0][0]; // a family spans several codes: show the most common
    const [name, color] = key.split("|") as [string, Color];
    return { ...wdl(rs), eco, name, color, games: rs.length, rows: rs };
  }).sort((a, b) => b.games - a.games).slice(0, 8);

  const mistakesByPhase = Object.fromEntries(PHASES.map((p) => [p, bads.filter((b) => b.move.phase === p).length])) as Record<Phase, number>;

  const timed = rows.flatMap((row) => mine(row).map((m) => ({ low: isLow(row.game, m.clock), acc: m.accuracy })));
  const low = timed.filter((x) => x.low === true).map((x) => x.acc), normal = timed.filter((x) => x.low === false).map((x) => x.acc);
  const clock = low.length >= 10 && normal.length ? { lowAcc: mean(low)!, normalAcc: mean(normal)!, lowMoves: low.length } : undefined;

  // ---- suggestions: weight = strength / the bar it had to clear, so every candidate is on one scale (fires at ≥ 1) ----
  const cands: (Suggestion | undefined)[] = [];

  // 1. One phase holds more of your mistakes than its share of your moves.
  const total = bads.length, myMoves = rows.flatMap(mine);
  if (total >= 5) {
    const [phase, excess, share, moveShare] = PHASES.map((p) => {
      const share = mistakesByPhase[p] / total, moveShare = myMoves.filter((m) => m.phase === p).length / myMoves.length;
      return [p, share - moveShare, share, moveShare] as const;
    }).sort((a, b) => b[1] - a[1])[0];
    if (mistakesByPhase[phase] >= 5 && excess >= 0.15) cands.push({
      id: `phase-${phase}`,
      title: `${pct(share)}% of your mistakes happen in the ${phase}, though only ${pct(moveShare)}% of your moves do`,
      tip: PHASE_TIP[phase], practice: ids(bads.filter((b) => b.move.phase === phase)),
      lesson: PHASE_LESSON[phase], weight: excess / 0.15,
    });
  }

  // 2. Accuracy falls with a low clock.
  if (clock && clock.normalAcc - clock.lowAcc >= 10) cands.push({
    id: "low-clock",
    title: `Your accuracy drops from ${Math.round(clock.normalAcc)}% to ${Math.round(clock.lowAcc)}% when your clock runs low`,
    tip: "Move a little faster in the opening so you have time later. Premove only obvious recaptures.",
    practice: ids(bads.filter((b) => b.low)), lesson: lesson("Puzzle Storm on Lichess (fast puzzles)", "storm"),
    weight: (clock.normalAcc - clock.lowAcc) / 10,
  });

  // 3. An opening you score clearly worse with than overall.
  const overall = rows.length ? score(wdl(rows)) : 0;
  const weak = byOpening.filter((o) => o.games >= 5).map((o) => ({ o, gap: overall - score(o) })).sort((a, b) => b.gap - a.gap)[0];
  if (weak && weak.gap >= 0.2) {
    const { o } = weak, inGames = new Set(o.rows.map((r) => r.game.uuid));
    cands.push({
      id: `opening-${o.eco}-${o.color}`,
      title: `You score ${pct(score(o))}% with the ${o.name} as ${o.color === "white" ? "White" : "Black"}, against ${pct(overall)}% overall`,
      tip: "Replay these games and learn the main line of this opening, move by move.",
      practice: ids(bads.filter((b) => inGames.has(b.row.game.uuid) && b.move.phase === "opening")),
      lesson: lesson("Openings on Lichess", "opening"), weight: weak.gap / 0.2,
    });
  }

  // 4. Blunders that simply leave a piece to be taken (review.ts writes "Gives away a knight…"; pawns don't count).
  const blunders = bads.filter((b) => b.move.grade === "blunder");
  const hangs = blunders.filter((b) => /^Gives away (?!a pawn)/.test(b.move.note ?? ""));
  if (hangs.length >= 5 && hangs.length / blunders.length >= 0.5) cands.push({
    id: "hangs-pieces",
    title: `${pct(hangs.length / blunders.length)}% of your blunders give away a piece`,
    tip: "Before you let go of a piece, check: can it be taken for free where it lands?",
    practice: ids(hangs), lesson: lesson("Hanging piece puzzles on Lichess", "training/hangingPiece"),
    weight: hangs.length / blunders.length / 0.5,
  });

  // 5. Chances missed: of the times your opponent made a mistake or blunder, how often you didn't punish it.
  let chances = 0;
  for (const row of rows) row.review.moves.forEach((m, i) => {
    const prev = row.review.moves[i - 1];
    if (m.color === row.color && prev && prev.color !== row.color && (prev.grade === "mistake" || prev.grade === "blunder")) chances++;
  });
  const misses = bads.filter((b) => b.move.grade === "miss");
  if (misses.length >= 5 && misses.length / chances >= 0.3) cands.push({
    id: "missed-chances",
    title: `You let ${pct(misses.length / chances)}% of your opponent's mistakes go unpunished`,
    tip: "When your opponent makes a mistake, slow down and look for checks, captures and threats.",
    practice: ids(misses), lesson: lesson("Punish-the-blunder puzzles on Lichess", "training/crushing"),
    weight: misses.length / chances / 0.3,
  });

  // 6. One time control is much less accurate than the others, and there's a slower one to learn in.
  // Daily is left out: days per move make its accuracy incomparable, so it would always "win".
  const played = CLASSES.filter((c) => c !== "daily" && rows.filter((r) => r.game.timeClass === c).length >= 5);
  if (played.length >= 2) {
    const [cls, gap] = played.map((c) => [c, mean(rows.filter((r) => played.includes(r.game.timeClass) && r.game.timeClass !== c).map((r) => r.acc))! - byTimeClass[c].acc!] as const)
      .sort((a, b) => b[1] - a[1])[0];
    const slower = played.filter((c) => CLASSES.indexOf(c) > CLASSES.indexOf(cls)).at(-1);
    if (slower && gap >= 10) cands.push({
      id: `time-${cls}`,
      title: `Your ${cls} accuracy is ${Math.round(byTimeClass[cls].acc!)}%, ${Math.round(gap)} points below your other games`,
      tip: `Play more ${slower} games: the extra time lets you build patterns you'll then spot fast in ${cls}.`,
      practice: ids(bads.filter((b) => b.row.game.timeClass === cls)), weight: gap / 10,
    });
  }

  const recentAccs = accs.slice(-30), previousAccs = accs.slice(-60, -30);
  return {
    games: rows.length, first: rows[0]?.game.end, last: rows.at(-1)?.game.end,
    trend: rows.map((r) => ({ t: r.game.end, acc: r.acc })),
    recent: mean(recentAccs), previous: mean(previousAccs),
    byTimeClass, byColor,
    byOpening: byOpening.map(({ rows: _, ...o }) => o),
    mistakesByPhase, clock,
    suggestions: cands.filter((s): s is Suggestion => !!s).sort((a, b) => b.weight - a.weight).slice(0, 3),
  };
}
