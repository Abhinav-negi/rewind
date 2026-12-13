// Coach logic on hand-made games. Run: node --test test/insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { practiceItems, buildInsights } from "../src/lib/insights.ts";

const USER = "me";
const BAD = ["mistake", "miss", "blunder"];
const CODE = { win: "win", draw: "agreed", loss: "resigned" };
const TC = { bullet: "60", blitz: "180", rapid: "600", daily: "1/86400" };

// One game + its review, with only the fields insights.ts reads. `mine` = the user's moves in order;
// `before[i]` = grade of the opponent's move just before mine[i]. Players named "Me"/"opp" (user match ignores case).
function make({ uuid, color = "white", result = "win", timeClass = "blitz", timeControl = TC[timeClass], end = 0, acc = 80, opening, mine = [], before = [], players }) {
  const me = { username: "Me", rating: 1500, result: CODE[result] };
  const opp = { username: "opp", rating: 1500, result: result === "win" ? "resigned" : result === "draw" ? "agreed" : "win" };
  const seq = [];
  mine.forEach((m, i) => {
    if (color === "black" || i > 0) seq.push({ color: color === "white" ? "black" : "white", grade: before[i] ?? "good" });
    seq.push({ color, ...m });
  });
  const moves = seq.map((m, i) => ({
    ply: i + 1, san: "x", uci: "a1a2", fenBefore: `${uuid}-${i + 1}`, fenAfter: "", winBefore: 50, winAfter: 50, epLoss: 0,
    accuracy: 90, phase: "middlegame", best: BAD.includes(m.grade) ? { san: "y", uci: `b${i + 1}` } : undefined,
    ...m, grade: m.grade ?? "good",
  }));
  const [white, black] = players ?? (color === "white" ? [me, opp] : [opp, me]);
  return {
    game: { uuid, url: "", pgn: "", end, timeClass, timeControl, rated: true, white, black },
    review: { uuid, moves, whiteWin: [], accuracy: { white: color === "white" ? acc : 50, black: color === "black" ? acc : 50 }, counts: {}, phaseAccuracy: {}, opening },
  };
}
const split = (specs) => { const ms = specs.map(make); return [ms.map((m) => m.game), ms.map((m) => m.review)]; };
const insights = (specs) => buildInsights(USER, ...split(specs));
const items = (specs) => practiceItems(USER, ...split(specs));
const mv = (phase, grade, clock = 100) => ({ phase, grade, clock });
const ids = (ins) => ins.suggestions.map((s) => s.id);

// 12 games where nothing stands out: mistakes spread like moves over the phases, every opening and colour scores 50%,
// blitz and rapid equally accurate, the last (low-clock) move as accurate as the rest, no misses, no blunders.
function baseline() {
  return Array.from({ length: 12 }, (_, i) => ({
    uuid: "g" + i, end: 1000 + i, color: i < 6 ? "white" : "black", timeClass: i % 2 ? "rapid" : "blitz",
    result: ["win", "loss", "win", "loss", "draw", "draw"][i % 6],
    opening: i < 6
      ? (i < 4 ? { eco: "C53", name: "Italian Game: Giuoco Piano" } : { eco: "C55", name: "Italian Game: Two Knights Defense" })
      : { eco: "B90", name: "Sicilian Defense: Najdorf Variation" },
    mine: [
      mv("opening"), mv("opening"), mv("opening", "mistake"),
      mv("middlegame"), mv("middlegame"), mv("middlegame", "mistake"),
      mv("endgame"), mv("endgame"), mv("endgame", "mistake", 5),
    ],
  }));
}

test("practiceItems: only the user's mistake/miss/blunder moves with a best move, newest game first", () => {
  const specs = [
    { uuid: "old", end: 100, color: "white", before: [, "blunder", "mistake"],
      mine: [mv("opening", "good"), mv("opening", "mistake"), mv("middlegame", "inaccuracy"), mv("middlegame", "blunder"), mv("endgame", "miss")] },
    { uuid: "new", end: 200, color: "black", mine: [mv("opening", "blunder"), { phase: "endgame", grade: "mistake", best: undefined }] },
    { uuid: "others", end: 300, mine: [mv("opening", "blunder")], players: [{ username: "a", result: "win" }, { username: "b", result: "resigned" }] },
  ];
  const [games, reviews] = split(specs);
  reviews.push({ ...reviews[0], uuid: "no-game" }); // a review with no game is ignored
  games.push({ ...games[1], uuid: "no-review" }); // and a game with no review
  const got = practiceItems(USER, games, reviews);
  assert.deepEqual(got.map((x) => x.id), ["new:2", "old:3", "old:7", "old:9"]);
  assert.deepEqual(got[1], { id: "old:3", uuid: "old", ply: 3, fen: "old-3", bestUci: "b3", grade: "mistake", phase: "opening", solved: false, tries: 0, last: 0 });
  assert.deepEqual(got.map((x) => x.grade), ["blunder", "mistake", "blunder", "miss"]);
});

