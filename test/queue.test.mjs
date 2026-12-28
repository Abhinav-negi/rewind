// The analysis queue and data.ts on top of the real engine.ts, with a scripted worker and storage. Run: node --test test/queue.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { sf, db, game, plyOf, until } from "./fakes.mjs";
import { batchStatus, enqueue, prioritize, status, stopBatch, subscribe } from "../src/lib/queue.ts";
import { DEPTH, ENGINE_ID, NODES } from "../src/lib/types.ts";
import { allReviews, refresh, reviewLast, reviewOf, state } from "../src/scripts/data.ts";

const OLD = "sf19-lite-d16-mpv2";
const old = (uuid) => ({ uuid, engine: OLD, evals: Array.from({ length: 6 }, () => ({ depth: 16, lines: [{ cp: 0, pv: ["a2a3"] }] })) });
const done = (uuid) => db.analyses.get(uuid)?.engine === ENGINE_ID;
const idle = () => until(() => batchStatus() === null, "the batch to end");
let events = [];
subscribe((e) => events.push({ ...e, batch: batchStatus() }));
const ends = () => events.filter((e) => e.finished).map((e) => e.uuid);

globalThis.fetch = async () => { throw new Error("offline"); };
beforeEach(() => {
  stopBatch();
  events = [];
  for (const m of Object.values(db)) m.clear();
  Object.assign(sf, { workers: [], delay: () => 1, reply: () => "ok" });
  Object.assign(state, { user: "me", games: [] });
});

test("a batch counts games, newest first, and reports its end", async () => {
  const gs = [game("a1"), game("a2"), game("a3")];
  assert.equal(batchStatus(), null);
  await enqueue([gs[2], gs[0], gs[1]]);
  assert.deepEqual(batchStatus(), { done: 0, total: 3, etaMs: undefined });
  await idle();
  assert.deepEqual(ends(), ["a1", "a2", "a3"]);
  const at = events.filter((e) => e.finished).map((e) => e.batch);
  assert.deepEqual(at.map((b) => b && [b.done, b.total]), [[1, 3], [2, 3], null]);
  assert.ok(at[1].etaMs > 0); // 12 positions seen by now
  assert.ok(gs.every((g) => done(g.uuid) && status(g.uuid).state === "done"));
  assert.equal(db.analyses.get("a1").evals.length, 6);
  assert.ok(sf.workers[0].sent.includes(`go depth ${DEPTH} nodes ${NODES}`));
  await until(() => sf.workers.every((w) => w.terminated), "idle workers to be freed");
});

test("opening a game jumps ahead; the interrupted one goes next and still counts", async () => {
  sf.delay = (fen) => 1 + plyOf(fen) * 10; // spread out, so there is a "midway"
  const gs = [game("b1"), game("b2"), game("b3")], opened = game("bx");
  await enqueue(gs);
  await until(() => status("b1").state === "running" && events.length);
  prioritize(opened);
  assert.equal(status("b1").state, "queued");
  assert.equal(batchStatus().total, 3);
  prioritize(gs[2]); // a batch game can be opened too
  await idle();
  assert.deepEqual(ends(), ["b3", "bx", "b1", "b2"]);
});

test("stopBatch drops waiting and running games, keeps finished ones and an opened game", async () => {
  const gs = [game("c1"), game("c2"), game("c3")];
  await enqueue(gs);
  await until(() => done("c1") && status("c2").state === "running" && sf.workers.some((w) => !w.terminated));
  sf.delay = () => 30;
  prioritize(game("cx"));
  events = [];
  stopBatch();
  assert.equal(batchStatus(), null);
  assert.deepEqual(ends(), ["c2", "c3"]);
  assert.ok(events.every((e) => e.batch === null));
  await until(() => done("cx"), "the opened game");
  assert.deepEqual(gs.map((g) => status(g.uuid).state), ["done", "none", "none"]);
  assert.deepEqual([...db.analyses.keys()].sort(), ["c1", "cx"]);
  await enqueue([gs[1]]); // a stopped game can be asked for again
  await idle();
  assert.ok(done("c2"));
});

test("stopBatch ends a running search at once", async () => {
  sf.reply = () => "silent";
  await enqueue([game("d1")]);
  await until(() => sf.workers.some((w) => w.searches.length));
  stopBatch();
  assert.equal(status("d1").state, "none");
  assert.ok(sf.workers.every((w) => w.terminated));
  sf.reply = () => "ok";
  await enqueue([game("d2")]);
  await idle();
  assert.ok(done("d2") && !done("d1"));
});

test("a failed game advances the batch", async (t) => {
  t.mock.method(console, "error", () => {});
  sf.reply = (fen) => (fen.startsWith("rnbqkbnr/pppp1ppp/8/4p3/3P4") ? "crash" : "ok"); // only after 1. d4 e5
  await enqueue([game("e1", { pgn: "1. d4 e5 *" }), game("e2", { pgn: "not a game" }), game("e3")]);
  await idle();
  assert.deepEqual(ends(), ["e1", "e2", "e3"]);
  assert.deepEqual(["e1", "e2", "e3"].map((u) => status(u).state), ["none", "none", "done"]);
  assert.deepEqual([...db.analyses.keys()], ["e3"]);
});

test("loading the app analyses nothing; reviewLast queues what's asked", async () => {
  const gs = [game("f1"), game("f2", { timeClass: "rapid" }), game("f3"), game("f4")];
  for (const g of gs) db.games.set(g.uuid, g);
  db.analyses.set("f1", { ...old("f1"), engine: ENGINE_ID });
  await refresh();
  assert.equal(state.games.length, 4);
  assert.equal(sf.workers.length, 0);
  assert.equal(batchStatus(), null);
  assert.equal(await reviewLast(2, "blitz"), 1); // f1 is done, f3 is new
  assert.equal(await reviewLast(2, "blitz"), 0); // already queued
  await idle();
  assert.deepEqual(ends(), ["f3"]);
  assert.equal(await reviewLast(10, "all"), 2);
  await idle();
});

test("an old analysis stays viewable until its redo has finished", async (t) => {
  t.mock.method(console, "error", () => {});
  const g = game("g1");
  db.games.set("g1", g);
  db.analyses.set("g1", old("g1"));
  state.games = [g];
  const before = await reviewOf(g);
  assert.equal(before.moves[0].best.uci, "a2a3");
  assert.equal((await allReviews()).length, 1);

  sf.reply = () => "crash"; // a failed redo changes nothing
  assert.equal(await reviewLast(1, "all"), 1);
  await idle();
  assert.equal(db.analyses.get("g1").engine, OLD);
  assert.ok(await reviewOf(g));

  sf.reply = () => "ok"; sf.delay = (fen) => 1 + plyOf(fen) * 10;
  assert.equal(await reviewLast(1, "all"), 1);
  await until(() => events.at(-1)?.done > 0 && !events.at(-1).finished);
  assert.equal(db.analyses.get("g1").engine, OLD);
  await idle();
  assert.ok(done("g1"));
  assert.equal((await reviewOf(g, old("g1"))).moves[0].best, undefined); // even from a list read before the redo landed
});
