// Chessground wrapper: one board per view, redrawn with a position, last move, best-move arrow and grade badge.
import { Chess } from "chess.js";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Key } from "@lichess-org/chessground/types";
import { boardBadge } from "../lib/grades.ts";
import type { Color, Grade } from "../lib/types.ts";

export interface Shown { fen: string; last?: string; grade?: Grade; arrow?: string; playable?: boolean }
export interface Board {
  cg: Api; el: HTMLElement;
  show(s: Shown): void;
  shapes(s: DrawShape[]): void;
  /** Chessground only binds input when created interactive, so switching rebuilds it. View-only lets phones scroll over the board. */
  playable(on: boolean): void;
  destroy(): void;
}

export const pair = (uci?: string) => (uci ? ([uci.slice(0, 2), uci.slice(2, 4)] as Key[]) : undefined);

/** Let the side to move play any legal move from `fen` (the board must be playable); `after` gets each move. */
export function allowMoves(b: Board, fen: string, after: (orig: Key, dest: Key) => void) {
  const c = new Chess(fen), color = c.turn() === "w" ? "white" : "black";
  const dests = new Map<Key, Key[]>();
  for (const m of c.moves({ verbose: true })) dests.set(m.from as Key, [...(dests.get(m.from as Key) ?? []), m.to as Key]);
  b.cg.set({ turnColor: color, check: c.inCheck() ? color : false, viewOnly: false, movable: { free: false, color, dests, showDests: true, events: { after } } });
}

export function makeBoard(el: HTMLElement, orientation: Color, coords = true): Board {
  // SVG attributes can't read var(), so the arrow colour is resolved once here.
  const arrow = getComputedStyle(el).getPropertyValue("--arrow").trim() || "#1F6E50";
  let interactive = false;
  const make = (fen?: string) => Chessground(el, {
    fen, orientation, viewOnly: !interactive, coordinates: coords,
    animation: { enabled: true, duration: 160 },
    premovable: { enabled: false },
    // Your own arrows, like on chess.com: right-drag (or Shift + left-drag) draws, right-click a square circles it, a left click clears.
    drawable: {
      enabled: true,
      brushes: {
        best: { key: "hb", color: arrow, opacity: 1, lineWidth: 11 }, hint: { key: "hh", color: arrow, opacity: 0.55, lineWidth: 8 },
        green: { key: "ug", color: "#D9822B", opacity: 0.85, lineWidth: 10 }, // your plain right-drag arrows: amber, so they never look like the engine's
      } as any,
    },
  });
  const b: Board = {
    cg: make(), el,
    shapes: (s) => b.cg.setAutoShapes(s),
    playable(on) {
      if (on === interactive) return;
      orientation = b.cg.state.orientation;
      const fen = b.cg.getFen();
      b.cg.destroy();
      interactive = on;
      b.cg = make(fen);
    },
    show({ fen, last, grade, arrow: a, playable = false }) {
      b.playable(playable);
      const lm = pair(last), ar = pair(a);
      el.style.setProperty("--lm", grade ? `var(--g-${grade})` : "");
      b.cg.set({ fen, lastMove: lm, check: false });
      b.cg.setShapes([]); // a new position clears the arrows you drew
      const s: DrawShape[] = [];
      if (ar) s.push({ orig: ar[0], dest: ar[1], brush: "best" });
      if (lm && grade) s.push({ orig: lm[1], customSvg: { html: boardBadge(grade) } });
      b.shapes(s);
    },
    destroy: () => b.cg.destroy(),
  };
  return b;
}
