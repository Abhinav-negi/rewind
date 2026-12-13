// Runs the real Stockfish build from public/sf in Node, speaking UCI over stdin/stdout.
// Same output shape as src/lib/engine.ts (scores from White's view). Spawns lazily: node --test may load this file.
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

let proc = null;
let onLine = () => {};
let queue = Promise.resolve();

function talk(cmds, done, each) {
  return new Promise((resolve) => {
    onLine = (l) => { each?.(l); if (done(l)) resolve(); };
    for (const c of cmds) proc.stdin.write(c + "\n");
  });
}

async function boot() {
  if (proc) return;
  // The build is CommonJS but package.json says "type":"module", so run it from a .cjs copy; it finds the .wasm by base name.
  const dir = join(tmpdir(), "ply-sf"), name = "stockfish-19-lite-single";
  mkdirSync(dir, { recursive: true });
  copyFileSync(new URL(`../public/sf/${name}.js`, import.meta.url), join(dir, `${name}.cjs`));
  copyFileSync(new URL(`../public/sf/${name}.wasm`, import.meta.url), join(dir, `${name}.wasm`));
  proc = spawn(process.execPath, [join(dir, `${name}.cjs`)], { stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: proc.stdout }).on("line", (l) => onLine(l.trim()));
  await talk(["uci"], (l) => l === "uciok");
  await talk(["setoption name Hash value 16", "isready"], (l) => l === "readyok");
}

/** Search one (non-terminal) position; returns { depth, lines: [{ cp | mate, pv }] } from White's view. */
export function analyseNode(fen, depth, multipv = 2) {
  const job = async () => {
    await boot();
    await talk([`setoption name MultiPV value ${multipv}`, "isready"], (l) => l === "readyok");
    const flip = fen.split(" ")[1] === "b" ? -1 : 1;
    const out = [];
    let reached = 0;
    await talk([`position fen ${fen}`, `go depth ${depth}`], (l) => l.startsWith("bestmove"), (l) => {
      if (!l.startsWith("info ") || !l.includes(" pv ") || / (lower|upper)bound/.test(l)) return;
      const t = l.split(" ");
      const k = (key) => t[t.indexOf(key) + 1];
      const i = (Number(k("multipv")) || 1) - 1;
      const kind = k("score"), val = Number(t[t.indexOf("score") + 2]);
      out[i] = { [kind === "mate" ? "mate" : "cp"]: val * flip, pv: t.slice(t.indexOf("pv") + 1) };
      reached = Math.max(reached, Number(k("depth")));
    });
    return { depth: reached, lines: out.filter(Boolean) };
  };
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

/** Clear hash between games, like engine.ts newGame(). */
export function newGameNode() {
  const job = async () => { await boot(); await talk(["ucinewgame", "isready"], (l) => l === "readyok"); };
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

/** Stop the engine (closing stdin ends it). */
export function close() {
  proc?.stdin.end();
  proc?.kill();
  proc = null;
}
