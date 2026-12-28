// Stockfish 19 lite (single-threaded WASM) workers: a pool that grades games, plus one helper for everything interactive.
// UCI is one text stream, so each worker runs one search at a time.
// Scores are converted to White's point of view before they leave this file.

export interface Line { cp?: number; mate?: number; pv: string[] } // pv = UCI moves, e.g. "e2e4"
export interface PosEval { depth: number; lines: Line[] }

const ENGINE_URL = "/sf/stockfish-19-lite-single.js";
const TICK = 15_000, MAX_QUIET = 8; // 2 min without a word = dead. Counted in ticks, so waking a frozen tab doesn't trip it.

/** Send commands, then resolve when the engine prints a line matching `done`. Rejects if the worker dies. */
type Talk = (cmds: string[], done: (line: string) => boolean, each?: (line: string) => void) => Promise<void>;
interface Engine { dead?: Error; multiPv: number; talk: Talk; serial<T>(job: () => Promise<T>): Promise<T>; kill(why: string): void }

const ready = (l: string) => l === "readyok";

function start(): Engine {
  const worker = new Worker(ENGINE_URL);
  let onLine: (line: string) => void = () => {};
  let fail: (e: Error) => void = () => {};
  const e: Engine = {
    multiPv: 0,
    talk: (cmds, done, each) => new Promise<void>((resolve, reject) => {
      if (e.dead) return reject(e.dead);
      let quiet = 0;
      const watch = setInterval(() => { if (++quiet >= MAX_QUIET) e.kill("engine stopped answering"); }, TICK);
      fail = (err) => { clearInterval(watch); reject(err); };
      onLine = (line) => { quiet = 0; each?.(line); if (done(line)) { clearInterval(watch); resolve(); } };
      for (const c of cmds) worker.postMessage(c);
    }),
    /** Run one job at a time, in call order. */
    serial(job) {
      const next = queue.then(job);
      queue = next.catch(() => {});
      return next;
    },
    kill(why) {
      if (e.dead) return;
      e.dead = new Error(why);
      worker.terminate();
      fail(e.dead);
    },
  };
  worker.onmessage = (m) => onLine(String(m.data));
  worker.onerror = (err) => e.kill(`engine worker error: ${err.message || "couldn't load"}`);
  // A failed boot marks the engine dead, so the first job's talk() rejects with the reason.
  let queue: Promise<unknown> = e.talk(["uci"], (l) => l === "uciok").then(() => e.talk(["setoption name Hash value 16", "isready"], ready)).catch(() => {});
  return e;
}

async function search(e: Engine, fen: string, go: string, lines: number): Promise<PosEval> {
  if (e.multiPv !== lines) {
    await e.talk([`setoption name MultiPV value ${lines}`, "isready"], ready);
    e.multiPv = lines;
  }
  const flip = fen.split(" ")[1] === "b" ? -1 : 1;
  // A node cap can end the search mid-depth, with one line updated and the other not. Keep only depths whose lines are all exact.
  let best: PosEval = { depth: 0, lines: [] }, cur = best;
  await e.talk([`position fen ${fen}`, `go ${go}`], (l) => l.startsWith("bestmove"), (l) => {
    if (!l.startsWith("info ") || !l.includes(" pv ") || / (lower|upper)bound/.test(l)) return;
    const t = l.split(" ");
    const k = (key: string) => t[t.indexOf(key) + 1];
    const i = (Number(k("multipv")) || 1) - 1, d = Number(k("depth"));
    const kind = k("score"), val = Number(t[t.indexOf("score") + 2]);
    if (i === 0) cur = { depth: d, lines: [] };
    else if (d !== cur.depth || i !== cur.lines.length) return;
    cur.lines[i] = { [kind === "mate" ? "mate" : "cp"]: val * flip, pv: t.slice(t.indexOf("pv") + 1) };
    if (cur.lines.length >= best.lines.length) best = cur;
  });
  return best;
}

// ---------- grading pool ----------

/** Half the CPU threads, at most 6; at most 2 on phones, tablets and low-memory devices. */
export function poolSize(): number {
  const small = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 || !!globalThis.matchMedia?.("(pointer: coarse)").matches;
  return Math.max(1, Math.min(small ? 2 : 6, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
}

let graders: Engine[] = [];

/** Search one game's positions (none checkmate/stalemate) across the pool; results are in the order of `fens`. */
export async function gradeAll(fens: string[], depth: number, nodes: number, onEach: () => void): Promise<PosEval[]> {
  const out: PosEval[] = [];
  let next = 0;
  try {
    graders = graders.filter((e) => !e.dead);
    while (graders.length < poolSize()) graders.push(start());
    await Promise.all(graders.map((e) => e.serial(async () => {
      await e.talk(["ucinewgame", "isready"], ready); // forget the last game, so results don't depend on it
      while (next < fens.length) {
        const i = next++;
        out[i] = await search(e, fens[i], `depth ${depth} nodes ${nodes}`, 2);
        onEach();
      }
    })));
  } catch (err) {
    stopGrading(); // one lost position spoils the game: don't search the rest
    throw err;
  }
  return out;
}

/** End the grading workers now: a running gradeAll rejects, and their memory is freed. The next gradeAll starts new ones. */
export function stopGrading(): void {
  for (const e of graders) e.kill("grading stopped"); // terminate: a single-threaded engine can't hear "stop" mid-search
  graders = [];
}

// ---------- interactive: its own worker, so it never waits for a batch and the bot's weakening never touches grading ----------

let helper: Engine | null = null;
const interactive = async <T>(job: (e: Engine) => Promise<T>): Promise<T> => {
  if (!helper || helper.dead) helper = start();
  const e = helper;
  return e.serial(() => job(e));
};

/** Clear the interactive engine's memory. */
export function newGame(): Promise<void> {
  return interactive((e) => e.talk(["ucinewgame", "isready"], ready));
}

/** Search one position (must not be checkmate/stalemate) to a fixed depth; returns the top `lines` moves. */
export function analyse(fen: string, depth: number, lines = 2): Promise<PosEval> {
  return interactive((e) => search(e, fen, `depth ${depth}`, lines));
}

/** How hard the bot plays: a Stockfish skill level (0-20) or a rating (1320-3190), and thinking time per move. */
export interface Strength { skill?: number; elo?: number; ms: number }

/** The bot's move. Weakens the engine for this one search, then restores full strength: Retry and free play use the same worker. */
export function botMove(fen: string, s: Strength): Promise<string> {
  return interactive(async (e) => {
    const weaken = s.elo ? ["setoption name UCI_LimitStrength value true", `setoption name UCI_Elo value ${s.elo}`] : [`setoption name Skill Level value ${s.skill ?? 20}`];
    await e.talk([...weaken, "isready"], ready);
    let move = "";
    await e.talk([`position fen ${fen}`, `go movetime ${s.ms}`], (l) => l.startsWith("bestmove"), (l) => { if (l.startsWith("bestmove")) move = l.split(" ")[1]; });
    await e.talk(["setoption name UCI_LimitStrength value false", "setoption name Skill Level value 20", "isready"], ready);
    return move;
  });
}
