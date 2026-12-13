// Background analysis: one game at a time through the single engine worker, saved to IndexedDB "analyses".
import { Chess } from "chess.js";
import { analyse, newGame } from "./engine.ts";
import { get, put } from "./store.ts";
import { parseGame } from "./review.ts";
import { DEPTH, ENGINE_ID } from "./types.ts";
import type { Analysis, Game, PosEval } from "./types.ts";

export interface Progress { uuid: string; done: number; total: number; finished: boolean }
interface Job { game: Game; done: number; total: number; stop: boolean }

let front: Game[] = [];   // the opened game, then any game it interrupted
let waiting: Game[] = []; // everything else, newest first
let running: Job | null = null;
let pumping = false;
const finished = new Set<string>();
const listeners = new Set<(e: Progress) => void>();

function emit(e: Progress) {
  for (const fn of listeners) try { fn(e); } catch (err) { console.error(err); } // a UI bug must not fail the analysis
}

const inLine = (uuid: string) => front.some((g) => g.uuid === uuid) || waiting.some((g) => g.uuid === uuid);
const known = (uuid: string) => finished.has(uuid) || running?.game.uuid === uuid || inLine(uuid);
const saved = async (uuid: string) => (await get<Analysis>("analyses", uuid))?.engine === ENGINE_ID;

/** Queue games for analysis, newest first, skipping ones already analysed with this engine. */
export async function enqueue(games: Game[]): Promise<void> {
  const fresh = [...new Map(games.map((g) => [g.uuid, g])).values()].filter((g) => !known(g.uuid));
  const done = await Promise.all(fresh.map((g) => saved(g.uuid)));
  fresh.forEach((g, i) => done[i] && finished.add(g.uuid));
  waiting.push(...fresh.filter((g, i) => !done[i] && !known(g.uuid)));
  waiting.sort((a, b) => b.end - a.end);
  void pump();
}

/** Analyse this game next. A game mid-analysis stops between positions, drops its partial work and waits right behind it. */
export function prioritize(game: Game): void {
  if (finished.has(game.uuid) || (running?.game.uuid === game.uuid && !running.stop)) return;
  front = front.filter((g) => g.uuid !== game.uuid);
  waiting = waiting.filter((g) => g.uuid !== game.uuid);
  if (running && !running.stop) { running.stop = true; front.unshift(running.game); }
  front.unshift(game);
  void pump();
}

export function subscribe(fn: (e: Progress) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function status(uuid: string): { state: "none" | "queued" | "running" | "done"; done?: number; total?: number } {
  if (running?.game.uuid === uuid) return { state: "running", done: running.done, total: running.total };
  if (finished.has(uuid)) return { state: "done" };
  if (inLine(uuid)) return { state: "queued" };
  return { state: "none" };
}

async function pump() {
  if (pumping) return;
  pumping = true;
  while (front.length || waiting.length) {
    const game = (front.shift() ?? waiting.shift())!;
    if (finished.has(game.uuid)) continue; // interrupted during its last position, so it finished anyway
    const job: Job = (running = { game, done: 0, total: 0, stop: false });
    try { await run(job); } catch (e) { console.error(`analysis failed for ${job.game.uuid}`, e); } // dropped, not retried
    running = null;
  }
  pumping = false;
}

async function run(job: Job) {
  const { uuid } = job.game;
  const { fens } = parseGame(job.game.pgn);
  job.total = fens.length;
  if (!(await saved(uuid))) { // prioritize() doesn't check storage, so the game may be done already
    await newGame();
    const evals: (PosEval | null)[] = [];
    for (const fen of fens) {
      if (job.stop) return; // prioritize() already put this game back in line
      const c = new Chess(fen);
      evals.push(c.isCheckmate() || c.isStalemate() ? null : await analyse(fen, DEPTH, 2));
      job.done++;
      emit({ uuid, done: job.done, total: job.total, finished: false });
    }
    await put<Analysis>("analyses", { uuid, engine: ENGINE_ID, evals });
  }
  finished.add(uuid);
  emit({ uuid, done: job.total, total: job.total, finished: true });
}
