// The worker pool, against a scripted UCI worker. Run: node --test test/engine.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { sf, plyOf } from "./fakes.mjs";
import { analyse, botMove, gradeAll, poolSize, stopGrading } from "../src/lib/engine.ts";
import { parseGame } from "../src/lib/review.ts";

const { fens } = parseGame("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 *");
const nav = (o) => Object.defineProperty(globalThis, "navigator", { configurable: true, value: o });

beforeEach(() => {
  stopGrading();
  Object.assign(sf, { workers: [], delay: () => 1, reply: () => "ok", info: null, broken: false });
  nav({ hardwareConcurrency: 12 });
});

test("pool size: half the threads, 6 at most, 2 on phones and low memory", () => {
  const size = (o, coarse = false) => { nav(o); globalThis.matchMedia = () => ({ matches: coarse }); return poolSize(); };
  try {
    assert.equal(size({ hardwareConcurrency: 12 }), 6);
    assert.equal(size({ hardwareConcurrency: 32 }), 6);
    assert.equal(size({ hardwareConcurrency: 8 }), 4);
    assert.equal(size({ hardwareConcurrency: 1 }), 1);
    assert.equal(size({}), 2);
    assert.equal(size({ hardwareConcurrency: 8 }, true), 2);
    assert.equal(size({ hardwareConcurrency: 8, deviceMemory: 4 }), 2);
  } finally { delete globalThis.matchMedia; }
});

test("gradeAll searches in parallel and keeps the order of the positions", async () => {
  sf.delay = (fen) => 30 - plyOf(fen) * 2; // later positions answer first
  let each = 0;
  const out = await gradeAll(fens, 20, 5, () => each++);
  assert.deepEqual(out.map((p) => Math.abs(p.lines[0].cp)), fens.map(plyOf));
  assert.equal(each, fens.length);
  assert.equal(sf.workers.length, 6);
  assert.ok(sf.workers.every((w) => w.searches.length > 0));
  assert.ok(sf.workers[0].sent.includes("go depth 20 nodes 5"));
});

test("a search cut off mid-depth keeps the last complete depth", async () => {
  const at = (d, i, score, move) => `info depth ${d} multipv ${i} score ${score} nodes 1 pv ${move}`;
  const full = [at(16, 1, "cp 56", "g1f3"), at(16, 2, "cp 53", "d1d2")];
  const read = async (tail) => { sf.info = [...full, ...tail]; const p = await analyse(fens[0], 20, 2); return [p.depth, ...p.lines.map((l) => l.pv[0])]; };
  // Real endings seen with a node cap: a bound on either line, or a second line left over from the depth before.
  assert.deepEqual(await read([at(17, 1, "cp 58", "d1d2"), at(17, 2, "cp 55 upperbound", "g1f3")]), [16, "g1f3", "d1d2"]);
  assert.deepEqual(await read([at(17, 1, "cp 42 upperbound", "g1f3"), at(16, 2, "cp 53", "d1d2")]), [16, "g1f3", "d1d2"]);
  assert.deepEqual(await read([at(17, 1, "cp 58", "d1d2"), at(16, 2, "cp 56", "g1f3")]), [16, "g1f3", "d1d2"]);
  assert.deepEqual(await read([at(17, 1, "cp 58", "d1d2"), at(17, 2, "cp 55", "g1f3")]), [17, "d1d2", "g1f3"]);
  sf.info = [at(20, 1, "cp 5", "e1f1")]; // only one legal move
  assert.equal((await analyse(fens[0], 20, 2)).lines.length, 1);
});

test("bot and interactive searches use their own worker and don't wait for grading", async () => {
  sf.delay = (fen) => (fen === fens[1] ? 1 : 200);
  const order = [];
  const grading = gradeAll(fens.slice(2), 20, 5, () => {}).then(() => order.push("grading"));
  await botMove(fens[1], { elo: 1400, ms: 5 });
  await analyse(fens[1], 14, 1).then(() => order.push("analyse"));
  await grading;
  assert.deepEqual(order, ["analyse", "grading"]);
  const graders = sf.workers.filter((w) => w.sent.some((c) => c.includes(" nodes "))); // the helper may be left from an earlier test
  assert.equal(graders.length, 6);
  for (const w of graders) {
    assert.ok(!w.sent.some((c) => /UCI_LimitStrength|UCI_Elo|Skill Level/.test(c)));
    assert.ok(!w.searches.includes(fens[1]));
  }
});

test("a crash rejects the game, stops the rest, and the next game gets new workers", async () => {
  sf.reply = (fen) => (fen === fens[3] ? "crash" : "ok");
  await assert.rejects(gradeAll(fens, 20, 5, () => {}), /boom/);
  assert.ok(sf.workers.every((w) => w.terminated));
  sf.reply = () => "ok";
  assert.equal((await gradeAll(fens, 20, 5, () => {})).length, fens.length);
});

test("an engine that can't load rejects, for grading and interactive, then recovers", async () => {
  await analyse(fens[0], 1); // make sure a helper exists, then kill it
  sf.reply = () => "crash";
  await assert.rejects(analyse(fens[0], 1), /boom/);
  sf.broken = true;
  await assert.rejects(gradeAll(fens, 20, 5, () => {}), /404/);
  await assert.rejects(analyse(fens[0], 1), /404/);
  sf.broken = false; sf.reply = () => "ok";
  assert.equal((await analyse(fens[0], 1)).depth, 9);
});

test("a silent engine is given up on after 2 minutes", async (t) => {
  await analyse(fens[0], 1); // booted before the clock is mocked
  t.mock.timers.enable({ apis: ["setInterval"] });
  sf.reply = () => "silent";
  let err;
  analyse(fens[1], 1).catch((e) => (err = e));
  await new Promise((r) => setTimeout(r, 20)); // the search has started
  t.mock.timers.tick(105_000);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(err, undefined);
  t.mock.timers.tick(15_000);
  await new Promise((r) => setTimeout(r, 5));
  assert.match(err.message, /stopped answering/);
});
