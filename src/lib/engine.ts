// One Stockfish 19 lite (single-threaded WASM) worker. UCI is one text stream, so searches run one at a time.
// Scores are converted to White's point of view before they leave this file.

export interface Line { cp?: number; mate?: number; pv: string[] } // pv = UCI moves, e.g. "e2e4"
export interface PosEval { depth: number; lines: Line[] }

const ENGINE_URL = "/sf/stockfish-19-lite-single.js";
let worker: Worker | null = null;
let onLine: (line: string) => void = () => {};
let booted: Promise<void> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let multiPv = 0;

/** Send commands, then resolve when the engine prints a line matching `done`. */
function talk(cmds: string[], done: (line: string) => boolean, each?: (line: string) => void): Promise<void> {
  return new Promise((resolve) => {
    onLine = (line) => { each?.(line); if (done(line)) resolve(); };
    for (const c of cmds) worker!.postMessage(c);
  });
}

function boot(): Promise<void> {
  booted ??= (async () => {
    worker = new Worker(ENGINE_URL);
    worker.onmessage = (e) => onLine(String(e.data));
    worker.onerror = (e) => console.error("engine worker error", e.message);
    await talk(["uci"], (l) => l === "uciok");
    await talk(["setoption name Hash value 16", "isready"], (l) => l === "readyok");
  })();
  return booted;
}

/** Run one job at a time, in call order. */
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

/** Clear the engine's memory between games, so results don't depend on what was analysed before. */
export function newGame(): Promise<void> {
  return serial(async () => { await boot(); await talk(["ucinewgame", "isready"], (l) => l === "readyok"); });
}

/** Search one position (must not be checkmate/stalemate) to a fixed depth; returns the top `lines` moves. */
export function analyse(fen: string, depth: number, lines = 2): Promise<PosEval> {
  return serial(async () => {
    await boot();
    if (multiPv !== lines) {
      await talk([`setoption name MultiPV value ${lines}`, "isready"], (l) => l === "readyok");
      multiPv = lines;
    }
    const flip = fen.split(" ")[1] === "b" ? -1 : 1;
    const out: Line[] = [];
    let reached = 0;
    await talk([`position fen ${fen}`, `go depth ${depth}`], (l) => l.startsWith("bestmove"), (l) => {
      if (!l.startsWith("info ") || !l.includes(" pv ") || / (lower|upper)bound/.test(l)) return;
      const t = l.split(" ");
      const k = (key: string) => t[t.indexOf(key) + 1];
      const i = (Number(k("multipv")) || 1) - 1;
      const kind = k("score"), val = Number(t[t.indexOf("score") + 2]);
      out[i] = { [kind === "mate" ? "mate" : "cp"]: val * flip, pv: t.slice(t.indexOf("pv") + 1) };
      reached = Math.max(reached, Number(k("depth")));
    });
    return { depth: reached, lines: out.filter(Boolean) };
  });
}

/** How hard the bot plays: a Stockfish skill level (0-20) or a rating (1320-3190), and thinking time per move. */
export interface Strength { skill?: number; elo?: number; ms: number }

/** The bot's move. Weakens the engine for this one search, then restores full strength: the same engine grades your games. */
export function botMove(fen: string, s: Strength): Promise<string> {
  return serial(async () => {
    await boot();
    const weaken = s.elo ? ["setoption name UCI_LimitStrength value true", `setoption name UCI_Elo value ${s.elo}`] : [`setoption name Skill Level value ${s.skill ?? 20}`];
    await talk([...weaken, "isready"], (l) => l === "readyok");
    let move = "";
    await talk([`position fen ${fen}`, `go movetime ${s.ms}`], (l) => l.startsWith("bestmove"), (l) => { if (l.startsWith("bestmove")) move = l.split(" ")[1]; });
    await talk(["setoption name UCI_LimitStrength value false", "setoption name Skill Level value 20", "isready"], (l) => l === "readyok");
    return move;
  });
}