test("baseline: counts by time class, colour and phase; openings grouped; no suggestions", () => {
  const ins = insights(baseline());
  assert.equal(ins.games, 12);
  assert.deepEqual(ins.byTimeClass.blitz, { won: 4, drawn: 2, lost: 0, acc: 80 });
  assert.deepEqual(ins.byTimeClass.rapid, { won: 0, drawn: 2, lost: 4, acc: 80 });
  assert.deepEqual(ins.byTimeClass.bullet, { won: 0, drawn: 0, lost: 0, acc: undefined });
  assert.deepEqual(ins.byColor.white, { won: 2, drawn: 2, lost: 2, acc: 80 });
  assert.deepEqual(ins.byColor.black, { won: 2, drawn: 2, lost: 2, acc: 80 });
  assert.deepEqual(ins.mistakesByPhase, { opening: 12, middlegame: 12, endgame: 12 });
  assert.deepEqual(ins.byOpening, [
    { won: 2, drawn: 2, lost: 2, acc: 80, eco: "C53", name: "Italian Game", color: "white", games: 6 },
    { won: 2, drawn: 2, lost: 2, acc: 80, eco: "B90", name: "Sicilian Defense", color: "black", games: 6 },
  ]);
  assert.deepEqual(ins.clock, { lowAcc: 90, normalAcc: 90, lowMoves: 12 });
  assert.deepEqual(ins.suggestions, []);
});

test("byOpening: split by colour, at least 3 games, most played first, at most 8", () => {
  const specs = [];
  let n = 0;
  for (let k = 0; k < 10; k++) for (let j = 0; j < k + 2; j++) // family Fk has k+2 games
    specs.push({ uuid: "o" + n++, opening: { eco: "A0" + k, name: `F${k}: line ${j}` } });
  for (let j = 0; j < 3; j++) specs.push({ uuid: "o" + n++, color: "black", opening: { eco: "A09", name: "F9" } });
  specs.push({ uuid: "o" + n++ }); // no opening: ignored
  const got = insights(specs).byOpening;
  assert.equal(got.length, 8);
  assert.deepEqual(got.map((o) => `${o.name}/${o.color}/${o.games}`),
    ["F9/white/11", "F8/white/10", "F7/white/9", "F6/white/8", "F5/white/7", "F4/white/6", "F3/white/5", "F2/white/4"]);
  const black = insights(specs.filter((s) => s.color === "black")).byOpening;
  assert.deepEqual(black.map((o) => `${o.name}/${o.color}/${o.games}`), ["F9/black/3"]);
});

test("clock rule: low = under 10% of base or under 15 s, daily skipped, needs 10 low moves", () => {
  const low = (clock, n) => Array.from({ length: n }, () => ({ phase: "middlegame", clock, accuracy: 40 }));
  const ok = (clock, n) => Array.from({ length: n }, () => ({ phase: "middlegame", clock, accuracy: 90 }));
  const specs = [
    { uuid: "r", timeClass: "rapid", mine: [...low(59, 4), ...ok(61, 2)] },               // 10% of 600 = 60
    { uuid: "b", timeClass: "bullet", mine: [...low(14, 3), ...ok(16, 2)] },              // 15 s beats 10% of 60
    { uuid: "z", timeClass: "blitz", timeControl: "180+2", mine: [...low(17, 3), ...ok(19, 2)] }, // base 180 -> 18
    { uuid: "d", timeClass: "daily", mine: low(1, 5) },                                   // daily: ignored
    { uuid: "n", mine: [{ phase: "middlegame", accuracy: 0 }] },                          // no clock: ignored
  ];
  assert.deepEqual(insights(specs).clock, { lowAcc: 40, normalAcc: 90, lowMoves: 10 });
  specs[0].mine = specs[0].mine.slice(1); // 9 low moves
  assert.equal(insights(specs).clock, undefined);
});

test("trend is oldest first; recent = last 30 games vs the 30 before", () => {
  const specs = Array.from({ length: 70 }, (_, i) => ({ uuid: "t" + i, end: 5000 + i, acc: i < 10 ? 10 : i < 40 ? 60 : 80 }));
  const ins = insights([...specs].reverse());
  assert.deepEqual(ins.trend.map((x) => x.t), specs.map((s) => s.end));
  assert.equal(ins.trend[0].acc, 10);
  assert.equal(ins.first, 5000);
  assert.equal(ins.last, 5069);
  assert.equal(ins.recent, 80);
  assert.equal(ins.previous, 60);
  assert.equal(insights(specs.slice(0, 20)).previous, undefined);
});

