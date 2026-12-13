import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Chess } from "chess.js";
import { parseGame, winPercent, moveAccuracy, gameAccuracy, reviewGame, fmtEval } from "../src/lib/review.ts";
import { fenKey } from "../src/lib/types.ts";
import { analyseNode, newGameNode, close } from "./sf-node.mjs";

after(close);

// --- helpers for hand-made analyses ---
const cpFor = (w) => -Math.log(100 / w - 1) / 0.00368208; // inverse of winPercent, valid for |cp| <= 1000
const L = (w, pv = []) => ({ cp: cpFor(w), pv });
const E = (...lines) => ({ depth: 12, lines });
const player = { username: "x", rating: 1500, result: "win" };
const game = (pgn, timeControl = "600") =>
  ({ uuid: "t", url: "", pgn, end: 0, timeClass: "rapid", timeControl, rated: false, white: player, black: player });
const review = (pgn, evals, book) => reviewGame(game(pgn), { uuid: "t", engine: "test", evals }, book);
const close2 = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("win % formula", () => {
  close2(winPercent({ cp: 0, pv: [] }), 50);
  close2(winPercent({ cp: 5000, pv: [] }), winPercent({ cp: 1000, pv: [] }));
  close2(winPercent({ cp: -3000, pv: [] }), winPercent({ cp: -1000, pv: [] }));
  const raw = (cp) => 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;
  close2(winPercent({ mate: 3, pv: [] }), 50 + 50 * raw(1800)); // (21-3)*100, not clamped
  close2(winPercent({ mate: -15, pv: [] }), 50 + 50 * raw(-1100)); // |mate| capped at 10
  assert.ok(winPercent({ mate: 20, pv: [] }) > winPercent({ cp: 1000, pv: [] }));
});

test("move and game accuracy", () => {
  assert.equal(moveAccuracy(50, 50), 100);
  assert.equal(moveAccuracy(40, 60), 100);
  close2(moveAccuracy(60, 50), 64.58, 0.01); // 103.1668*e^(-0.43544) - 3.1669 + 1, by hand
  assert.equal(moveAccuracy(100, 0), 0);
  assert.deepEqual(gameAccuracy([50, 50, 50, 50]), { white: 100, black: 100 });
  const a = gameAccuracy([50, 40, 40]); // White drops 10, Black holds
  close2(a.white, 64.58, 0.01);
  assert.equal(a.black, 100);
  close2(gameAccuracy([90, 0, 0]).white, 0.5); // Lichess floors each value at 1 in the harmonic mean
  assert.equal(gameAccuracy([50, 60, 60], "black").black, moveAccuracy(50, 40)); // first move is Black's
});

