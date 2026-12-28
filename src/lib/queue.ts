// Background analysis: one game at a time across the grading pool, saved to IndexedDB "analyses". Only runs games someone asked for.
import { Chess } from "chess.js";
import { gradeAll, stopGrading } from "./engine.ts";
import { get, put } from "./store.ts";
import { parseGame } from "./review.ts";
import { DEPTH, ENGINE_ID, NODES } from "./types.ts";
import type { Analysis, Game } from "./types.ts";

/** finished = no longer waiting or running: saved, failed or stopped. status() is "done" only if it was saved. */
export interface Progress { uuid: string; done: number; total: number; finished: boolean }
interface Job { game: Game; done: number; total: number; stop: boolean }

let front: Game[] = [];   // the opened game, then any game it interrupted
let waiting: Game[] = []; // the batch, newest first
let running: Job | null = null;
let pumping = false;
let batch: { all: Set<string>; left: Set<string> } | null = null; // uuids; a failed game leaves `left` too
const pace = { ms: 0, positions: 0, games: 0, length: 0 }; // observed since the page loaded, for etaMs
const finished = new Set<string>();
const listeners = new Set<(e: Progress) => void>();

function emit(e: Progress) {
  for (const fn of listeners) try { fn(e); } catch (err) { console.error(err); } // a UI bug must not fail the analysis
}

const inLine = (uuid: string) => front.some((g) => g.uuid === uuid) || waiting.some((g) => g.uuid === uuid);
const active = (uuid: string) => running?.game.uuid === uuid && !running.stop;
const known = (uuid: string) => finished.has(uuid) || active(uuid) || inLine(uuid);
const saved = async (uuid: string) => (await get<Analysis>("analyses", uuid))?.engine === ENGINE_ID;

/** Add games to the batch, newest first, skipping ones already analysed with this engine. */
export async function enqueue(games: Game[]): Promise<void> {
  const fresh = [...new Map(games.map((g) => [g.uuid, g])).values()].filter((g) => !known(g.uuid));
  const done = await Promise.all(fresh.map((g) => saved(g.uuid)));
  fresh.forEach((g, i) => done[i] && finished.add(g.uuid));
  const add = fresh.filter((g) => !known(g.uuid));
  if (!add.length) return;
  batch ??= { all: new Set(), left: new Set() };
  for (const g of add) { batch.all.add(g.uuid); batch.left.add(g.uuid); }
  waiting.push(...add);
  waiting.sort((a, b) => b.end - a.end);
  void pump();
}

/** Analyse this game next. A game mid-analysis stops at once, drops its partial work and waits right behind it. */
export function prioritize(game: Game): void {
  if (finished.has(game.uuid) || active(game.uuid)) return;
  front = front.filter((g) => g.uuid !== game.uuid);
  waiting = waiting.filter((g) => g.uuid !== game.uuid);
  if (running && !running.stop) { front.unshift(running.game); halt(running); }
  front.unshift(game);
  void pump();
}

function halt(job: Job) {
  job.stop = true;
  stopGrading();
}

/** Progress of the current batch, or null when none is running. etaMs stays undefined until the speed is known. */
export function batchStatus(): { done: number; total: number; etaMs?: number } | null {
  if (!batch) return null;
  const { all, left } = batch;
  const current = running && !running.stop && running.total && left.has(running.game.uuid) ? running : null;
  let etaMs: number | undefined;
  if (pace.positions >= 12) { // fewer than two rounds of the pool is mostly start-up time
    const positions = (left.size - (current ? 1 : 0)) * (pace.length / pace.games) + (current ? current.total - current.done : 0);
    etaMs = Math.round(positions * (pace.ms / pace.positions));
  }
  return { done: all.size - left.size, total: all.size, etaMs };
}

/** Drop the batch's waiting games and stop the one running, if it's part of the batch. Finished games are kept. */
export function stopBatch(): void {
  if (!batch) return;
  const { left } = batch;
  batch = null;
  waiting = [];
  front = front.filter((g) => !left.has(g.uuid));
  if (running && !running.stop && left.has(running.game.uuid)) halt(running);
  for (const uuid of left) emit({ uuid, done: 0, total: 0, finished: true });
}

export function subscribe(fn: (e: Progress) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function status(uuid: string): { state: "none" | "queued" | "running" | "done"; done?: number; total?: number } {
  if (finished.has(uuid)) return { state: "done" };
  if (active(uuid)) return { state: "running", done: running!.done, total: running!.total };
  if (inLine(uuid)) return { state: "queued" };
  return { state: "none" };
}

/** Saved or failed: count it, then tell everyone. The batch ends with its last game. */
function settle(job: Job) {
  const { uuid } = job.game;
  batch?.left.delete(uuid);
  if (!batch?.left.size) batch = null;
  emit({ uuid, done: job.done, total: job.total, finished: true });
}

async function pump() {
  if (pumping) return;
  pumping = true;
  while (front.length || waiting.length) {
    const game = (front.shift() ?? waiting.shift())!;
    if (finished.has(game.uuid)) continue; // interrupted while saving, so it finished anyway
    const job: Job = (running = { game, done: 0, total: 0, stop: false });
    let failed = false;
    try { await run(job); } catch (e) {
      failed = !job.stop; // a stopped game is already back in line, or dropped on purpose
      if (failed) console.error(`analysis failed for ${game.uuid}`, e); // dropped, not retried
    }
    running = null;
    if (failed) settle(job);
  }
  pumping = false;
  stopGrading(); // idle workers would hold on to their memory
}

async function run(job: Job) {
  const { uuid } = job.game;
  const { fens } = parseGame(job.game.pgn);
  job.total = fens.length;
  if (!(await saved(uuid))) { // prioritize() doesn't check storage, so the game may be done already
    if (job.stop) return;
    const over = fens.map((f) => { const c = new Chess(f); return c.isCheckmate() || c.isStalemate(); });
    const open = fens.filter((_, i) => !over[i]);
    job.done = fens.length - open.length;
    pace.games++;
    pace.length += fens.length;
    let last = performance.now();
    const found = await gradeAll(open, DEPTH, NODES, () => {
      const now = performance.now();
      pace.ms += now - last;
      pace.positions++;
      last = now;
      job.done++;
      emit({ uuid, done: job.done, total: job.total, finished: false });
    });
    // Any older analysis stays in place until this one is complete.
    await put<Analysis>("analyses", { uuid, engine: ENGINE_ID, evals: over.map((o) => (o ? null : found.shift()!)) });
  }
  job.done = job.total;
  finished.add(uuid);
  settle(job);
}