test("suggestion: mistake phase", () => {
  const specs = baseline();
  for (const s of specs) s.mine.splice(6, 2, mv("endgame", "mistake"), mv("endgame", "mistake"));
  const ins = insights(specs);
  assert.deepEqual(ids(ins), ["phase-endgame"]);
  const s = ins.suggestions[0];
  assert.match(s.title, /^60% of your mistakes happen in the endgame, though only 33% of your moves do$/);
  assert.equal(s.practice.length, 36);
  assert.equal(s.lesson.url, "https://lichess.org/training/endgame");
});

test("suggestion: low clock", () => {
  const specs = baseline();
  for (const s of specs) s.mine[8].accuracy = 50;
  const ins = insights(specs);
  assert.deepEqual(ids(ins), ["low-clock"]);
  assert.deepEqual(ins.suggestions[0].practice.sort(), specs.map((s) => `${s.uuid}:${s.color === "white" ? 17 : 18}`).sort());
});

test("suggestion: weak opening", () => {
  const specs = baseline();
  for (const s of specs) if (s.color === "white") s.result = "loss";
  const ins = insights(specs);
  assert.deepEqual(ids(ins), ["opening-C53-white"]);
  assert.match(ins.suggestions[0].title, /You score 0% with the Italian Game as White, against 25% overall/);
  assert.equal(ins.suggestions[0].practice.length, 6); // the opening mistake of each white game
});

test("suggestion: hanging pieces (pawns don't count)", () => {
  const plant = (notes) => {
    const specs = baseline();
    specs.forEach((s, i) => { s.mine[5] = { ...mv("middlegame", "blunder"), note: notes[i % notes.length] }; });
    return insights(specs);
  };
  const ins = plant(["Gives away a knight. Best was y (+1.0)."]);
  assert.deepEqual(ids(ins), ["hangs-pieces"]);
  assert.equal(ins.suggestions[0].practice.length, 12);
  // 5 of 12 blunders hang a piece: not a pattern. Counting the 4 pawn ones would make it 9 of 12.
  const mixed = [...Array(5).fill("Gives away a rook."), ...Array(4).fill("Gives away a pawn."), ...Array(3).fill("This allows mate in 2.")];
  assert.deepEqual(ids(plant(mixed)), []);
});

test("suggestion: missed chances", () => {
  const specs = baseline();
  for (const s of specs) { s.mine[5] = mv("middlegame", "miss"); s.before = []; s.before[5] = "blunder"; }
  const ins = insights(specs);
  assert.deepEqual(ids(ins), ["missed-chances"]);
  assert.equal(ins.suggestions[0].practice.length, 12);
  // Same 12 misses, but the opponent blundered before every move: mostly punished, so no pattern.
  for (const s of specs) s.before = Array(9).fill("blunder");
  assert.deepEqual(ids(insights(specs)), []);
});

test("suggestion: time control, only when a slower control exists to learn in", () => {
  const specs = baseline();
  for (const s of specs) if (s.timeClass === "blitz") s.acc = 60;
  const ins = insights(specs);
  assert.deepEqual(ids(ins), ["time-blitz"]);
  assert.match(ins.suggestions[0].tip, /Play more rapid games/);
  for (const s of specs) s.acc = s.timeClass === "rapid" ? 60 : 80; // the slowest is the weak one: no tip fits
  assert.deepEqual(ids(insights(specs)), []);
  // Daily never counts: very accurate daily games don't make rapid look weak.
  for (const s of specs) { s.acc = 80; if (s.timeClass === "blitz") s.timeClass = "daily", s.acc = 99; }
  assert.deepEqual(ids(insights(specs)), []);
});

test("at most 3 suggestions, strongest first", () => {
  const specs = baseline();
  for (const s of specs) {
    s.mine.splice(6, 2, mv("endgame", "mistake"), mv("endgame", "mistake")); // phase
    s.mine[8].accuracy = 50;                                                   // low clock
    s.mine[5] = mv("middlegame", "miss"); s.before = []; s.before[5] = "blunder"; // missed chances
    s.mine[2] = { ...mv("opening", "blunder"), note: "Gives away a bishop." }; // hanging pieces
    if (s.timeClass === "blitz") s.acc = 60;                                   // time control
  }
  const ins = insights(specs);
  assert.equal(ins.suggestions.length, 3);
  assert.deepEqual(ids(ins).slice(0, 2), ["low-clock", "missed-chances"]);
  const w = ins.suggestions.map((s) => s.weight);
  assert.deepEqual(w, [...w].sort((a, b) => b - a));
});