test("grade boundaries (expected-points loss)", () => {
  const cases = [[1.9, "excellent"], [2.1, "good"], [4.9, "good"], [5.1, "inaccuracy"],
    [9.9, "inaccuracy"], [10.1, "mistake"], [19.9, "mistake"], [20.1, "blunder"]];
  for (const [drop, grade] of cases) {
    const r = review("1. e4", [E(L(50, ["d2d4"])), E(L(50 - drop, ["e7e5"]))]);
    assert.equal(r.moves[0].grade, grade, `drop ${drop}`);
    close2(r.moves[0].epLoss, drop / 100, 1e-6);
  }
  // Black's view: White's win % going up is Black's loss.
  const r = review("1. e4 e5", [E(L(50, ["e2e4"])), E(L(50, ["c7c5"])), E(L(65, ["g1f3"]))]);
  assert.equal(r.moves[1].grade, "mistake");
  assert.equal(r.moves[1].best.san, "c5");
  assert.match(r.moves[1].note, /Best was c5 \(/);
  // Playing the engine's top move is best, whatever the numbers say.
  assert.equal(review("1. e4", [E(L(50, ["e2e4"])), E(L(30, ["e7e5"]))]).moves[0].grade, "best");
});

test("book", () => {
  const c = new Chess(), after = [];
  for (const m of ["e4", "e5", "Nf3"]) { c.move(m); after.push(fenKey(c.fen())); }
  const flat = [E(L(50)), E(L(50)), E(L(50)), E(L(50))];
  const book = new Map([[after[0], { eco: "B00", name: "King's Pawn" }], [after[2], { eco: "C40", name: "King's Knight" }]]);
  const r = review("1. e4 e5 2. Nf3", flat, book);
  assert.deepEqual(r.moves.map((m) => m.grade === "book"), [true, false, false]); // Nf3 is in book but e5 broke the chain
  assert.equal(r.moves[0].opening.eco, "B00");
  assert.equal(r.moves[2].opening.eco, "C40");
  book.set(after[1], { eco: "C20", name: "King's Pawn Game" });
  const r2 = review("1. e4 e5 2. Nf3", flat, book);
  assert.deepEqual(r2.moves.map((m) => m.grade), ["book", "book", "book"]);
  assert.equal(r2.opening.name, "King's Knight");
  assert.equal(r2.counts.white.book, 2);
  assert.equal(r2.counts.black.blunder, 0);
});

test("brilliant", () => {
  const pgn = "1. e4 e5 2. Nf3 d6 3. Ng5 h6 4. Nxf7";
  const evals = (after, pv) => [...Array(6)].map(() => E(L(50))).concat([E(L(55, ["g5f7"])), E(L(after, pv))]);
  const r = review(pgn, evals(56, ["e8f7", "d2d4"]));
  assert.equal(r.moves[6].grade, "brilliant");
  assert.equal(r.moves[6].note, "A sacrifice that works.");
  assert.equal(review(pgn, evals(45, ["e8f7", "d2d4"])).moves[6].grade, "best"); // doesn't leave us ≥ 50%
  assert.equal(review(pgn, evals(56, ["e8f7"])).moves[6].grade, "best"); // pv too short to judge
  // A capture that is simply recaptured is not a sacrifice.
  assert.equal(review("1. e4 d5 2. exd5", [E(L(50)), E(L(50)), E(L(55, ["e4d5"])), E(L(55, ["d8d5", "b1c3"]))]).moves[2].grade, "best");
});

test("great", () => {
  const great = review("1. e4", [E(L(50, ["e2e4"]), L(39, ["d2d4"])), E(L(50, ["e7e5"]))]);
  assert.equal(great.moves[0].grade, "great");
  assert.equal(great.moves[0].note, "The only good move here.");
  assert.equal(review("1. e4", [E(L(50, ["e2e4"]), L(41, ["d2d4"])), E(L(50))]).moves[0].grade, "best");
  assert.equal(review("1. e4", [E(L(95, ["e2e4"]), L(80, ["d2d4"])), E(L(95))]).moves[0].grade, "best"); // already winning
});

test("miss", () => {
  const evals = (blackDrop) => [E(L(50, ["d2d4"])), E(L(50, ["d7d5"])), E(L(50 + blackDrop, ["b1c3"])), E(L(52, ["b8c6"]))];
  const r = review("1. e4 e5 2. Nf3", evals(15));
  assert.deepEqual(r.moves.map((m) => m.grade), ["excellent", "mistake", "miss"]);
  assert.equal(r.moves[2].note, "Your opponent slipped. Nc3 would have punished it.");
  assert.equal(r.counts.white.miss, 1);
  // Opponent's slip was only an inaccuracy: a plain mistake.
  assert.equal(review("1. e4 e5 2. Nf3", evals(8)).moves[2].grade, "inaccuracy");
});

test("terminal positions (null evals)", () => {
  const mate = review("1. f3 e5 2. g4 Qh4#", [E(L(50)), E(L(45)), E(L(45)), E({ mate: -1, pv: ["d8h4"] }), null]);
  assert.equal(mate.whiteWin[4], 0);
  assert.equal(mate.moves[3].grade, "best");
  assert.equal(mate.moves[3].winAfter, 100);
  assert.equal(fmtEval(null, "white"), "#");
  assert.equal(fmtEval({ mate: 1, pv: [] }, "white"), "M1");
  assert.equal(fmtEval({ mate: 1, pv: [] }, "black"), "−M1");
  assert.equal(fmtEval({ cp: -140, pv: [] }, "white"), "−1.4");
  assert.equal(fmtEval({ cp: -140, pv: [] }, "black"), "+1.4");
  // Stalemating instead of mating: a blunder, with no line after it.
  const stale = review('[SetUp "1"]\n[FEN "7k/4Q3/6K1/8/8/8/8/8 w - - 0 1"]\n\n1. Qf7 *', [E({ mate: 1, pv: ["e7e8"] }), null]);
  assert.equal(stale.whiteWin[1], 50);
  assert.equal(stale.moves[0].grade, "blunder");
  assert.equal(stale.moves[0].note, "Missed mate in 1. Best was Qe8# (M1).");
});

test("clocks and time spent", () => {
  const pgn = "1. e4 {[%clk 0:03:00.6]} 1... e5 {[%clk 0:02:58]} 2. Nf3 {[%clk 0:02:50]} 2... Nc6 {[%clk 0:02:40]}";
  const p = parseGame(pgn);
  assert.deepEqual(p.moves.map((m) => m.clock), [180.6, 178, 170, 160]);
  const r = reviewGame(game(pgn, "180+2"), { uuid: "t", engine: "x", evals: [E(L(50)), E(L(50)), E(L(68, ["d2d4"])), E(L(50)), E(L(50))] });
  assert.deepEqual(r.moves.map((m) => Math.round(m.spent * 10) / 10), [1.4, 4, 12.6, 20]);
  assert.match(r.moves[2].note, /You spent 13s here with 2:50 left\.$/);
  const daily = reviewGame({ ...game(pgn), timeControl: "1/86400" }, { uuid: "t", engine: "x", evals: [E(L(50)), E(L(50)), E(L(50)), E(L(50)), E(L(50))] });
  assert.equal(daily.moves[0].clock, undefined);
});

// --- real engine ---
async function analyseGame(pgn, depth = 12) {
  await newGameNode();
  const evals = [];
  for (const fen of parseGame(pgn).fens) {
    const c = new Chess(fen);
    evals.push(c.isCheckmate() || c.isStalemate() ? null : await analyseNode(fen, depth, 2));
  }
  return evals;
}

test("real engine: Legal's mate", async () => {
  const pgn = "1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5#";
  const evals = await analyseGame(pgn);
  assert.equal(evals.at(-1), null);
  const r = review(pgn, evals);
  const bxd1 = r.moves[9];
  assert.equal(bxd1.san, "Bxd1");
  assert.equal(bxd1.grade, "blunder");
  assert.match(bxd1.note, /mate/);
  assert.equal(r.whiteWin.at(-1), 100);
});

test("real engine: chess.com fixture accuracy", async (t) => {
  const g = JSON.parse(readFileSync(new URL("./fixture-chesscom.json", import.meta.url), "utf8"));
  const side = (p) => ({ username: p.username, rating: p.rating, result: p.result });
  const gm = { uuid: g.uuid, url: g.url, pgn: g.pgn, end: g.end_time, timeClass: g.time_class, timeControl: g.time_control,
    rated: g.rated, white: side(g.white), black: side(g.black) };
  const evals = await analyseGame(gm.pgn);
  const r = reviewGame(gm, { uuid: gm.uuid, engine: "test", evals });
  const fmt = (c) => Object.entries(r.counts[c]).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(", ");
  t.diagnostic(`ours white ${r.accuracy.white.toFixed(2)} black ${r.accuracy.black.toFixed(2)} | chess.com white 83.83 black 76.83`);
  t.diagnostic(`white: ${fmt("white")}`);
  t.diagnostic(`black: ${fmt("black")}`);
  for (const m of r.moves.filter((m) => m.note)) t.diagnostic(`${m.ply} ${m.san} ${m.grade}: ${m.note}`);
  assert.ok(Math.abs(r.accuracy.white - 83.83) <= 15);
  assert.ok(Math.abs(r.accuracy.black - 76.83) <= 15);
  // obvious captures (25...Rxa4 recapture, 28.exf6 pawn takes knight) are only moves, but never "great"
  for (const san of ["Rxa4", "exf6"]) assert.notEqual(r.moves.find((m) => m.san === san).grade, "great", san);
});
