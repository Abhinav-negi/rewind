// App helpers: labels parsed from untrusted chess.com data, and the Retry accept rule. Run: node --test test/app-ui.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { esc, tcLabel, ago, openingFromPgn, resultText } from "../src/scripts/ui.ts";
import { judge } from "../src/scripts/judge.ts";

test("esc neutralises markup", () => {
  assert.equal(esc(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  assert.equal(esc(undefined), "");
});

test("tcLabel", () => {
  assert.equal(tcLabel("180"), "3 min");
  assert.equal(tcLabel("180+2"), "3+2");
  assert.equal(tcLabel("30"), "30 sec");
  assert.equal(tcLabel("1/86400"), "1 day");
  assert.equal(tcLabel("1/259200"), "3 days");
  assert.equal(tcLabel("<b>"), "");
});

test("ago", () => {
  const now = new Date(2026, 11, 13, 18, 0).getTime();
  const at = (d, h) => new Date(2026, 11, d, h).getTime() / 1000;
  assert.equal(ago(now / 1000 - 300, now), "5m ago");
  assert.equal(ago(at(13, 9), now), "9h ago");
  assert.equal(ago(at(12, 23), now), "Yesterday");
  assert.equal(ago(at(11, 12), now), "Dec 11");
  assert.equal(ago(new Date(2025, 0, 5).getTime() / 1000, now), "Jan 5, 2025");
});

test("openingFromPgn reads the ECOUrl slug up to the moves", () => {
  const pgn = (u) => `[Event "Live Chess"]\n[ECOUrl "${u}"]\n\n1. e4 e5`;
  assert.equal(openingFromPgn(pgn("https://www.chess.com/openings/Italian-Game-Two-Knights-Defense-4.d3")), "Italian Game Two Knights Defense");
  assert.equal(openingFromPgn(pgn("https://www.chess.com/openings/Sicilian-Defense-Alapin-Variation-2...Nf6-3.e5")), "Sicilian Defense Alapin Variation");
  assert.equal(openingFromPgn(pgn("https://www.chess.com/openings/Modern-Defense-with-1-e4")), "Modern Defense");
  assert.equal(openingFromPgn(pgn("https://www.chess.com/openings/Queens-Gambit-Declined")), "Queen's Gambit Declined");
  assert.equal(openingFromPgn("1. e4 e5"), undefined);
});

test("resultText maps codes through fixed tables", () => {
  const g = (w, b) => ({ white: { username: "me", rating: 1, result: w }, black: { username: "you", rating: 1, result: b } });
  assert.equal(resultText(g("win", "resigned"), "white", "win"), "Won by resignation");
  assert.equal(resultText(g("timeout", "win"), "white", "loss"), "Lost on time");
  assert.equal(resultText(g("repetition", "repetition"), "black", "draw"), "Draw by repetition");
  assert.equal(resultText(g("win", "<script>"), "white", "win"), "Won");
});

test("judge: best, 2nd line within 0.02, engine fallback, mate", async () => {
  const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const t = { fen, best: { cp: 30, pv: ["e2e4"] }, second: { cp: 25, pv: ["d2d4"] } };
  const never = async () => { throw new Error("should not search"); };
  assert.equal(await judge(t, "e2e4", never), true);
  assert.equal(await judge(t, "d2d4", never), true);
  assert.equal(await judge({ ...t, second: { cp: -200, pv: ["d2d4"] } }, "d2d4", never), false);
  assert.equal(await judge(t, "g1f3", async () => ({ cp: 20, pv: [] })), true);
  assert.equal(await judge(t, "f2f3", async () => ({ cp: -150, pv: [] })), false);
  // Black to move: scores are White's view, so a higher White score is worse for Black.
  const bf = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  assert.equal(await judge({ fen: bf, best: { cp: 30, pv: ["e7e5"] } }, "g8f6", async () => ({ cp: 40, pv: [] })), true);
  assert.equal(await judge({ fen: bf, best: { cp: 30, pv: ["e7e5"] } }, "f7f6", async () => ({ cp: 250, pv: [] })), false);
  // A mating move needs no search.
  const mate = "rnbqkbnr/ppppp2p/5p2/6p1/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 0 3";
  assert.equal(await judge({ fen: mate, best: { mate: 2, pv: ["a2a3"] } }, "d1h5", never), true);
});
