// Browser stand-ins for the engine and queue tests: a scripted UCI Worker and an in-memory IndexedDB. Import before src files.
export const sf = { workers: [], delay: () => 1, reply: () => "ok", info: null }; // reply(fen): "ok" | "crash" | "silent"

globalThis.Worker = class {
  sent = []; terminated = false; searches = [];
  constructor() { sf.workers.push(this); if (sf.broken) setTimeout(() => this.onerror({ message: "404" })); }
  terminate() { this.terminated = true; }
  say(line) { if (!this.terminated) this.onmessage({ data: line }); }
  postMessage(cmd) {
    this.sent.push(cmd);
    if (sf.broken) return;
    if (cmd === "uci") setTimeout(() => this.say("uciok"));
    if (cmd === "isready") setTimeout(() => this.say("readyok"));
    if (cmd.startsWith("position fen ")) this.fen = cmd.slice(13);
    if (!cmd.startsWith("go ")) return;
    const fen = this.fen, ply = plyOf(fen);
    this.searches.push(fen);
    setTimeout(() => {
      const r = sf.reply(fen);
      if (r === "crash" && !this.terminated) this.onerror({ message: "boom" });
      if (r !== "ok") return;
      if (sf.info) sf.info.forEach((l) => this.say(l));
      else this.say(`info depth 9 multipv 1 score cp ${ply} nodes 1 pv e2e4`); // the score names the position
      this.say("bestmove e2e4");
    }, sf.delay(fen));
  }
};
export const plyOf = (fen) => { const [, turn, , , , move] = fen.split(" "); return (move - 1) * 2 + (turn === "b" ? 1 : 0); };

export const db = { games: new Map(), analyses: new Map(), practice: new Map() };
const later = (make) => { const r = {}; setTimeout(() => { r.result = make(); r.onsuccess?.(); }); return r; };
globalThis.indexedDB = {
  open: () => later(() => ({
    transaction(name) {
      const tx = {}, m = db[name];
      setTimeout(() => tx.oncomplete?.(), 1);
      return Object.assign(tx, { objectStore: () => ({
        get: (k) => later(() => m.get(k)),
        getAll: () => later(() => [...m.values()]),
        put: (v) => m.set(v.uuid ?? v.id, structuredClone(v)),
      }) });
    },
  })),
};

let end = 1000;
/** A stored 6-position game; each new one is older than the last. */
export const game = (uuid, more = {}) => ({
  uuid, url: "", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5 *", end: end--, timeClass: "blitz", timeControl: "180", rated: true,
  white: { username: "me", rating: 1, result: "win" }, black: { username: "you", rating: 1, result: "resigned" }, ...more,
});

export async function until(ok, what = "condition") {
  for (let i = 0; i < 2000; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 1)); }
  throw new Error(`timed out waiting for ${what}`);
}
