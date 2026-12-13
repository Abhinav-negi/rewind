// One-off: build public/openings.json from the Lichess opening list (CC0). Run: node scripts/build-openings.mjs
import { writeFileSync } from "node:fs";
import { Chess } from "chess.js";
import { fenKey } from "../src/lib/types.ts";

const SRC = "https://raw.githubusercontent.com/lichess-org/chess-openings/master/";
const lines = []; // { eco, name, keys: position key after each move }

for (const f of ["a", "b", "c", "d", "e"]) {
  const res = await fetch(`${SRC}${f}.tsv`);
  if (!res.ok) throw new Error(`${f}.tsv: HTTP ${res.status}`);
  for (const row of (await res.text()).trim().split("\n").slice(1)) { // slice(1): header row "eco name pgn"
    const [eco, name, pgn] = row.split("\t");
    const chess = new Chess();
    const keys = pgn.split(/\s+/).filter((t) => !/^\d+\./.test(t)).map((san) => (chess.move(san), fenKey(chess.fen())));
    lines.push({ eco, name, keys });
  }
}

// Positions where a named line ends carry that name (shortest line wins on ties: the most general name).
const named = new Map();
for (const l of [...lines].sort((a, b) => a.keys.length - b.keys.length)) {
  const end = l.keys.at(-1);
  if (!named.has(end)) named.set(end, [l.eco, l.name]);
}
// Positions in between take the last named position before them, so a name never describes moves not yet played.
const book = new Map(named);
for (const l of lines) {
  let last = null;
  for (const k of l.keys) {
    last = named.get(k) ?? last;
    if (!book.has(k)) book.set(k, last ?? [l.eco, l.name]);
  }
}

const json = JSON.stringify(Object.fromEntries(book));
writeFileSync(new URL("../public/openings.json", import.meta.url), json);
console.log(`${book.size} positions, ${(json.length / 1024).toFixed(0)} KB`);
